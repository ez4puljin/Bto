import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import request from 'supertest';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import { expectReconciled, inventoryApi, type WarehouseJson } from '../harness/inventory';
import { partnersApi } from '../harness/partners';
import { pricingApi } from '../harness/pricing';
import { salesApi } from '../harness/sales';

interface ProblemJson {
  code: string;
  params?: Record<string, unknown>;
}
interface StageJson {
  id: number;
  name: string;
  archivedAt: string | null;
}
interface PipelineJson {
  id: number;
  stages: StageJson[];
}

const ROLES = { VIEW: [], EDIT: [], MOVE: [] };
const NO_ROLES = { VIEW: [], MANAGE: [], ALL_ORDERS: [] };
const stageBody = (name: string, action: string) => ({
  name,
  action,
  printPickList: false,
  printDeliveryNote: false,
  roles: ROLES,
});

/**
 * A hall's automatic order from its minimums (ADR-0330): products at or below the minimum set in
 * the hall go on one HALL_MIN order on the hall's transfer pipeline, never twice; a seller's order
 * of the same product takes it off the automatic order before its picking, and is refused for a
 * product an automatic order is already picking. Synthetic data only.
 */
describe('pos hall minimum orders', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let cashier: string;
  let wh: WarehouseJson;
  let store: WarehouseJson;
  let shelf: number;
  let bag: ProductJson;
  let juice: ProductJson;
  let pipeline: PipelineJson;
  const http = () => request(app.getHttpServer());
  const pcs = (product: ProductJson) => unitOf(product, 'PCS').id;
  const stage = (name: string) => {
    const found = pipeline.stages.find((entry) => entry.name === name && !entry.archivedAt);
    if (!found) throw new Error(`no stage ${name}`);
    return found;
  };
  const move = (orderId: number, stageId: number) =>
    http()
      .post(`/api/v1/sales-orders/${orderId}/move`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ stageId });

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    cashier = (await login(app, await seedUser(app, { roles: ['POS_CASHIER'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    wh = await inventory.warehouse('HMW1');
    store = await inventory.warehouse('HMS1', 'STORE');
    shelf = (await inventory.bin(wh.id, 'A-01-01')).id;
    const catalog = catalogApi(app, admin);
    const category = await catalog.category('Хөрвүүлэх бараа');
    const base = await catalog.uomId('PCS');
    bag = await catalog.product({
      sku: '8811',
      name: 'Бэлгийн уут',
      categoryId: category,
      baseUomId: base,
    });
    juice = await catalog.product({
      sku: '8812',
      name: 'Ундаа',
      categoryId: category,
      baseUomId: base,
    });
    for (const product of [bag, juice]) await inventory.setHome(product.id, wh.id);
    const pricing = pricingApi(app, admin);
    const profile = await pricing.profile('Заалны доод');
    await pricing.terms(bag.id, '300', profile, null);
    await pricing.terms(juice.id, '1000', profile, null);
    await http()
      .post('/api/v1/pricing/sale-ready')
      .set(bearer(admin))
      .set(idempotency())
      .send({ productIds: [bag.id, juice.id] })
      .expect(200);
    for (const [product, cost] of [
      [bag, '200'],
      [juice, '700'],
    ] as const) {
      const created = await http()
        .post('/api/v1/adjustments')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          warehouseId: wh.id,
          reason: 'SURPLUS',
          lines: [{ productUnitId: pcs(product), enteredQty: '20', binId: shelf, unitCost: cost }],
        })
        .expect(201);
      const id = (created.body as { id: number }).id;
      await http().post(`/api/v1/adjustments/${id}/submit`).set(bearer(admin)).expect(200);
      await http()
        .post(`/api/v1/adjustments/${id}/post`)
        .set(bearer(admin))
        .set(idempotency())
        .send({})
        .expect(200);
    }
    const boardId = (
      (
        await http()
          .post('/api/v1/sales-boards')
          .set(bearer(admin))
          .send({ name: 'Заал' })
          .expect(201)
      ).body as { id: number }
    ).id;
    pipeline = (
      await http()
        .post('/api/v1/sales-pipelines')
        .set(bearer(admin))
        .send({
          boardId,
          name: 'Агуулах ---> Заал',
          visibility: 'PUBLIC',
          ownOrdersOnly: false,
          kind: 'TRANSFER',
          transferWarehouseId: store.id,
          roles: NO_ROLES,
          stages: [
            stageBody('Худалдагчийн Захиалга', 'CONFIRM'),
            stageBody('Бэлдэх', 'PICK'),
            stageBody('Зааланд орсон', 'TRANSFER'),
          ],
        })
        .expect(201)
    ).body as PipelineJson;
  });
  afterAll(async () => {
    await expectReconciled(app);
    await sql.end();
    await app.close();
  });

  const run = async () =>
    (
      await http()
        .post('/api/v1/pos/conversions/settings/hall-min/run')
        .set(bearer(admin))
        .set(idempotency())
        .expect(200)
    ).body as {
      warehouseId: number;
      low: number;
      alreadyOrdered: number;
      orders: { id: number; lines: number }[];
      error: string | null;
    }[];
  const linesOf = async (orderId: number) =>
    (await salesApi(app, admin).get(orderId)).lines.map((line) => ({
      productId: line.productId,
      qty: line.qty,
    }));
  const order = (lines: { productUnitId: number; qty: string }[]) =>
    http()
      .post('/api/v1/pos/conversions')
      .set(bearer(cashier))
      .set(idempotency())
      .send({ warehouseId: store.id, lines });
  const activeReservations = async (orderId: number) =>
    (
      await sql.query<{ product_id: string }>(
        `SELECT product_id::text FROM stock_reservations
          WHERE doc_type = 'SO' AND doc_id = $1 AND status = 'ACTIVE' ORDER BY product_id`,
        [orderId],
      )
    ).rows.map((row) => Number(row.product_id));

  it('orders what fell to its minimum once, and gives way to a seller', async () => {
    const hall = await partnersApi(app, admin).customer({ name: 'Заал-Д' });
    await http()
      .put(`/api/v1/pos/conversions/settings/${store.id}`)
      .set(bearer(admin))
      .send({
        pipelineId: pipeline.id,
        stageId: stage('Худалдагчийн Захиалга').id,
        customerId: hall.id,
      })
      .expect(200);
    // No minimum anywhere: nothing is ordered.
    expect((await run())[0]).toMatchObject({ low: 0, orders: [] });
    for (const [product, levels] of [
      [bag, { minQty: '5', maxQty: '10' }],
      [juice, { minQty: '3' }],
    ] as const) {
      await http()
        .put('/api/v1/product-locations')
        .set(bearer(admin))
        .send({ warehouseId: store.id, productId: product.id, ...levels })
        .expect(200);
    }

    // The hall is empty: bag up to its maximum (10), juice twice its minimum (6).
    const first = (await run())[0];
    expect(first).toMatchObject({ low: 2, alreadyOrdered: 0, error: null });
    expect(first?.orders).toHaveLength(1);
    const autoId = first?.orders[0]?.id ?? 0;
    const auto = await salesApi(app, admin).get(autoId);
    expect(auto).toMatchObject({
      status: 'CONFIRMED',
      customerId: hall.id,
      stageName: 'Худалдагчийн Захиалга',
    });
    expect(
      (
        await sql.query<{ auto_reason: string }>(
          'SELECT auto_reason FROM sales_orders WHERE id = $1',
          [autoId],
        )
      ).rows[0]?.auto_reason,
    ).toBe('HALL_MIN');
    expect(await linesOf(autoId)).toEqual(
      expect.arrayContaining([
        { productId: bag.id, qty: '10' },
        { productId: juice.id, qty: '6' },
      ]),
    );
    // Never twice: the next run finds both on the open order.
    expect((await run())[0]).toMatchObject({ low: 2, alreadyOrdered: 2, orders: [] });

    // A seller orders 4 bags before the picking began: the bag leaves the automatic order, its
    // reservation with it; the seller's quantity stands.
    const sellerBag = (await order([{ productUnitId: pcs(bag), qty: '4' }]).expect(201)).body as {
      id: number;
    };
    expect(await linesOf(autoId)).toEqual([{ productId: juice.id, qty: '6' }]);
    expect(await activeReservations(autoId)).toEqual([juice.id]);
    // The juice too: the automatic order is left empty and cancelled.
    await order([{ productUnitId: pcs(juice), qty: '2' }]).expect(201);
    expect((await salesApi(app, admin).get(autoId)).status).toBe('CANCELLED');
    // The sellers' orders are open: nothing is ordered automatically.
    expect((await run())[0]).toMatchObject({ alreadyOrdered: 2, orders: [] });

    // The sellers' orders are cancelled; a new automatic order is picked; a seller's order of a
    // product being picked is refused (only that product: nothing left).
    const conversions = (await http().get('/api/v1/pos/conversions').set(bearer(admin)).expect(200))
      .body as { data: { id: number; salesOrderId: number }[] };
    for (const row of conversions.data) {
      await http()
        .post(`/api/v1/sales-orders/${row.salesOrderId}/cancel`)
        .set(bearer(admin))
        .set(idempotency())
        .send({ reason: 'Туршилт' })
        .expect(200);
    }
    const again = (await run())[0];
    expect(again?.orders).toHaveLength(1);
    const pickedId = again?.orders[0]?.id ?? 0;
    await move(pickedId, stage('Бэлдэх').id).expect(200);
    const lines = (await salesApi(app, admin).get(pickedId)).lines;
    await http()
      .post(`/api/v1/sales-orders/${pickedId}/picks/${lines[0]?.warehouseId}/take`)
      .set(bearer(admin))
      .send({})
      .expect(200);
    const refused = (await order([{ productUnitId: pcs(bag), qty: '1' }]).expect(409))
      .body as ProblemJson;
    expect(refused.code).toBe('HALL_ALREADY_ORDERED');
    // Picked whole, it is in the hall and closed by itself (ADR-0413): the seller may order again.
    await http()
      .post(`/api/v1/sales-orders/${pickedId}/pick`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ lines: lines.map((line) => ({ lineId: line.id, qty: line.qty, binId: shelf })) })
      .expect(200);
    expect((await salesApi(app, admin).get(pickedId)).status).toBe('DELIVERED');
    await order([{ productUnitId: pcs(bag), qty: '1' }]).expect(201);
    expect(sellerBag.id).toBeGreaterThan(0);
  });
});
