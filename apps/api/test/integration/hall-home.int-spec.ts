import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import request from 'supertest';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import {
  expectReconciled,
  inventoryApi,
  postReceipt,
  type WarehouseJson,
} from '../harness/inventory';
import { partnersApi } from '../harness/partners';
import { pricingApi } from '../harness/pricing';

/**
 * A product that lives in a store hall (ADR-0401, owner 2026-12-25 «Зааланд ирдэг барааны үндсэн
 * байршлыг Үндсэн заал болго»): an office receipt goes straight into the hall, nothing asks a
 * warehouse to send it there, and the apps do not start selling the hall's stock.
 */
describe('a product whose home is a hall', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let rep: string;
  let warehouse: WarehouseJson;
  let hall: WarehouseJson;
  let item: ProductJson;
  let supplierId: number;
  let pipelineId: number;
  let stageId: number;
  const http = () => request(app.getHttpServer());
  const pcs = () => unitOf(item, 'PCS').id;
  const locations = async () =>
    (
      await sql.query<{ warehouse_id: string; is_home: boolean; min_qty: string | null }>(
        `SELECT warehouse_id, is_home, min_qty FROM product_locations
          WHERE product_id = $1 ORDER BY warehouse_id`,
        [item.id],
      )
    ).rows.map((row) => ({ ...row, warehouse_id: Number(row.warehouse_id) }));
  const bulkHome = (warehouseId: number) =>
    http()
      .post('/api/v1/product-locations/bulk/home')
      .set(bearer(admin))
      .set(idempotency())
      .send({ productIds: [item.id], warehouseId })
      .expect(200);

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    rep = (await login(app, await seedUser(app, { roles: ['SALES_REP'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    warehouse = await inventory.warehouse('HHW1');
    hall = await inventory.warehouse('HHS1', 'STORE');
    supplierId = (await partnersApi(app, admin).supplier({ name: 'HH нийлүүлэгч' })).id;
    const catalog = catalogApi(app, admin);
    item = await catalog.product({
      sku: '9974901',
      name: 'HH талх',
      categoryId: await catalog.category('HH талх нарийн боов'),
      baseUomId: await catalog.uomId('PCS'),
    });
    await inventory.setHome(item.id, warehouse.id);
    const pricing = pricingApi(app, admin);
    await pricing.terms(item.id, '1500', await pricing.profile('HH үнэ'), null);
    await http()
      .post('/api/v1/pricing/sale-ready')
      .set(bearer(admin))
      .set(idempotency())
      .send({ productIds: [item.id] })
      .expect(200);
    const board = await http()
      .post('/api/v1/sales-boards')
      .set(bearer(admin))
      .send({ name: 'HH заал' })
      .expect(201);
    const stage = (name: string, action: string) => ({
      name,
      action,
      printPickList: false,
      printDeliveryNote: false,
      roles: { VIEW: [], EDIT: [], MOVE: [] },
    });
    const pipeline = (
      await http()
        .post('/api/v1/sales-pipelines')
        .set(bearer(admin))
        .send({
          boardId: (board.body as { id: number }).id,
          name: 'HH Агуулах ---> Заал',
          visibility: 'PUBLIC',
          ownOrdersOnly: false,
          kind: 'TRANSFER',
          transferWarehouseId: hall.id,
          roles: { VIEW: [], MANAGE: [], ALL_ORDERS: [] },
          stages: [
            stage('Захиалга', 'CONFIRM'),
            stage('Бэлдэх', 'PICK'),
            stage('Орсон', 'TRANSFER'),
          ],
        })
        .expect(201)
    ).body as { id: number; stages: { id: number; name: string }[] };
    pipelineId = pipeline.id;
    stageId = pipeline.stages.find((row) => row.name === 'Захиалга')?.id ?? 0;
  });
  afterAll(async () => {
    if (app) await expectReconciled(app);
    await sql?.end();
    await app?.close();
  });

  it('moves the home into the hall and receives straight there', async () => {
    await bulkHome(hall.id);
    expect(await locations()).toEqual([{ warehouse_id: hall.id, is_home: true, min_qty: null }]);

    const draft = await http()
      .post('/api/v1/receipts')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        supplierId,
        lines: [{ productUnitId: pcs(), enteredQty: '24', docUnitPrice: '1000' }],
      })
      .expect(201);
    await postReceipt(app, admin, (draft.body as { id: number }).id);
    const stock = await sql.query<{ warehouse_id: string; on_hand: string }>(
      `SELECT warehouse_id, sum(on_hand)::text AS on_hand FROM warehouse_stock
        WHERE product_id = $1 GROUP BY warehouse_id`,
      [item.id],
    );
    expect(stock.rows).toEqual([{ warehouse_id: String(hall.id), on_hand: '24.000' }]);
  });

  it('orders nothing from a warehouse for the hall, by hand or by its minimum', async () => {
    const customer = await partnersApi(app, admin).customer({ name: 'HH Заал' });
    await http()
      .put(`/api/v1/pos/conversions/settings/${hall.id}`)
      .set(bearer(admin))
      .send({ pipelineId, stageId, customerId: customer.id })
      .expect(200);
    // The minimum is above what lies in the hall, and the hall itself is no source for it.
    await http()
      .put('/api/v1/product-locations')
      .set(bearer(admin))
      .send({ warehouseId: hall.id, productId: item.id, minQty: '30', maxQty: '60' })
      .expect(200);
    const run = await http()
      .post('/api/v1/pos/conversions/settings/hall-min/run')
      .set(bearer(admin))
      .set(idempotency())
      .expect(200);
    expect((run.body as { warehouseId: number }[]).find((r) => r.warehouseId === hall.id)).toEqual(
      expect.objectContaining({ low: 1, nothingFree: 1, orders: [], error: null }),
    );

    const byHand = await http()
      .post('/api/v1/pos/conversions')
      .set(bearer(admin))
      .set(idempotency())
      .send({ warehouseId: hall.id, lines: [{ productUnitId: pcs(), qty: '2' }] })
      .expect(409);
    expect((byHand.body as { code: string }).code).toBe('HALL_OWN_PRODUCT');
    const asked = await http()
      .post('/api/v1/transfer-requests')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        destWarehouseId: hall.id,
        lines: [{ productId: item.id, productUnitId: pcs(), qty: '2' }],
      })
      .expect(409);
    expect((asked.body as { code: string }).code).toBe('HALL_OWN_PRODUCT');
  });

  it('keeps the hall’s stock out of the apps until the office ticks the hall', async () => {
    const available = async () =>
      (
        (
          await http()
            .get('/api/v1/sales-rep/products')
            .query({ limit: 50 })
            .set(bearer(rep))
            .expect(200)
        ).body as { data: { id: number; available: string }[] }
      ).data.find((row) => row.id === item.id)?.available;
    expect(await available()).toBe('0');
    await http()
      .put('/api/v1/app-settings')
      .set(bearer(admin))
      .send({
        assortmentSegmentId: null,
        homeSections: { PROMOTIONS: true, DISCOUNTS: true, NEW: true },
        minOrderAmount: null,
        appName: null,
        appColor: null,
        stockWarehouses: { customer: [], staff: [hall.id] },
      })
      .expect(200);
    expect(await available()).toBe('24');
  });

  it('keeps the hall’s levels where goods remain when the home moves back', async () => {
    const dry = await http()
      .post('/api/v1/product-locations/bulk/home')
      .set(bearer(admin))
      .set(idempotency())
      .send({ productIds: [item.id], warehouseId: warehouse.id, dryRun: true })
      .expect(200);
    expect((dry.body as { withStock: unknown[] }).withStock).toEqual([
      { productId: item.id, warehouseId: hall.id },
    ]);
    await bulkHome(warehouse.id);
    expect(await locations()).toEqual([
      { warehouse_id: warehouse.id, is_home: true, min_qty: '30.000' },
      { warehouse_id: hall.id, is_home: false, min_qty: null },
    ]);
  });
});
