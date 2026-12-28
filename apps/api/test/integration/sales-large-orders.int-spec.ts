import type { NestExpressApplication } from '@nestjs/platform-express';
import { businessDate } from '@tugeel/shared/time';
import request from 'supertest';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, idempotency } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import { expectReconciled, inventoryApi } from '../harness/inventory';
import { partnersApi } from '../harness/partners';
import { pricingApi } from '../harness/pricing';
import { salesApi } from '../harness/sales';
import { repApi, repOrderBody } from '../harness/sales-rep';

interface PipelineJson {
  id: number;
  stages: { id: number; name: string }[];
}
interface CheckJson {
  state: string;
  lines: { productId: number; sentQty: string }[];
}

/** More than one order held before (300), and more than one part's check held (500). */
const LINES = 620;
const chunks = <T>(rows: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(rows.length / size) }, (_, at) =>
    rows.slice(at * size, (at + 1) * size),
  );

/**
 * One order of far more than 300 products from the staff app (owner 2026-12-28 «ажилтны апп бараа
 * сагслахдаа лимитгүй болго»): quoted, sent, picked, moved into the hall and checked there as one
 * order. Synthetic data only.
 */
// Hundreds of lines through every step take longer than one small order.
jest.setTimeout(60_000);

describe('large sales orders', () => {
  let app: NestExpressApplication;
  let admin: string;
  let shelf: number;
  let warehouseId: number;
  let customerId: number;
  let pipeline: PipelineJson;
  let units: { productId: number; unitId: number }[];
  const http = () => request(app.getHttpServer());
  const stage = (name: string) => {
    const found = pipeline.stages.find((entry) => entry.name === name);
    if (!found) throw new Error(`no stage ${name}`);
    return found.id;
  };

  beforeAll(async () => {
    app = await createHttpApp();
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    const wh = await inventory.warehouse('LGW1');
    const hall = await inventory.warehouse('LGS1', 'STORE');
    warehouseId = wh.id;
    shelf = (await inventory.bin(wh.id, 'A-01-01')).id;
    const catalog = catalogApi(app, admin);
    const category = await catalog.category('Том захиалгын бараа');
    const base = await catalog.uomId('PCS');
    const pricing = pricingApi(app, admin);
    const profile = await pricing.profile('Том захиалга');
    // The goods of a whole cart at once: one by one through the API they take a minute.
    const sql = await connectAs('app');
    try {
      const made = await sql.query<{ product_id: string; id: string }>(
        `WITH made AS (
           INSERT INTO products (sku, name, search_text, search_phonetic, search_version, category_id, sale_ready_at)
           SELECT (70000 + g)::text, 'Бараа ' || g, 'бараа ' || g, 'бара ' || g, 1, $1, now()
             FROM generate_series(1, $2::int) g
           RETURNING id),
         homes AS (
           INSERT INTO product_locations (warehouse_id, product_id, is_home) SELECT $3, id, true FROM made),
         prices AS (
           INSERT INTO product_prices (product_id, warehouse_price, profile_id, valid_from)
           SELECT id, 300, $4, $5::date FROM made)
         INSERT INTO product_units (product_id, uom_id, factor_to_base, is_base, is_default_sales, is_default_purchase)
         SELECT id, $6, 1, true, true, true FROM made
         RETURNING product_id, id`,
        [category, LINES, wh.id, profile, businessDate(), base],
      );
      units = made.rows.map((row) => ({
        productId: Number.parseInt(row.product_id, 10),
        unitId: Number.parseInt(row.id, 10),
      }));
    } finally {
      await sql.end();
    }
    for (const part of chunks(units, 200)) {
      const created = await http()
        .post('/api/v1/adjustments')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          warehouseId,
          reason: 'SURPLUS',
          lines: part.map((unit) => ({
            productUnitId: unit.unitId,
            enteredQty: '40',
            binId: shelf,
            unitCost: '200',
          })),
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
    const board = await http()
      .post('/api/v1/sales-boards')
      .set(bearer(admin))
      .send({ name: 'Том' })
      .expect(201);
    const stageBody = (name: string, action: string) => ({
      name,
      action,
      printPickList: false,
      printDeliveryNote: false,
      roles: { VIEW: [], EDIT: [], MOVE: [] },
    });
    pipeline = (
      await http()
        .post('/api/v1/sales-pipelines')
        .set(bearer(admin))
        .send({
          boardId: (board.body as { id: number }).id,
          name: 'Агуулах → Заал том',
          visibility: 'PUBLIC',
          ownOrdersOnly: false,
          kind: 'TRANSFER',
          transferWarehouseId: hall.id,
          roles: { VIEW: [], MANAGE: [], ALL_ORDERS: [] },
          stages: [
            stageBody('Захиалга', 'CONFIRM'),
            stageBody('Бэлдэх', 'PICK'),
            stageBody('Зааланд орсон', 'TRANSFER'),
          ],
        })
        .expect(201)
    ).body as PipelineJson;
    customerId = (await partnersApi(app, admin).customer({ name: 'Том захиалгын заал' })).id;
  });
  afterAll(async () => {
    await expectReconciled(app);
    await app.close();
  });

  it('quotes, sends, picks, transfers and checks one order of every product', async () => {
    const lines = units.map((unit) => ({ productUnitId: unit.unitId, qty: '2' }));
    const quote = await http()
      .post('/api/v1/pricing/quote')
      .set(bearer(admin))
      .send({ list: 'WHOLESALE', lines })
      .expect(200);
    expect((quote.body as { lines: unknown[] }).lines).toHaveLength(LINES);

    const order = await repApi(app, admin).order(
      repOrderBody(stage('Захиалга'), customerId, lines),
    );
    expect(order.status).toBe('CONFIRMED');
    expect(order.lines).toHaveLength(LINES);

    const move = (stageId: number) =>
      http()
        .post(`/api/v1/sales-orders/${order.id}/move`)
        .set(bearer(admin))
        .set(idempotency())
        .send({ stageId })
        .expect(200);
    await move(stage('Бэлдэх'));
    const picked = await salesApi(app, admin).get(order.id);
    await http()
      .post(`/api/v1/sales-orders/${order.id}/pick`)
      .set(bearer(admin))
      .set(idempotency())
      .send({
        lines: picked.lines.map((line) => ({ lineId: line.id, qty: line.qtyBase, binId: shelf })),
      })
      .expect(200);
    await move(stage('Зааланд орсон'));
    expect((await salesApi(app, admin).get(order.id)).status).toBe('DELIVERED');

    const path = `/api/v1/sales-transfer-checks/${order.id}/${warehouseId}`;
    const counted = await http()
      .put(`${path}/counts`)
      .set(bearer(admin))
      .send({ lines: units.map((unit) => ({ productId: unit.productId, qty: '2' })) })
      .expect(200);
    expect((counted.body as CheckJson).lines).toHaveLength(LINES);
    const done = await http()
      .post(`${path}/submit`)
      .set(bearer(admin))
      .set(idempotency())
      .send({})
      .expect(200);
    expect((done.body as CheckJson).state).toBe('DONE');
  });
});
