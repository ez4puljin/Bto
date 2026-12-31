import type { NestExpressApplication } from '@nestjs/platform-express';
import { businessDate } from '@tugeel/shared/time';
import type { Client } from 'pg';
import request from 'supertest';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { type AppStore, appStore, storeOrderBody } from '../harness/customer-app';
import { salesFlow } from '../harness/finance';
import { bearer, login, seedUser } from '../harness/identity';
import { expectReconciled } from '../harness/inventory';
import { pricingApi } from '../harness/pricing';
import { orderBody, type OrderJson } from '../harness/sales';

type Detail = OrderJson & {
  updatedAt: string;
  changes: {
    version: number;
    lines: { kind: string; unitName: string; qtyBefore: string; qtyAfter: string }[];
  }[];
};

/**
 * An order waiting while the count of its box changes (ADR-0433; owner 2026-12-31, order
 * 20261231_0017: «Энэ нэгж хуучирсан байна»): it is confirmed in the box of now, never refused.
 */
describe('orders in a unit superseded meanwhile (ADR-0433)', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let flow: Awaited<ReturnType<typeof salesFlow>>;
  let profile: number;
  let boxUom: number;
  let store: AppStore;
  let sku = 9200;
  const today = businessDate();
  const http = () => request(app.getHttpServer());

  /** A product at 1000 a piece, sold by a box of 15 too, 200 pieces on the shelf. */
  const boxed = async (): Promise<{ product: ProductJson; box: number }> => {
    sku += 1;
    const product = await flow.product(String(sku), `Ундаа ${sku}`, '1000', '200');
    const unit = await http()
      .post(`/api/v1/products/${product.id}/units`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ uomId: boxUom, factorToBase: '15' })
      .expect(201);
    await pricingApi(app, admin).terms(product.id, '1000', profile, boxUom);
    return { product, box: unitOf(unit.body as ProductJson, 'BOX').id };
  };
  const supersede = async (unitId: number, factorToBase: string): Promise<number> =>
    (
      (
        await http()
          .post(`/api/v1/product-units/${unitId}/supersede`)
          .set(bearer(admin))
          .set(idempotency())
          .send({ factorToBase })
          .expect(201)
      ).body as { id: number }
    ).id;
  const get = async (id: number) => (await flow.orders.get(id)) as Detail;
  const reserved = async (orderId: number) =>
    (
      await sql.query<{ qty: string }>(
        `SELECT coalesce(sum(qty_base), 0)::float8::text AS qty FROM stock_reservations
          WHERE doc_type = 'SO' AND doc_id = $1 AND status = 'ACTIVE'`,
        [orderId],
      )
    ).rows[0]?.qty;

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    flow = await salesFlow(app, admin, 'RNU');
    profile = await pricingApi(app, admin).profile('Хайрцагтай ундаа');
    boxUom = await catalogApi(app, admin).uomId('BOX');
    store = await appStore(app, admin);
    await http()
      .put('/api/v1/sales-settings/channels')
      .set(bearer(admin))
      .send({
        channel: 'CUSTOMER_APP',
        pipelineId: flow.pipeline.id,
        stageId: flow.stage('Захиалга').id,
      })
      .expect(200);
  });
  afterAll(async () => {
    await expectReconciled(app);
    await sql.end();
    await app.close();
  });

  it('confirms an app order with as many boxes of the new count, and says so in its history', async () => {
    const { product, box } = await boxed();
    const sent = (
      await store.api.send(storeOrderBody(today, [{ productUnitId: box, qty: '5' }])).expect(201)
    ).body as { id: number; estimatedTotal: string };
    expect(sent.estimatedTotal).toBe('75000');
    const now = await supersede(box, '12');
    // The store still reads an estimate, at the box of now.
    expect((await store.api.get(`/orders/${sent.id}`).expect(200)).body).toMatchObject({
      estimatedTotal: '60000',
    });
    await flow.confirm(sent.id).expect(200);
    const order = await get(sent.id);
    expect(order).toMatchObject({ status: 'CONFIRMED', total: '60000' });
    expect(order.lines).toEqual([
      expect.objectContaining({
        productId: product.id,
        productUnitId: now,
        qty: '5',
        originalQty: '5',
        factorSnapshot: '12',
        qtyBase: '60',
        qtyApproved: '60',
      }),
    ]);
    expect(await reserved(sent.id)).toBe('60');
    expect(order.changes).toEqual([
      expect.objectContaining({
        version: 1,
        lines: [
          expect.objectContaining({
            kind: 'CHANGED',
            unitName: 'ш',
            qtyBefore: '75',
            qtyAfter: '60',
          }),
        ],
      }),
    ]);
  });

  it('keeps the pieces when the box is no longer sold', async () => {
    const { product, box } = await boxed();
    const draft = await flow.draft(store.customerId, [{ productUnitId: box, qty: '2' }]);
    await http()
      .post(`/api/v1/product-units/${box}/retire`)
      .set(bearer(admin))
      .set(idempotency())
      .send({})
      .expect(200);
    await flow.confirm(draft.id).expect(200);
    const order = await get(draft.id);
    expect(order.lines).toEqual([
      expect.objectContaining({
        productUnitId: unitOf(product, 'PCS').id,
        qty: '30',
        originalQty: '30',
        qtyBase: '30',
      }),
    ]);
    // The same goods: no version of the history.
    expect(order.changes).toEqual([]);
  });

  it('saves a draft and a confirmed order opened before the change', async () => {
    const { box } = await boxed();
    const place = { pipelineId: flow.pipeline.id, stageId: flow.stage('Захиалга').id };
    const draft = await flow.draft(store.customerId, [{ productUnitId: box, qty: '2' }]);
    const placed = await flow.draft(store.customerId, [{ productUnitId: box, qty: '2' }]);
    await flow.confirm(placed.id).expect(200);
    const now = await supersede(box, '12');
    for (const id of [draft.id, placed.id]) {
      const saved = (
        await flow.orders
          .update(id, orderBody(store.customerId, [{ productUnitId: box, qty: '3' }], place))
          .expect(200)
      ).body as Detail;
      expect(saved.lines).toEqual([
        expect.objectContaining({ productUnitId: now, qty: '3', qtyBase: '36' }),
      ]);
    }
    expect(await reserved(placed.id)).toBe('36');
    // The first ordered quantity stays (ADR-0178).
    expect((await get(placed.id)).lines[0]).toMatchObject({ originalQty: '2', total: '36000' });
  });

  it('changes a line of a confirmed order in the box it was confirmed in', async () => {
    const { box } = await boxed();
    const draft = await flow.draft(store.customerId, [{ productUnitId: box, qty: '5' }]);
    await flow.confirm(draft.id).expect(200);
    await supersede(box, '12');
    const order = await get(draft.id);
    // Nothing moved by itself: the goods of a confirmed order are counted already.
    expect(order.lines[0]).toMatchObject({ productUnitId: box, qty: '5', qtyBase: '75' });
    const changed = (
      await http()
        .patch(`/api/v1/sales-orders/${draft.id}/lines`)
        .set(bearer(admin))
        .send({
          expectedUpdatedAt: order.updatedAt,
          lines: [{ lineId: order.lines[0]?.id, qty: '4' }],
          exclude: [],
          restore: [],
          add: [],
        })
        .expect(200)
    ).body as Detail;
    expect(changed.lines[0]).toMatchObject({ productUnitId: box, qty: '4', qtyBase: '60' });
    // 60 pieces are five whole boxes of twelve today.
    expect(changed.total).toBe('60000');
    expect(await reserved(draft.id)).toBe('60');
  });
});
