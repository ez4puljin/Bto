import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import request from 'supertest';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import { expectReconciled, inventoryApi, type WarehouseJson } from '../harness/inventory';
import { type CustomerJson, partnersApi } from '../harness/partners';
import { pricingApi } from '../harness/pricing';
import { orderBody, type OrderJson, salesApi } from '../harness/sales';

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
interface ShareJson {
  orderId: number;
  lineId: number;
  qtyBase: string;
  qtyApproved: string;
  qtyPicked: string | null;
}
interface BatchJson {
  id: number;
  stageId: number | null;
  dissolvedAt: string | null;
  orders: { id: number; status: string; customerName: string }[];
  warehouses: {
    warehouseId: number;
    status: string;
    pickerNames: string[];
    orderIds: number[];
    products: { productId: number; qtyBase: string; shares: ShareJson[] }[];
  }[];
}

const ROLES = { VIEW: [], EDIT: [], MOVE: [] };
const stageBody = (name: string, action: string) => ({
  name,
  action,
  printPickList: false,
  printDeliveryNote: false,
  roles: ROLES,
});

/**
 * «Ачилтаар бэлдэх» (ADR-0280): two orders of one stage gathered into a batch move together (one
 * alone is refused), each warehouse sees a product once with every orderer's share, a keeper picks
 * their warehouse for both orders at once, the sale waits for every warehouse and then posts per
 * order; a batch is dissolved, never deleted. Synthetic data.
 */
describe('sales batches', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let keeperA: string;
  let keeperB: string;
  let whA: WarehouseJson;
  let whB: WarehouseJson;
  let shelfA: number;
  let shelfB: number;
  let cola: ProductJson;
  let beer: ProductJson;
  let floorA: CustomerJson;
  let floorB: CustomerJson;
  let pipeline: PipelineJson;
  const http = () => request(app.getHttpServer());
  const pcs = (product: ProductJson) => unitOf(product, 'PCS').id;
  const stage = (name: string) => {
    const found = pipeline.stages.find((entry) => entry.name === name && !entry.archivedAt);
    if (!found) throw new Error(`no stage ${name}`);
    return found;
  };
  const draft = (customerId: number, colaQty: string, beerQty: string) =>
    salesApi(app, admin).draft(
      orderBody(
        customerId,
        [
          { productUnitId: pcs(cola), qty: colaQty },
          { productUnitId: pcs(beer), qty: beerQty },
        ],
        { pipelineId: pipeline.id },
      ),
    );
  const detail = async (id: number) =>
    (await http().get(`/api/v1/sales-orders/${id}`).set(bearer(admin)).expect(200))
      .body as OrderJson & { batchId: number | null };
  const batch = async (token: string, id: number) =>
    (await http().get(`/api/v1/sales-batches/${id}`).set(bearer(token)).expect(200))
      .body as BatchJson;
  const moveBatch = (id: number, stageName: string) =>
    http()
      .post(`/api/v1/sales-batches/${id}/move`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ stageId: stage(stageName).id });
  const ledgerDocs = async (orderIds: number[]) =>
    (
      await sql.query<{ doc_id: string }>(
        `SELECT DISTINCT doc_id::text FROM stock_ledger
          WHERE doc_type = 'SO' AND movement_type = 'DELIVERY_ISSUE' AND doc_id = ANY($1::bigint[])
          ORDER BY 1`,
        [orderIds],
      )
    ).rows.map((row) => Number.parseInt(row.doc_id, 10));

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    whA = await inventory.warehouse('BTA');
    whB = await inventory.warehouse('BTB');
    shelfA = (await inventory.bin(whA.id, 'A-01-01')).id;
    shelfB = (await inventory.bin(whB.id, 'B-01-01')).id;
    keeperA = (
      await login(app, await seedUser(app, { roles: ['WAREHOUSE'], warehouseIds: [whA.id] }))
    ).accessToken;
    keeperB = (
      await login(app, await seedUser(app, { roles: ['WAREHOUSE'], warehouseIds: [whB.id] }))
    ).accessToken;
    const catalog = catalogApi(app, admin);
    const category = await catalog.category('Ачилтын бараа');
    const base = await catalog.uomId('PCS');
    cola = await catalog.product({
      sku: '7921',
      name: 'Кола',
      categoryId: category,
      baseUomId: base,
    });
    beer = await catalog.product({
      sku: '7922',
      name: 'Пиво',
      categoryId: category,
      baseUomId: base,
    });
    await inventory.setHome(cola.id, whA.id);
    await inventory.setHome(beer.id, whB.id);
    const pricing = pricingApi(app, admin);
    const profile = await pricing.profile('Ачилт: Ундаа');
    await pricing.terms(cola.id, '1000', profile, null);
    await pricing.terms(beer.id, '2000', profile, null);
    await http()
      .post('/api/v1/pricing/sale-ready')
      .set(bearer(admin))
      .set(idempotency())
      .send({ productIds: [cola.id, beer.id] })
      .expect(200);
    for (const [product, wh, shelf] of [
      [cola, whA, shelfA],
      [beer, whB, shelfB],
    ] as const) {
      const created = await http()
        .post('/api/v1/adjustments')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          warehouseId: wh.id,
          reason: 'SURPLUS',
          lines: [{ productUnitId: pcs(product), enteredQty: '50', binId: shelf, unitCost: '500' }],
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
    const partners = partnersApi(app, admin);
    floorA = await partners.customer({ name: 'А тасаг' });
    floorB = await partners.customer({ name: 'Б тасаг' });
    const board = (
      (
        await http()
          .post('/api/v1/sales-boards')
          .set(bearer(admin))
          .send({ name: 'Ачилт' })
          .expect(201)
      ).body as { id: number }
    ).id;
    pipeline = (
      await http()
        .post('/api/v1/sales-pipelines')
        .set(bearer(admin))
        .send({
          boardId: board,
          name: 'Ачилтын борлуулалт',
          visibility: 'PUBLIC',
          ownOrdersOnly: false,
          kind: 'SALES',
          roles: { VIEW: [], MANAGE: [], ALL_ORDERS: [] },
          stages: [
            stageBody('Ирсэн', 'NONE'),
            stageBody('Нөөцлөх', 'CONFIRM'),
            stageBody('Бэлдэх', 'PICK'),
            stageBody('Борлуулалт', 'SALE'),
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

  it('moves, picks by warehouse and sells a batch, posting per order', async () => {
    const first = await draft(floorA.id, '5', '3');
    const second = await draft(floorB.id, '2', '4');
    const created = await http()
      .post('/api/v1/sales-batches')
      .set(bearer(admin))
      .set(idempotency())
      .send({ orderIds: [second.id, first.id] })
      .expect(201);
    const id = (created.body as BatchJson).id;
    expect((await detail(first.id)).batchId).toBe(id);

    // A batched order does not move alone; the batch moves both and confirms each.
    const alone = await http()
      .post(`/api/v1/sales-orders/${first.id}/move`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ stageId: stage('Нөөцлөх').id })
      .expect(409);
    expect((alone.body as ProblemJson).code).toBe('ORDER_IN_BATCH');
    await moveBatch(id, 'Нөөцлөх').expect(200);
    expect((await detail(first.id)).status).toBe('CONFIRMED');
    expect((await detail(second.id)).status).toBe('CONFIRMED');
    await moveBatch(id, 'Бэлдэх').expect(200);

    // The board's cards carry the batch, and how far its orders are that a filter leaves out.
    interface CardJson {
      id: number;
      batchId: number | null;
      batchRest: { status: string; picks: { warehouseId: number; status: string }[] }[];
    }
    const cardsOf = async (query: Record<string, unknown> = {}, token = admin) =>
      (
        (
          await http()
            .get(`/api/v1/sales-pipelines/${pipeline.id}/cards`)
            .query(query)
            .set(bearer(token))
            .expect(200)
        ).body as { cards: CardJson[] }[]
      )
        .flatMap((entry) => entry.cards)
        .filter((card) => card.batchId === id);
    const everyone = await cardsOf();
    expect(everyone.map((card) => card.id).sort()).toEqual([first.id, second.id].sort());
    expect(everyone.flatMap((card) => card.batchRest)).toEqual([]);
    const restFor = async (token: string) => {
      const [card, ...others] = await cardsOf({ customerId: floorA.id }, token);
      expect([card?.id, others.length]).toEqual([first.id, 0]);
      return (card?.batchRest ?? []).map((order) => [
        order.status,
        order.picks.map((part) => [part.warehouseId, part.status]),
      ]);
    };
    expect(await restFor(admin)).toEqual([
      [
        'PICKING',
        [
          [whA.id, 'OPEN'],
          [whB.id, 'OPEN'],
        ],
      ],
    ]);
    // A keeper is told of their own warehouse's part.
    expect(await restFor(keeperA)).toEqual([['PICKING', [[whA.id, 'OPEN']]]]);

    // Each warehouse: a product once, the total and every orderer's share; a keeper sees theirs.
    let sheet = await batch(admin, id);
    const colaRow = sheet.warehouses
      .find((entry) => entry.warehouseId === whA.id)
      ?.products.find((entry) => entry.productId === cola.id);
    expect(colaRow?.qtyBase).toBe('7');
    expect(colaRow?.shares.map((share) => [share.orderId, share.qtyBase])).toEqual([
      [first.id, '5'],
      [second.id, '2'],
    ]);
    expect((await batch(keeperA, id)).warehouses.map((entry) => entry.warehouseId)).toEqual([
      whA.id,
    ]);
    // The shelves its sheet and «Бараа засах» are ordered by: a product once, where it stands.
    const shelves = async (token: string, warehouseId: number) =>
      (
        await http()
          .get(`/api/v1/sales-batches/${id}/picks/${warehouseId}/info`)
          .set(bearer(token))
          .expect(200)
      ).body as unknown[];
    expect(await shelves(admin, whA.id)).toEqual([
      {
        productId: cola.id,
        proposedBinId: shelfA,
        bins: [{ id: shelfA, code: 'A-01-01', onHand: '50' }],
      },
    ]);
    expect(await shelves(keeperA, whB.id)).toEqual([]);
    const work = (await http().get('/api/v1/sales-batches/work').set(bearer(keeperA)).expect(200))
      .body as { batchId: number; warehouseId: number; orders: number; status: string }[];
    expect(work.find((row) => row.batchId === id)).toMatchObject({
      warehouseId: whA.id,
      orders: 2,
      status: 'OPEN',
    });

    // Keeper A takes and picks warehouse A for both orders (one share short).
    await http()
      .post(`/api/v1/sales-batches/${id}/picks/${whA.id}/take`)
      .set(bearer(keeperA))
      .expect(200);
    const sharesA = colaRow?.shares ?? [];
    await http()
      .post(`/api/v1/sales-batches/${id}/picks/${whA.id}/pick`)
      .set(bearer(keeperA))
      .set(idempotency())
      .send({
        lines: sharesA.map((share) => ({
          lineId: share.lineId,
          qty: share.orderId === second.id ? '1' : share.qtyBase,
          binId: shelfA,
        })),
      })
      .expect(200);
    // The sale waits for warehouse B, names the order, and moves neither.
    const refused = (await moveBatch(id, 'Борлуулалт').expect(409)).body as ProblemJson;
    expect(refused.code).toBe('PICK_INCOMPLETE');
    expect(refused.params?.orderNumber).toBe(first.number);
    expect((await detail(first.id)).stageName).toBe('Бэлдэх');

    // Keeper B picks warehouse B without taking it first; both orders are packed.
    sheet = await batch(keeperB, id);
    const sharesB = sheet.warehouses[0]?.products.flatMap((product) => product.shares) ?? [];
    expect(sharesB).toHaveLength(2);
    await http()
      .post(`/api/v1/sales-batches/${id}/picks/${whB.id}/pick`)
      .set(bearer(keeperB))
      .set(idempotency())
      .send({
        lines: sharesB.map((share) => ({
          lineId: share.lineId,
          qty: share.qtyBase,
          binId: shelfB,
        })),
      })
      .expect(200);
    expect((await detail(first.id)).status).toBe('PACKED');
    expect((await detail(second.id)).status).toBe('PACKED');

    // The sale: one issue per order, by its own picked counts.
    await moveBatch(id, 'Борлуулалт').expect(200);
    expect(['DELIVERED', 'INVOICED']).toContain((await detail(first.id)).status);
    expect(await ledgerDocs([first.id, second.id])).toEqual(
      [first.id, second.id].sort((a, b) => a - b),
    );
    const colaOfSecond = (await detail(second.id)).lines.find((line) => line.productId === cola.id);
    expect(colaOfSecond?.qtyDelivered).toBe('1');
  });

  it('refuses orders of two stages and dissolves a batch without touching its orders', async () => {
    const one = await draft(floorA.id, '1', '1');
    const two = await draft(floorB.id, '1', '1');
    const three = await draft(floorB.id, '1', '1');
    await http()
      .post(`/api/v1/sales-orders/${three.id}/move`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ stageId: stage('Нөөцлөх').id })
      .expect(200);
    const mixed = await http()
      .post('/api/v1/sales-batches')
      .set(bearer(admin))
      .set(idempotency())
      .send({ orderIds: [one.id, three.id] })
      .expect(422);
    expect((mixed.body as ProblemJson).code).toBe('VALIDATION_FAILED');
    const id = (
      (
        await http()
          .post('/api/v1/sales-batches')
          .set(bearer(admin))
          .set(idempotency())
          .send({ orderIds: [one.id, two.id] })
          .expect(201)
      ).body as BatchJson
    ).id;
    // An order of a batch joins no other.
    const again = await http()
      .post('/api/v1/sales-batches')
      .set(bearer(admin))
      .set(idempotency())
      .send({ orderIds: [one.id, two.id] })
      .expect(409);
    expect((again.body as ProblemJson).code).toBe('ORDER_IN_BATCH');
    await http().post(`/api/v1/sales-batches/${id}/dissolve`).set(bearer(admin)).expect(204);
    expect((await detail(one.id)).batchId).toBeNull();
    expect((await detail(one.id)).stageName).toBe('Ирсэн');
    const gone = await http()
      .post(`/api/v1/sales-batches/${id}/dissolve`)
      .set(bearer(admin))
      .expect(409);
    expect((gone.body as ProblemJson).code).toBe('BATCH_DISSOLVED');
    const kept = await sql.query('SELECT dissolved_at FROM sales_pick_batches WHERE id = $1', [id]);
    expect(kept.rows).toHaveLength(1);
  });
});
