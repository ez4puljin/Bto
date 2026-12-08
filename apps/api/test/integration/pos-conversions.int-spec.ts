import type { NestExpressApplication } from '@nestjs/platform-express';
import { Decimal } from '@tugeel/shared/money';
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
interface DetailJson {
  id: number;
  number: string | null;
  status: string;
  salesOrderId: number;
  orderStatus: string;
  stageName: string | null;
  createdByName: string | null;
  arrived: boolean;
  inputs: {
    productId: number;
    orderedQty: string | null;
    qty: string;
    groupId: number | null;
    postedQty: string | null;
    unitCost: string | null;
  }[];
  groups: {
    id: number;
    productIds: number[];
    outputs: { productId: number; qty: string; unitCost: string | null }[];
  }[];
  balance: { ordered: string; converted: string; produced: string; difference: string };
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
 * Supermarket conversions (ADR-0309): a hall's order lands on its transfer pipeline's stage in
 * the sender's name; after the board delivers it, groups of the delivered goods leave the hall's
 * floor and the products they became arrive at the goods' cost (stock document CV). Synthetic
 * data only.
 */
describe('pos conversions', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let cashier: string;
  let wh: WarehouseJson;
  let store: WarehouseJson;
  let shelf: number;
  let bag: ProductJson;
  let juice: ProductJson;
  let gift: ProductJson;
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
  const floorOf = async (productId: number) =>
    (
      await sql.query<{ on_hand: string }>(
        `SELECT bs.on_hand::text FROM bin_stock bs JOIN bins b ON b.id = bs.bin_id
          WHERE bs.product_id = $1 AND b.warehouse_id = $2 AND b.code = 'SALESFLOOR'`,
        [productId, store.id],
      )
    ).rows[0]?.on_hand ?? '0.000';

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    cashier = (await login(app, await seedUser(app, { roles: ['POS_CASHIER'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    wh = await inventory.warehouse('CVW1');
    store = await inventory.warehouse('CVS1', 'STORE');
    shelf = (await inventory.bin(wh.id, 'A-01-01')).id;
    const catalog = catalogApi(app, admin);
    const category = await catalog.category('Хөрвүүлэх бараа');
    const base = await catalog.uomId('PCS');
    bag = await catalog.product({
      sku: '8801',
      name: 'Бэлгийн уут',
      categoryId: category,
      baseUomId: base,
    });
    juice = await catalog.product({
      sku: '8802',
      name: 'Ундаа',
      categoryId: category,
      baseUomId: base,
    });
    gift = await catalog.product({
      sku: '8803',
      name: 'Хүүхдийн бэлэг',
      categoryId: category,
      baseUomId: base,
    });
    for (const product of [bag, juice]) await inventory.setHome(product.id, wh.id);
    const pricing = pricingApi(app, admin);
    const profile = await pricing.profile('Хөрвүүлэлт');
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

  it('sends a hall order to the board and converts the delivered goods into one product', async () => {
    const hall = await partnersApi(app, admin).customer({ name: 'Заал-1' });
    // No settings yet: the hall cannot send.
    const body = {
      warehouseId: store.id,
      lines: [
        { productUnitId: pcs(bag), qty: '4' },
        { productUnitId: pcs(juice), qty: '4' },
      ],
    };
    expect(
      (
        (
          await http()
            .post('/api/v1/pos/conversions')
            .set(bearer(cashier))
            .set(idempotency())
            .send(body)
            .expect(409)
        ).body as ProblemJson
      ).code,
    ).toBe('CONVERSION_LOCATION_MISSING');
    // Only pos.manage saves the settings.
    const settings = {
      pipelineId: pipeline.id,
      stageId: stage('Худалдагчийн Захиалга').id,
      customerId: hall.id,
    };
    await http()
      .put(`/api/v1/pos/conversions/settings/${store.id}`)
      .set(bearer(cashier))
      .send(settings)
      .expect(403);
    await http()
      .put(`/api/v1/pos/conversions/settings/${wh.id}`)
      .set(bearer(admin))
      .send(settings)
      .expect((response) => expect(response.status).toBeGreaterThanOrEqual(400));
    await http()
      .put(`/api/v1/pos/conversions/settings/${store.id}`)
      .set(bearer(admin))
      .send(settings)
      .expect(200);

    const created = (
      await http()
        .post('/api/v1/pos/conversions')
        .set(bearer(cashier))
        .set(idempotency())
        .send(body)
        .expect(201)
    ).body as { id: number };
    const get = async () =>
      (await http().get(`/api/v1/pos/conversions/${created.id}`).set(bearer(cashier)).expect(200))
        .body as DetailJson;
    let detail = await get();
    // The card sits on the landing stage, confirmed and in the sender's name.
    expect(detail).toMatchObject({
      status: 'OPEN',
      number: null,
      stageName: 'Худалдагчийн Захиалга',
      orderStatus: 'CONFIRMED',
      createdByName: 'Тест хэрэглэгч',
      arrived: false,
    });
    const order = await salesApi(app, admin).get(detail.salesOrderId);
    expect(order.customerId).toBe(hall.id);

    // Groups: both goods into the gift; posting waits for the goods.
    await http()
      .put(`/api/v1/pos/conversions/${created.id}/groups`)
      .set(bearer(cashier))
      .send({
        groups: [{ productIds: [bag.id, juice.id], outputs: [{ productId: gift.id, qty: '3' }] }],
      })
      .expect(200);
    const notYet = (
      await http()
        .post(`/api/v1/pos/conversions/${created.id}/post`)
        .set(bearer(cashier))
        .set(idempotency())
        .expect(409)
    ).body as ProblemJson;
    expect(notYet.code).toBe('CONVERSION_GOODS_NOT_ARRIVED');

    // The board picks 3 bags (one fewer) and 4 juices, and moves the card into the hall.
    await move(detail.salesOrderId, stage('Бэлдэх').id).expect(200);
    const lines = (await salesApi(app, admin).get(detail.salesOrderId)).lines;
    const lineOf = (product: ProductJson) =>
      lines.find((line) => line.productId === product.id)?.id;
    await http()
      .post(`/api/v1/sales-orders/${detail.salesOrderId}/pick`)
      .set(bearer(admin))
      .set(idempotency())
      .send({
        lines: [
          { lineId: lineOf(bag), qty: '3', binId: shelf },
          { lineId: lineOf(juice), qty: '4', binId: shelf },
        ],
      })
      .expect(200);
    await move(detail.salesOrderId, stage('Зааланд орсон').id).expect(200);
    expect(await floorOf(bag.id)).toBe('3.000');
    expect(await floorOf(juice.id)).toBe('4.000');

    detail = await get();
    expect(detail.arrived).toBe(true);
    const bagInput = detail.inputs.find((input) => input.productId === bag.id);
    expect(bagInput).toMatchObject({ orderedQty: '4', qty: '3' });

    await http()
      .post(`/api/v1/pos/conversions/${created.id}/post`)
      .set(bearer(cashier))
      .set(idempotency())
      .expect(200);
    detail = await get();
    expect(detail.status).toBe('POSTED');
    expect(detail.number).toMatch(/^CV-\d{4}-\d{6}$/);
    // The goods left the floor and the gift arrived at their cost: 3 × 200 + 4 × 700 = 3,400 for 3.
    expect(await floorOf(bag.id)).toBe('0.000');
    expect(await floorOf(juice.id)).toBe('0.000');
    expect(await floorOf(gift.id)).toBe('3.000');
    expect(new Decimal(detail.groups[0]?.outputs[0]?.unitCost ?? '0').eq('1133.3333')).toBe(true);
    const ledger = (
      await sql.query<{ movement_type: string; qty: string }>(
        `SELECT movement_type, sum(qty_base)::text AS qty FROM stock_ledger
          WHERE doc_type = 'CV' AND doc_id = $1 GROUP BY movement_type ORDER BY movement_type`,
        [created.id],
      )
    ).rows;
    expect(ledger).toEqual([
      { movement_type: 'CONVERSION_IN', qty: '3.000' },
      { movement_type: 'CONVERSION_OUT', qty: '-7.000' },
    ]);
    // Posted once: a second post and a cancel are refused.
    await http()
      .post(`/api/v1/pos/conversions/${created.id}/cancel`)
      .set(bearer(cashier))
      .set(idempotency())
      .expect(409);
  });
});
