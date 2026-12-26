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
interface PipelineJson {
  id: number;
  printedStageId: number | null;
  pickingStageId: number | null;
  preparedStageId: number | null;
  stages: { id: number; name: string; archivedAt: string | null }[];
}
type DetailJson = Omit<OrderJson, 'moves'> & {
  stageId: number;
  picks: { warehouseId: number; status: string }[];
  moves: { toStageName: string | null; auto: boolean }[];
};

const ROLES = { VIEW: [], EDIT: [], MOVE: [] };
const stageBody = (name: string, action: string, id?: number) => ({
  ...(id ? { id } : {}),
  name,
  action,
  printPickList: false,
  printDeliveryNote: false,
  roles: ROLES,
});
const STAGES: [string, string][] = [
  ['Ирсэн', 'NONE'],
  ['Нөөцлөх', 'CONFIRM'],
  ['Бэлдэх', 'NONE'],
  ['Падаан хэвлэх', 'NONE'],
  ['Бэлдэж буй', 'PICK'],
  ['Бэлдсэн', 'NONE'],
  ['Борлуулалт', 'SALE'],
];

/**
 * A card moves forward by itself while its order is prepared (ADR-0399): its pick list printed, a
 * warehouse begun, every warehouse done; never into a sale, never back, a batch only together; and
 * a move made from a board that no longer shows the card where it is takes no count back.
 * Synthetic data.
 */
describe('cards advancing by themselves', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let keeperA: string;
  let keeperB: string;
  let lead: string;
  let whA: WarehouseJson;
  let whB: WarehouseJson;
  let shelfA: number;
  let shelfB: number;
  let cola: ProductJson;
  let beer: ProductJson;
  let shop: CustomerJson;
  let pipeline: PipelineJson;
  let body: Record<string, unknown>;
  const http = () => request(app.getHttpServer());
  const pcs = (product: ProductJson) => unitOf(product, 'PCS').id;
  const stage = (name: string) => {
    const found = pipeline.stages.find((entry) => entry.name === name && !entry.archivedAt);
    if (!found) throw new Error(`no stage ${name}`);
    return found;
  };
  const ADVANCE = () => ({
    printedStageId: stage('Падаан хэвлэх').id,
    pickingStageId: stage('Бэлдэж буй').id,
    preparedStageId: stage('Бэлдсэн').id,
  });
  const save = (fields: Record<string, number | null>) =>
    http()
      .put(`/api/v1/sales-pipelines/${pipeline.id}`)
      .set(bearer(admin))
      .send({
        ...body,
        ...fields,
        stages: STAGES.map(([name, action]) => stageBody(name, action, stage(name).id)),
      });
  const move = (orderId: number, stageName: string, from?: string) =>
    http()
      .post(`/api/v1/sales-orders/${orderId}/move`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ stageId: stage(stageName).id, ...(from ? { fromStageId: stage(from).id } : {}) });
  const part = (token: string, orderId: number, warehouseId: number, verb: string, given = {}) =>
    http()
      .post(`/api/v1/sales-orders/${orderId}/picks/${warehouseId}/${verb}`)
      .set(bearer(token))
      .set(idempotency())
      .send(given);
  const printed = async (token: string, orderIds: number[]) =>
    (
      (
        await http()
          .post('/api/v1/sales-orders/pick-lists-printed')
          .set(bearer(token))
          .send({ orderIds })
          .expect(200)
      ).body as { movedIds: number[] }
    ).movedIds;
  const detail = async (id: number) =>
    (await http().get(`/api/v1/sales-orders/${id}`).set(bearer(admin)).expect(200))
      .body as DetailJson;
  const place = async (id: number) => {
    const { stageId } = await detail(id);
    return pipeline.stages.find((entry) => entry.id === stageId)?.name;
  };
  const draft = async (lines: [ProductJson, string][]) =>
    (
      await salesApi(app, admin).draft(
        orderBody(
          shop.id,
          lines.map(([product, qty]) => ({ productUnitId: pcs(product), qty })),
          { pipelineId: pipeline.id },
        ),
      )
    ).id;
  const confirmed = async (lines: [ProductJson, string][]) => {
    const id = await draft(lines);
    await move(id, 'Нөөцлөх').expect(200);
    return id;
  };
  /** The warehouse's lines confirmed at the ordered quantity. */
  const pick = async (token: string, id: number, product: ProductJson) => {
    const line = (await detail(id)).lines.find((entry) => entry.productId === product.id);
    const own = product.id === cola.id ? { wh: whA.id, bin: shelfA } : { wh: whB.id, bin: shelfB };
    await part(token, id, own.wh, 'pick', {
      lines: [{ lineId: line?.id, qty: line?.qtyBase, binId: own.bin }],
    }).expect(200);
  };

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    whA = await inventory.warehouse('CAA');
    whB = await inventory.warehouse('CAB');
    shelfA = (await inventory.bin(whA.id, 'A-01-01')).id;
    shelfB = (await inventory.bin(whB.id, 'B-01-01')).id;
    const a = await seedUser(app, { roles: ['WAREHOUSE'], warehouseIds: [whA.id] });
    const b = await seedUser(app, { roles: ['WAREHOUSE'], warehouseIds: [whB.id] });
    keeperA = (await login(app, a)).accessToken;
    keeperB = (await login(app, b)).accessToken;
    // The lead: a custom role with the lead's right beside a keeper's (both warehouses).
    const leadRole = (
      (
        await http()
          .post('/api/v1/roles')
          .set(bearer(admin))
          .send({
            name: 'Картын ахлах',
            permissions: ['sales.orders.read', 'sales.orders.pick', 'sales.orders.pickLead'],
          })
          .expect(201)
      ).body as { id: number; code: string | null }
    ).id;
    const leadUser = await seedUser(app, { roles: [], warehouseIds: [whA.id, whB.id] });
    await http()
      .patch(`/api/v1/users/${leadUser.id}`)
      .set(bearer(admin))
      .send({ roleIds: [leadRole] })
      .expect((res) => {
        if (res.status >= 300) throw new Error(`roles ${res.status} ${JSON.stringify(res.body)}`);
      });
    lead = (await login(app, leadUser)).accessToken;

    const catalog = catalogApi(app, admin);
    const category = await catalog.category('Картын бараа');
    const base = await catalog.uomId('PCS');
    cola = await catalog.product({
      sku: '7941',
      name: 'Картын кола',
      categoryId: category,
      baseUomId: base,
    });
    beer = await catalog.product({
      sku: '7942',
      name: 'Картын пиво',
      categoryId: category,
      baseUomId: base,
    });
    await inventory.setHome(cola.id, whA.id);
    await inventory.setHome(beer.id, whB.id);
    const pricing = pricingApi(app, admin);
    const profile = await pricing.profile('Карт: Ундаа');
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
    shop = await partnersApi(app, admin).customer({ name: 'Картын дэлгүүр' });
    const board = (
      (
        await http()
          .post('/api/v1/sales-boards')
          .set(bearer(admin))
          .send({ name: 'Карт' })
          .expect(201)
      ).body as { id: number }
    ).id;
    body = {
      boardId: board,
      name: 'Картын борлуулалт',
      visibility: 'PUBLIC',
      ownOrdersOnly: false,
      kind: 'SALES',
      roles: { VIEW: [], MANAGE: [], ALL_ORDERS: [] },
    };
    pipeline = (
      await http()
        .post('/api/v1/sales-pipelines')
        .set(bearer(admin))
        .send({ ...body, stages: STAGES.map(([name, action]) => stageBody(name, action)) })
        .expect(201)
    ).body as PipelineJson;
    expect(pipeline).toMatchObject({
      printedStageId: null,
      pickingStageId: null,
      preparedStageId: null,
    });
    // Nothing is named yet: the cards stay a person's to move.
    const order = await confirmed([[cola, '1']]);
    await printed(admin, [order]);
    await part(lead, order, whA.id, 'take').expect(200);
    expect(await place(order)).toBe('Нөөцлөх');
    await save(ADVANCE()).expect(200);
  });
  afterAll(async () => {
    await expectReconciled(app);
    await sql.end();
    await app.close();
  });

  it('follows the print, the first start and the last count, and leaves the sale to a person', async () => {
    const id = await confirmed([
      [cola, '2'],
      [beer, '1'],
    ]);
    expect(await printed(lead, [id])).toEqual([id]);
    expect(await place(id)).toBe('Падаан хэвлэх');
    // Printed again: nothing moves.
    expect(await printed(lead, [id])).toEqual([]);
    await part(keeperA, id, whA.id, 'take').expect(200);
    expect(await place(id)).toBe('Бэлдэж буй');
    await pick(keeperA, id, cola);
    expect(await place(id)).toBe('Бэлдэж буй');
    await part(keeperB, id, whB.id, 'take').expect(200);
    await pick(keeperB, id, beer);
    const order = await detail(id);
    expect(order.status).toBe('PACKED');
    expect(await place(id)).toBe('Бэлдсэн');
    expect(order.moves.slice(-4).map((entry) => [entry.toStageName, entry.auto])).toEqual([
      ['Нөөцлөх', false],
      ['Падаан хэвлэх', true],
      ['Бэлдэж буй', true],
      ['Бэлдсэн', true],
    ]);
    const sold = (await move(id, 'Борлуулалт', 'Бэлдсэн').expect(200)).body as { order: OrderJson };
    expect(['DELIVERED', 'INVOICED']).toContain(sold.order.status);
    // A sold order's pick list printed again moves nothing.
    expect(await printed(admin, [id])).toEqual([]);
    expect(await place(id)).toBe('Борлуулалт');
  });

  it('moves no draft, and nothing for someone outside the warehouse work', async () => {
    const id = await draft([[cola, '1']]);
    expect(await printed(admin, [id])).toEqual([]);
    expect(await place(id)).toBe('Ирсэн');
    await move(id, 'Нөөцлөх').expect(200);
    const seller = (await login(app, await seedUser(app, { roles: ['OFFICE'] }))).accessToken;
    expect(await printed(seller, [id])).toEqual([]);
    expect(await place(id)).toBe('Нөөцлөх');
  });

  it('takes a part confirmed at once straight to the prepared stage', async () => {
    const id = await confirmed([[cola, '1']]);
    await pick(lead, id, cola);
    expect(await place(id)).toBe('Бэлдсэн');
  });

  it('refuses to pull back a card that moved on meanwhile, and keeps the counts', async () => {
    const id = await confirmed([[cola, '1']]);
    await printed(admin, [id]);
    await pick(lead, id, cola);
    // The board still shows it in «Падаан хэвлэх»: the step «forward» would open the count again.
    const stale = (await move(id, 'Бэлдэж буй', 'Падаан хэвлэх').expect(409)).body as ProblemJson;
    expect(stale).toMatchObject({ code: 'STAGE_CHANGED', params: { stage: 'Бэлдсэн' } });
    // An app that does not say where it saw the card, right after.
    expect(((await move(id, 'Бэлдэж буй').expect(409)).body as ProblemJson).code).toBe(
      'STAGE_CHANGED',
    );
    expect((await detail(id)).picks[0]?.status).toBe('DONE');
    // Someone who sees it where it is takes it back, as before.
    await move(id, 'Бэлдэж буй', 'Бэлдсэн').expect(200);
    const back = await detail(id);
    expect(back.status).toBe('PICKING');
    expect(back.picks[0]?.status).toBe('OPEN');
    await pick(lead, id, cola);
    expect(await place(id)).toBe('Бэлдсэн');
  });

  it('moves on when an edit takes the last unfinished warehouse off', async () => {
    const id = await confirmed([
      [cola, '1'],
      [beer, '1'],
    ]);
    await pick(lead, id, cola);
    expect(await place(id)).toBe('Бэлдэж буй');
    const order = (await detail(id)) as DetailJson & { updatedAt: string };
    await http()
      .patch(`/api/v1/sales-orders/${id}/lines`)
      .set(bearer(admin))
      .send({
        expectedUpdatedAt: order.updatedAt,
        lines: [],
        exclude: [order.lines.find((line) => line.productId === beer.id)?.id],
        restore: [],
        add: [],
      })
      .expect(200);
    expect((await detail(id)).status).toBe('PACKED');
    expect(await place(id)).toBe('Бэлдсэн');
  });

  it('moves a batch together or not at all', async () => {
    const first = await confirmed([[cola, '1']]);
    const second = await confirmed([[cola, '2']]);
    const both = async () => [await place(first), await place(second)];
    const batch = (
      (
        await http()
          .post('/api/v1/sales-batches')
          .set(bearer(admin))
          .set(idempotency())
          .send({ orderIds: [first, second] })
          .expect(201)
      ).body as { id: number }
    ).id;
    expect(await printed(admin, [first])).toEqual([]);
    expect(await printed(admin, [first, second])).toEqual([first, second]);
    expect(await both()).toEqual(['Падаан хэвлэх', 'Падаан хэвлэх']);
    const picks = `/api/v1/sales-batches/${batch}/picks/${whA.id}`;
    await http().post(`${picks}/take`).set(bearer(keeperA)).expect(200);
    expect(await both()).toEqual(['Бэлдэж буй', 'Бэлдэж буй']);
    const lines = [...(await detail(first)).lines, ...(await detail(second)).lines];
    await http()
      .post(`${picks}/pick`)
      .set(bearer(keeperA))
      .set(idempotency())
      .send({ lines: lines.map((line) => ({ lineId: line.id, qty: line.qtyBase, binId: shelfA })) })
      .expect(200);
    expect(await both()).toEqual(['Бэлдсэн', 'Бэлдсэн']);
  });

  it('brings a card taken out of a batch to where its own picking stands', async () => {
    const batchOf = async (orderIds: number[]) =>
      (
        (
          await http()
            .post('/api/v1/sales-batches')
            .set(bearer(admin))
            .set(idempotency())
            .send({ orderIds })
            .expect(201)
        ).body as { id: number }
      ).id;
    const takeOut = (batch: number, orderId: number) =>
      http()
        .post(`/api/v1/sales-batches/${batch}/remove`)
        .set(bearer(admin))
        .send({ orderId })
        .expect(200);

    const alone = async (orderId: number) => {
      await part(keeperA, orderId, whA.id, 'take').expect(200);
      await pick(keeperA, orderId, cola);
    };

    // The packed one leaves: it goes on alone, the rest still waits.
    const [done, waiting, other] = [
      await confirmed([[cola, '1']]),
      await confirmed([[cola, '1']]),
      await confirmed([[cola, '1']]),
    ];
    const first = await batchOf([done, waiting, other]);
    const start = await place(waiting);
    await alone(done);
    expect(await place(done)).toBe(start);
    await takeOut(first, done);
    expect(await place(done)).toBe('Бэлдсэн');
    expect([await place(waiting), await place(other)]).toEqual([start, start]);

    // The one the batch waited for leaves: the rest goes on, it stays.
    const third = await confirmed([[cola, '1']]);
    await http()
      .post(`/api/v1/sales-batches/${first}/add`)
      .set(bearer(admin))
      .send({ orderIds: [third] })
      .expect(200);
    await alone(waiting);
    await alone(other);
    expect([await place(waiting), await place(other)]).toEqual([start, start]);
    await takeOut(first, third);
    expect([await place(waiting), await place(other), await place(third)]).toEqual([
      'Бэлдсэн',
      'Бэлдсэн',
      start,
    ]);

    // Dissolved: each by its own.
    const [packed, open] = [await confirmed([[cola, '1']]), await confirmed([[cola, '1']])];
    const second = await batchOf([packed, open]);
    await alone(packed);
    await http()
      .post(`/api/v1/sales-batches/${second}/dissolve`)
      .set(bearer(admin))
      .expect((res) => expect(res.status).toBeLessThan(300));
    expect([await place(packed), await place(open)]).toEqual(['Бэлдсэн', start]);
  });

  it('starts the picking when the print stage is a picking stage, and keeps to its settings', async () => {
    // A stage that sells is never one a card moves into by itself.
    expect(
      ((await save({ preparedStageId: stage('Борлуулалт').id }).expect(422)).body as ProblemJson)
        .code,
    ).toBe('VALIDATION_FAILED');
    await save({ printedStageId: stage('Бэлдэж буй').id }).expect(200);
    const saved = (
      await http().get(`/api/v1/sales-pipelines/${pipeline.id}`).set(bearer(admin)).expect(200)
    ).body as PipelineJson;
    expect(saved).toMatchObject({ ...ADVANCE(), printedStageId: stage('Бэлдэж буй').id });
    const id = await confirmed([[cola, '1']]);
    expect(await printed(admin, [id])).toEqual([id]);
    expect((await detail(id)).status).toBe('PICKING');
  });

  it('puts an urgent order first, then the soonest promised, for the board and the keepers (ADR-0409)', async () => {
    interface PriorityJson {
      id: number;
      urgent: boolean;
      promisedAt: string | null;
      late: boolean;
    }
    const priority = (token: string, id: number, urgent: boolean, promisedAt: string | null) =>
      http()
        .patch(`/api/v1/sales-orders/${id}/priority`)
        .set(bearer(token))
        .send({ urgent, promisedAt });
    const hours = (count: number) => new Date(Date.now() + count * 3_600_000).toISOString();
    const [plain, promised, sooner, urgent] = [
      await confirmed([[cola, '1']]),
      await confirmed([[cola, '1']]),
      await confirmed([[cola, '1']]),
      await confirmed([[cola, '1']]),
    ];
    const ids = [plain, promised, sooner, urgent];
    const mine = <T extends { id: number }>(rows: T[]) =>
      rows.filter((row) => ids.includes(row.id));
    const column = async () => {
      const columns = (
        await http()
          .get(`/api/v1/sales-pipelines/${pipeline.id}/cards`)
          .set(bearer(admin))
          .expect(200)
      ).body as { stageId: number; cards: PriorityJson[] }[];
      return mine(columns.find((entry) => entry.stageId === stage('Нөөцлөх').id)?.cards ?? []);
    };
    const keeperList = async () => {
      const rows = (await http().get('/api/v1/sales-picks').set(bearer(keeperA)).expect(200))
        .body as { orderId: number }[];
      return rows.map((row) => row.orderId).filter((id) => ids.includes(id));
    };

    // The lead and the office may, a keeper may not; nor an hour already past or a year ahead.
    await priority(keeperA, urgent, true, null).expect(403);
    await priority(lead, promised, false, hours(-1)).expect(422);
    await priority(lead, promised, false, hours(24 * 90)).expect(422);
    const { updatedAt } = (await detail(urgent)) as DetailJson & { updatedAt: string };
    await priority(lead, urgent, true, null).expect(200);
    await priority(lead, promised, false, hours(5)).expect(200);
    const answer = (await priority(admin, sooner, false, hours(2)).expect(200))
      .body as PriorityJson & { changes: { fields: { field: string; before: string | null }[] }[] };
    expect(answer.promisedAt).not.toBeNull();
    expect(answer.changes.at(-1)?.fields).toMatchObject([{ field: 'promisedAt', before: null }]);
    // Nobody's open edit is refused for it.
    expect(await detail(urgent)).toMatchObject({ urgent: true, updatedAt });

    expect(await keeperList()).toEqual([urgent, sooner, promised, plain]);
    const cards = await column();
    expect(cards[0]).toMatchObject({ id: urgent, urgent: true, late: false });

    // The promised hour passed: late.
    await sql.query(
      "UPDATE sales_orders SET promised_at = now() - interval '1 minute' WHERE id = $1",
      [promised],
    );
    expect((await column()).find((card) => card.id === promised)).toMatchObject({ late: true });
    // The mark comes off without touching the passed promise.
    const { promisedAt } = (await detail(promised)) as DetailJson & PriorityJson;
    await priority(lead, promised, true, promisedAt).expect(200);
    await priority(lead, promised, false, null).expect(200);
    await priority(lead, urgent, false, null).expect(200);
    expect((await keeperList())[0]).toBe(sooner);

    // A cancelled order has no place in the work any more.
    await salesApi(app, admin).cancel(plain, 'Тест').expect(200);
    await priority(lead, plain, true, null).expect(409);
  });
});
