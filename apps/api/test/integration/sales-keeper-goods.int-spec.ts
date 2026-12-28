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

type DetailJson = OrderJson & {
  updatedAt: string;
  picks: { warehouseId: number; status: string }[];
  changes: { lines: { warehouseId: number }[] }[];
};
interface PipelineJson {
  id: number;
  stages: { id: number; name: string }[];
}
interface BatchJson {
  id: number;
  orders: { id: number }[];
  warehouses: { warehouseId: number; products: { shares: { lineId: number }[] }[] }[];
}

/** What the keepers' position holds in the company: the office's rights beside the picking. */
const KEEPER = [
  'sales.orders.read',
  'sales.orders.manage',
  'sales.boards.manage',
  'sales.orders.moveAny',
  'sales.orders.pick',
  'sales.orders.pickLead',
];

/**
 * ADR-0415: a keeper sees and prepares their own warehouse's goods alone, whatever else their
 * position may do; the warehouse lead (`sales.orders.pickAll`) every warehouse's, whatever warehouses
 * their write scope names. Synthetic data.
 */
describe('whose goods a keeper and the warehouse lead see', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let keeper: string;
  let lead: string;
  let leadId: number;
  let whA: WarehouseJson;
  let whB: WarehouseJson;
  let bins: Map<number, number>;
  let cola: ProductJson;
  let beer: ProductJson;
  let shop: CustomerJson;
  let sales: PipelineJson;
  let transfers: PipelineJson;
  const http = () => request(app.getHttpServer());
  const pcs = (product: ProductJson) => unitOf(product, 'PCS').id;
  const get = async <T>(token: string, path: string) =>
    (await http().get(`/api/v1/${path}`).set(bearer(token)).expect(200)).body as T;
  const post = (token: string, path: string, body: object = {}) =>
    http().post(`/api/v1/${path}`).set(bearer(token)).set(idempotency()).send(body);
  const detail = (token: string, id: number) => get<DetailJson>(token, `sales-orders/${id}`);
  const stageOf = (pipeline: PipelineJson, name: string) =>
    pipeline.stages.find((stage) => stage.name === name)?.id ?? 0;
  const goods = (order: Pick<DetailJson, 'lines'>) =>
    order.lines.map((line) => line.warehouseId).sort((a, b) => a - b);
  /** An order of the office with these products, reserved. */
  const ordered = async (products: ProductJson[], pipeline = sales) => {
    const draft = await salesApi(app, admin).draft(
      orderBody(
        shop.id,
        products.map((product) => ({ productUnitId: pcs(product), qty: '2' })),
        { pipelineId: pipeline.id },
      ),
    );
    await post(admin, `sales-orders/${draft.id}/move`, {
      stageId: stageOf(pipeline, 'Нөөцлөх'),
    }).expect(200);
    return draft.id;
  };
  const onBoard = async (token: string) =>
    (
      await get<{ cards: { id: number; lineCount: number; picks: { warehouseId: number }[] }[] }[]>(
        token,
        `sales-pipelines/${sales.id}/cards`,
      )
    ).flatMap((stage) => stage.cards);
  const countsOf = (order: DetailJson, warehouse: WarehouseJson, qty: string) => ({
    lines: order.lines
      .filter((line) => line.warehouseId === warehouse.id)
      .map((line) => ({ lineId: line.id, qty, binId: bins.get(warehouse.id) })),
  });
  const papersOf = async (column: 'order_id' | 'batch_id', id: number) =>
    (
      await sql.query<{ warehouse_id: string; kind: string; target: string }>(
        `SELECT warehouse_id::text, kind, target FROM transfer_papers WHERE ${column} = $1
          ORDER BY id`,
        [id],
      )
    ).rows.map((row) => [Number.parseInt(row.warehouse_id, 10), row.kind, row.target]);

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    whA = await inventory.warehouse('KGA');
    whB = await inventory.warehouse('KGB');
    const hall = await inventory.warehouse('KGH', 'STORE');
    bins = new Map([
      [whA.id, (await inventory.bin(whA.id, 'A-01-01')).id],
      [whB.id, (await inventory.bin(whB.id, 'B-01-01')).id],
    ]);
    // Both of them write only warehouse A.
    const person = async (name: string, permissions: string[]) => {
      const role = (await post(admin, 'roles', { name, permissions }).expect(201)).body as {
        id: number;
      };
      const user = await seedUser(app, { roles: [], warehouseIds: [whA.id] });
      await http()
        .patch(`/api/v1/users/${user.id}`)
        .set(bearer(admin))
        .send({ roleIds: [role.id] })
        .expect(200);
      return { id: user.id, token: (await login(app, user)).accessToken };
    };
    keeper = (await person('Агуулах нярав KG', KEEPER)).token;
    const leader = await person('Агуулахын ахлах KG', [...KEEPER, 'sales.orders.pickAll']);
    lead = leader.token;
    leadId = leader.id;

    const catalog = catalogApi(app, admin);
    const categoryId = await catalog.category('Няравын бараа');
    const baseUomId = await catalog.uomId('PCS');
    cola = await catalog.product({ sku: '7971', name: 'Няравын кола', categoryId, baseUomId });
    beer = await catalog.product({ sku: '7972', name: 'Няравын пиво', categoryId, baseUomId });
    await inventory.setHome(cola.id, whA.id);
    await inventory.setHome(beer.id, whB.id);
    const pricing = pricingApi(app, admin);
    const profile = await pricing.profile('Нярав: Ундаа');
    await pricing.terms(cola.id, '1000', profile, null);
    await pricing.terms(beer.id, '2000', profile, null);
    await post(admin, 'pricing/sale-ready', { productIds: [cola.id, beer.id] }).expect(200);
    for (const [product, warehouse] of [
      [cola, whA],
      [beer, whB],
    ] as const) {
      const made = await post(admin, 'adjustments', {
        warehouseId: warehouse.id,
        reason: 'SURPLUS',
        lines: [
          {
            productUnitId: pcs(product),
            enteredQty: '100',
            binId: bins.get(warehouse.id),
            unitCost: '500',
          },
        ],
      }).expect(201);
      const id = (made.body as { id: number }).id;
      await post(admin, `adjustments/${id}/submit`).expect(200);
      await post(admin, `adjustments/${id}/post`).expect(200);
    }
    shop = await partnersApi(app, admin).customer({ name: 'Няравын дэлгүүр' });
    const board = (await post(admin, 'sales-boards', { name: 'KG' }).expect(201)).body as {
      id: number;
    };
    const pipeline = async (name: string, kind: 'SALES' | 'TRANSFER', last: string) =>
      (
        await post(admin, 'sales-pipelines', {
          boardId: board.id,
          name,
          visibility: 'PUBLIC',
          ownOrdersOnly: false,
          kind,
          transferWarehouseId: kind === 'TRANSFER' ? hall.id : null,
          roles: { VIEW: [], MANAGE: [], ALL_ORDERS: [] },
          stages: (
            [
              ['Ирсэн', 'NONE', false],
              ['Нөөцлөх', 'CONFIRM', false],
              ['Падаан', 'NONE', true],
              ['Бэлдэх', 'PICK', false],
              ['Дуусах', last, false],
            ] as const
          ).map(([stage, action, printPickList]) => ({
            name: stage,
            action,
            printPickList,
            printDeliveryNote: false,
            roles: { VIEW: [], EDIT: [], MOVE: [] },
          })),
        }).expect(201)
      ).body as PipelineJson;
    sales = await pipeline('Няравын борлуулалт', 'SALES', 'SALE');
    transfers = await pipeline('Няравын хөдөлгөөн', 'TRANSFER', 'TRANSFER');
  }, 120_000);

  afterAll(async () => {
    if (app) await expectReconciled(app);
    await sql?.end();
    await app?.close();
  });

  it('shows a keeper their own goods alone, and no order without any of them', async () => {
    const both = await ordered([cola, beer]);
    const foreign = await ordered([beer]);
    const seen = await detail(keeper, both);
    expect(goods(seen)).toEqual([whA.id]);
    expect(seen.picks.map((part) => part.warehouseId)).toEqual([whA.id]);
    const cards = await onBoard(keeper);
    expect(cards.find((card) => card.id === both)).toMatchObject({
      lineCount: 1,
      picks: [{ warehouseId: whA.id }],
    });
    expect(cards.map((card) => card.id)).not.toContain(foreign);
    const list = await get<{ data: { id: number; lineCount: number }[] }>(
      keeper,
      `sales-orders?pipeline=${sales.id}`,
    );
    expect(list.data.find((row) => row.id === both)?.lineCount).toBe(1);
    expect(list.data.map((row) => row.id)).not.toContain(foreign);
    // The pick list is theirs; the customer's sales document is whole, whoever prints it.
    const printed = await get<DetailJson[]>(
      keeper,
      `sales-orders/batch?ids=${both},${foreign}&kind=PICK_LIST`,
    );
    expect(printed.map(goods)).toEqual([[whA.id]]);
    const document = await get<DetailJson[]>(
      keeper,
      `sales-orders/batch?ids=${both}&kind=DELIVERY_NOTE`,
    );
    expect(document.map(goods)).toEqual([[whA.id, whB.id]]);
    expect(goods(await get<DetailJson>(keeper, `sales-orders/${both}?kind=DELIVERY_NOTE`))).toEqual(
      [whA.id, whB.id],
    );
    // The lead, who writes warehouse A alone too, sees all of it.
    expect(goods(await detail(lead, both))).toEqual([whA.id, whB.id]);
    const theirs = await onBoard(lead);
    expect(theirs.map((card) => card.id)).toEqual(expect.arrayContaining([both, foreign]));
  });

  it('refuses a keeper another warehouse’s part and lines', async () => {
    const id = await ordered([cola, beer]);
    for (const [verb, body] of [
      ['take', {}],
      ['assign', { userId: leadId }],
      ['reopen', {}],
      ['pick', countsOf(await detail(admin, id), whB, '2')],
    ] as const) {
      await post(keeper, `sales-orders/${id}/picks/${whB.id}/${verb}`, body).expect(403);
    }
    const order = await detail(admin, id);
    const line = order.lines.find((entry) => entry.warehouseId === whB.id);
    await http()
      .patch(`/api/v1/sales-orders/${id}/lines`)
      .set(bearer(keeper))
      .set(idempotency())
      .send({
        expectedUpdatedAt: order.updatedAt,
        lines: [{ lineId: line?.id, qty: '1' }],
        exclude: [],
        restore: [],
        add: [],
      })
      .expect(403);
  });

  it('keeps the goods a keeper does not see when they save the whole order', async () => {
    const id = await ordered([cola, beer]);
    const saved = await salesApi(app, keeper)
      .update(
        id,
        orderBody(shop.id, [{ productUnitId: pcs(cola), qty: '4' }], { pipelineId: sales.id }),
      )
      .expect(200);
    expect(goods(saved.body as DetailJson)).toEqual([whA.id]);
    const order = await detail(admin, id);
    expect(order.lines.map((line) => [line.warehouseId, line.qty]).sort()).toEqual(
      [
        [whA.id, '4'],
        [whB.id, '2'],
      ].sort(),
    );
    // The history tells of the one line that changed.
    expect(order.changes.at(-1)?.lines.map((line) => line.warehouseId)).toEqual([whA.id]);
  });

  it('leaves another warehouse’s work out of the history a keeper reads', async () => {
    const id = await ordered([cola, beer]);
    await post(lead, `sales-orders/${id}/picks/${whB.id}/take`).expect(200);
    await post(
      lead,
      `sales-orders/${id}/picks/${whB.id}/pick`,
      countsOf(await detail(lead, id), whB, '2'),
    ).expect(200);
    const told = (order: DetailJson) =>
      order.changes.flatMap((change) => change.lines.map((line) => line.warehouseId));
    expect(told(await detail(lead, id))).toEqual([whB.id]);
    expect((await detail(keeper, id)).changes).toEqual([]);
  });

  it('shows whoever entered an order all of it', async () => {
    const draft = await salesApi(app, keeper).draft(
      orderBody(
        shop.id,
        [cola, beer].map((product) => ({ productUnitId: pcs(product), qty: '1' })),
        { pipelineId: sales.id },
      ),
    );
    expect(goods(await detail(keeper, draft.id))).toEqual([whA.id, whB.id]);
  });

  it('lets the lead prepare and confirm every warehouse', async () => {
    const id = await ordered([cola, beer]);
    for (const warehouse of [whB, whA]) {
      await post(lead, `sales-orders/${id}/picks/${warehouse.id}/take`).expect(200);
      await post(
        lead,
        `sales-orders/${id}/picks/${warehouse.id}/pick`,
        countsOf(await detail(lead, id), warehouse, '2'),
      ).expect(200);
    }
    expect((await detail(admin, id)).status).toBe('PACKED');
    await post(lead, `sales-orders/${id}/picks/${whB.id}/reopen`).expect(200);
    const pickers = await get<{ id: number }[]>(lead, `sales-picks/pickers?warehouseId=${whB.id}`);
    expect(pickers.map((user) => user.id)).toContain(leadId);
    // The phone's work list: the lead's holds warehouse B's part again, the keeper's never.
    const work = async (token: string) =>
      (await get<{ orderId: number; warehouseId: number }[]>(token, 'sales-picks'))
        .filter((row) => row.orderId === id)
        .map((row) => row.warehouseId);
    expect(await work(lead)).toContain(whB.id);
    expect(await work(keeper)).toEqual([whA.id]);
  });

  it('cuts a batch the same way, and asks for the other warehouses’ pick lists', async () => {
    const ids = [await ordered([cola, beer]), await ordered([cola, beer])];
    const batch = (await post(keeper, 'sales-batches', { orderIds: ids }).expect(201))
      .body as BatchJson;
    expect(batch.warehouses.map((entry) => entry.warehouseId)).toEqual([whA.id]);
    await post(keeper, `sales-batches/${batch.id}/move`, {
      stageId: stageOf(sales, 'Падаан'),
    }).expect(200);
    // The keeper's own sheet prints where they stand; warehouse B's goes to its printer or the lead.
    expect(await papersOf('batch_id', batch.id)).toEqual([[whB.id, 'PICK_LIST', 'WAREHOUSE']]);
    const whole = await get<BatchJson>(lead, `sales-batches/${batch.id}`);
    const part = whole.warehouses.find((entry) => entry.warehouseId === whB.id);
    const lines = (part?.products ?? []).flatMap((product) =>
      product.shares.map(({ lineId }) => ({ lineId, qty: '2', binId: bins.get(whB.id) })),
    );
    expect(lines).toHaveLength(2);
    await post(keeper, `sales-batches/${batch.id}/picks/${whB.id}/pick`, { lines }).expect(403);
    await post(lead, `sales-batches/${batch.id}/picks/${whB.id}/pick`, { lines }).expect(200);
  });

  it('asks once for the lists a keeper’s printout leaves out, and never for the lead', async () => {
    const mine = await ordered([cola, beer]);
    const stageId = stageOf(sales, 'Падаан');
    await post(keeper, `sales-orders/${mine}/move`, { stageId }).expect(200);
    await http()
      .post('/api/v1/sales-orders/pick-lists-printed')
      .set(bearer(keeper))
      .send({ orderIds: [mine] })
      .expect(200);
    expect(await papersOf('order_id', mine)).toEqual([[whB.id, 'PICK_LIST', 'WAREHOUSE']]);
    const theirs = await ordered([cola, beer]);
    await post(lead, `sales-orders/${theirs}/move`, { stageId }).expect(200);
    expect(await papersOf('order_id', theirs)).toEqual([]);
  });

  it('gives a keeper their own column of the hall movements', async () => {
    const both = await ordered([cola, beer], transfers);
    const foreign = await ordered([beer], transfers);
    await post(admin, 'sales-boards/transfers/dispatch', {
      orderIds: [both, foreign],
      target: 'LEAD',
    }).expect(200);
    interface TableJson {
      warehouses: { id: number }[];
      open: { orders: { id: number }[]; cells: { warehouseId: number }[] }[];
    }
    const own = await get<TableJson>(keeper, 'sales-boards/transfers');
    expect(own.warehouses.map((entry) => entry.id)).toEqual([whA.id]);
    expect(own.open.map((row) => [row.orders.map((order) => order.id), row.cells.length])).toEqual([
      [[both], 1],
    ]);
    const all = await get<TableJson>(lead, 'sales-boards/transfers');
    expect(all.warehouses.map((entry) => entry.id).sort((a, b) => a - b)).toEqual([whA.id, whB.id]);
    // The lead sends warehouse B's goods into the hall, whose keeper they are not.
    const order = await detail(lead, foreign);
    const batchId = (order as DetailJson & { batchId: number | null }).batchId;
    const whole = await get<BatchJson>(lead, `sales-batches/${batchId}`);
    const lines = whole.warehouses
      .filter((entry) => entry.warehouseId === whB.id)
      .flatMap((entry) => entry.products.flatMap((product) => product.shares))
      .map(({ lineId }) => ({ lineId, qty: '2', binId: bins.get(whB.id) }));
    await post(lead, `sales-batches/${batchId}/picks/${whB.id}/pick`, { lines }).expect(200);
  });
});
