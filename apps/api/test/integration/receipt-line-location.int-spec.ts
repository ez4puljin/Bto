import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import request from 'supertest';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import { expectReconciled, inventoryApi, postReceipt } from '../harness/inventory';
import { partnersApi } from '../harness/partners';

interface ReceiptJson {
  id: number;
  status: string;
  costingStatus: string;
  warehouses: { id: number }[];
  lines: {
    id: number;
    warehouseId: number;
    homeWarehouseName: string | null;
    binCode: string;
    enteredQty: string;
    freeGoods?: boolean;
  }[];
}

/**
 * ADR-0412 (owner 2026-12-27 «бараа сонгоход үндсэн байршил автоматаар бөглөгдөнө гэхдээ гараар өөр
 * байршил сонгох боломжтой байна»): a receipt line goes to its product's home unless another
 * warehouse or hall is chosen on it, and the home stays as it is.
 */
describe('a receipt line’s location chosen by hand', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let supplierId: number;
  let home: { id: number; name: string };
  let other: { id: number; name: string };
  let hall: { id: number; name: string };
  let item: ProductJson;
  const http = () => request(app.getHttpServer());
  const pcs = () => unitOf(item, 'PCS').id;
  const onHand = async (warehouseId: number) =>
    (
      await sql.query<{ q: string }>(
        `SELECT coalesce(sum(qty_base), 0)::int::text AS q FROM stock_ledger
          WHERE warehouse_id = $1 AND product_id = $2`,
        [warehouseId, item.id],
      )
    ).rows[0]?.q;
  const homes = async (productId: number) =>
    (
      await sql.query<{ id: number }>(
        `SELECT warehouse_id::int AS id FROM product_locations WHERE product_id = $1 AND is_home`,
        [productId],
      )
    ).rows.map((row) => row.id);
  const create = (lines: Record<string, unknown>[], status = 201) =>
    http()
      .post('/api/v1/receipts')
      .set(bearer(admin))
      .set(idempotency())
      .send({ supplierId, lines })
      .expect(status);
  const patchLine = (id: number | undefined, body: Record<string, unknown>, status = 200) =>
    http().patch(`/api/v1/receipt-lines/${id}`).set(bearer(admin)).send(body).expect(status);

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    home = await inventory.warehouse('RLL1');
    other = await inventory.warehouse('RLL2');
    hall = await inventory.warehouse('RLL3', 'STORE');
    supplierId = (await partnersApi(app, admin).supplier({ name: 'RLL нийлүүлэгч' })).id;
    const catalog = catalogApi(app, admin);
    item = await catalog.product({
      sku: '9974401',
      name: 'RLL салат',
      categoryId: await catalog.category('RLL хүнс'),
      baseUomId: await catalog.uomId('PCS'),
    });
    await inventory.setHome(item.id, home.id);
  });
  afterAll(async () => {
    if (app) await expectReconciled(app);
    await sql?.end();
    await app?.close();
  });

  it('fills the home, takes another warehouse or a hall, and leaves the home alone', async () => {
    const draft = (
      await create([
        { productUnitId: pcs(), enteredQty: '5', docUnitPrice: '3000' },
        { productUnitId: pcs(), enteredQty: '20', docUnitPrice: '3000', warehouseId: hall.id },
        { productUnitId: pcs(), enteredQty: '7', docUnitPrice: '3000', warehouseId: other.id },
      ])
    ).body as ReceiptJson;
    expect(draft.lines).toEqual([
      expect.objectContaining({ warehouseId: home.id, homeWarehouseName: null }),
      expect.objectContaining({ warehouseId: hall.id, homeWarehouseName: home.name }),
      expect.objectContaining({ warehouseId: other.id, homeWarehouseName: home.name }),
    ]);
    await postReceipt(app, admin, draft.id);
    expect(await Promise.all([home.id, hall.id, other.id].map(onHand))).toEqual(['5', '20', '7']);
    expect(await homes(item.id)).toEqual([home.id]);
  });

  it('moves a draft line and keeps its quantity and price', async () => {
    const draft = (await create([{ productUnitId: pcs(), enteredQty: '4', docUnitPrice: '3000' }]))
      .body as ReceiptJson;
    const lineId = draft.lines[0]?.id;
    const moved = (await patchLine(lineId, { warehouseId: hall.id })).body as ReceiptJson;
    expect(moved.warehouses.map((row) => row.id)).toEqual([hall.id]);
    expect(moved.lines[0]).toMatchObject({
      warehouseId: hall.id,
      binCode: 'RECEIVING',
      enteredQty: '4',
      docUnitPrice: '3000.00',
    });
    const back = (await patchLine(lineId, { warehouseId: home.id })).body as ReceiptJson;
    expect(back.lines[0]).toMatchObject({ warehouseId: home.id, homeWarehouseName: null });

    const transit = (
      await sql.query<{ id: number }>(`SELECT id::int FROM warehouses WHERE kind = 'TRANSIT'`)
    ).rows[0]?.id;
    const refused = await patchLine(lineId, { warehouseId: transit }, 422);
    expect((refused.body as { code: string }).code).toBe('WAREHOUSE_KIND_NOT_ALLOWED');
    const made = await create(
      [{ productUnitId: pcs(), enteredQty: '1', warehouseId: transit }],
      422,
    );
    expect((made.body as { code: string }).code).toBe('WAREHOUSE_KIND_NOT_ALLOWED');
  });

  it('refuses a line into a warehouse whose keeper has confirmed', async () => {
    const keeper = (
      await login(app, await seedUser(app, { roles: ['WAREHOUSE'], warehouseIds: [home.id] }))
    ).accessToken;
    const draft = (
      await create([
        { productUnitId: pcs(), enteredQty: '1' },
        { productUnitId: pcs(), enteredQty: '2', warehouseId: other.id },
      ])
    ).body as ReceiptJson;
    await http()
      .patch(`/api/v1/receipts/${draft.id}`)
      .set(bearer(admin))
      .send({ noteTotalQty: '3' })
      .expect(200);
    const confirmed = await http()
      .post(`/api/v1/receipts/${draft.id}/post`)
      .set(bearer(keeper))
      .set(idempotency())
      .expect(200);
    expect((confirmed.body as ReceiptJson).status).toBe('DRAFT');
    const refused = await patchLine(draft.lines[1]?.id, { warehouseId: home.id }, 409);
    expect((refused.body as { code: string }).code).toBe('RECEIPT_WAREHOUSE_CONFIRMED');
    await http()
      .post(`/api/v1/receipts/${draft.id}/lines`)
      .set(bearer(admin))
      .send({ productUnitId: pcs(), enteredQty: '1', warehouseId: hall.id })
      .expect(201);
  });

  it('takes a receipt of free goods alone, from its first line to its price check', async () => {
    const before = Number(await onHand(hall.id));
    const draft = (
      await create([
        { productUnitId: pcs(), enteredQty: '6', freeGoods: true, warehouseId: hall.id },
      ])
    ).body as ReceiptJson;
    expect(draft.lines[0]).toMatchObject({ freeGoods: true, warehouseId: hall.id });
    await postReceipt(app, admin, draft.id);
    expect(Number(await onHand(hall.id))).toBe(before + 6);
    await http()
      .put(`/api/v1/receipts/${draft.id}/costs`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ costingVersion: 0, lines: [{ lineId: draft.lines[0]?.id, freeGoods: true }] })
      .expect(200);
    const costed = (await http().get(`/api/v1/receipts/${draft.id}`).set(bearer(admin)).expect(200))
      .body as ReceiptJson & { totals: { netTotal: string; costTotal: string } };
    expect(costed.costingStatus).toBe('COSTED');
    expect(Number(costed.totals.netTotal)).toBe(0);
    expect(Number(costed.totals.costTotal)).toBe(0);
  });
});
