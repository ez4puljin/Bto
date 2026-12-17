import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import request from 'supertest';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import { expectReconciled, inventoryApi, type WarehouseJson } from '../harness/inventory';
import { partnersApi } from '../harness/partners';
import { pricingApi } from '../harness/pricing';
import { orderBody, salesApi } from '../harness/sales';

interface StageJson {
  id: number;
  name: string;
  archivedAt: string | null;
}
interface PipelineJson {
  id: number;
  stages: StageJson[];
}
interface CheckJson {
  orderId: number;
  warehouseId: number;
  state: string;
  mayCount: boolean;
  mayConfirm: boolean;
  returnReason: string | null;
  lines: { productId: number; sentQty: string; arrivedQty: string | null }[];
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
 * «Хөдөлгөөн тулгах» (ADR-0375): the hall's seller checks what a transfer order's warehouse sent;
 * an equal count closes it, a difference waits for the warehouse's keeper, whose confirm moves the
 * shortfall back into the warehouse (an ADR-0314 correction) or who sends the count back.
 * Synthetic data only.
 */
describe('sales transfer checks', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let seller: string;
  let keeper: string;
  let otherSeller: string;
  let wh: WarehouseJson;
  let wh2: WarehouseJson;
  let shelf2: number;
  let store: WarehouseJson;
  let shelf: number;
  let bag: ProductJson;
  let juice: ProductJson;
  let gift: ProductJson;
  let transferPipeline: PipelineJson;
  let hallId: number;
  const http = () => request(app.getHttpServer());
  const pcs = (product: ProductJson) => unitOf(product, 'PCS').id;
  const stage = (pipeline: PipelineJson, name: string) => {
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
  /** An order of 10 bags and 4 juices picked in full and moved into the store. */
  const transferred = async (bags = '10', juices = '4', juicesPicked?: string) => {
    const orders = salesApi(app, admin);
    const draft = await orders.draft(
      orderBody(
        hallId,
        [
          { productUnitId: pcs(bag), qty: bags },
          { productUnitId: pcs(juice), qty: juices },
        ],
        { pipelineId: transferPipeline.id },
      ),
    );
    await move(draft.id, stage(transferPipeline, 'Захиалга').id).expect(200);
    await move(draft.id, stage(transferPipeline, 'Бэлдэх').id).expect(200);
    const lines = (await orders.get(draft.id)).lines;
    await http()
      .post(`/api/v1/sales-orders/${draft.id}/pick`)
      .set(bearer(admin))
      .set(idempotency())
      .send({
        lines: lines.map((line) => ({
          lineId: line.id,
          qty:
            line.productId === juice.id && juicesPicked !== undefined ? juicesPicked : line.qtyBase,
          binId: shelf,
        })),
      })
      .expect(200);
    await move(draft.id, stage(transferPipeline, 'Зааланд орсон').id).expect(200);
    return orders.get(draft.id);
  };

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    wh = await inventory.warehouse('TKW1');
    wh2 = await inventory.warehouse('TKW2');
    store = await inventory.warehouse('TKS1', 'STORE');
    const otherStore = await inventory.warehouse('TKS2', 'STORE');
    seller = (
      await login(app, await seedUser(app, { roles: ['SELLER'], warehouseIds: [store.id] }))
    ).accessToken;
    keeper = (
      await login(app, await seedUser(app, { roles: ['WAREHOUSE'], warehouseIds: [wh.id] }))
    ).accessToken;
    otherSeller = (
      await login(app, await seedUser(app, { roles: ['SELLER'], warehouseIds: [otherStore.id] }))
    ).accessToken;
    shelf = (await inventory.bin(wh.id, 'A-01-01')).id;
    shelf2 = (await inventory.bin(wh2.id, 'A-01-01')).id;
    const catalog = catalogApi(app, admin);
    const category = await catalog.category('Тулгалтын бараа');
    const base = await catalog.uomId('PCS');
    bag = await catalog.product({
      sku: '8911',
      name: 'Уут',
      categoryId: category,
      baseUomId: base,
    });
    juice = await catalog.product({
      sku: '8912',
      name: 'Жүүс',
      categoryId: category,
      baseUomId: base,
    });
    gift = await catalog.product({
      sku: '8913',
      name: 'Бэлэг',
      categoryId: category,
      baseUomId: base,
    });
    for (const product of [bag, juice]) await inventory.setHome(product.id, wh.id);
    await inventory.setHome(gift.id, wh2.id);
    const pricing = pricingApi(app, admin);
    const profile = await pricing.profile('Тулгалт');
    await pricing.terms(bag.id, '300', profile, null);
    await pricing.terms(juice.id, '1000', profile, null);
    await pricing.terms(gift.id, '500', profile, null);
    await http()
      .post('/api/v1/pricing/sale-ready')
      .set(bearer(admin))
      .set(idempotency())
      .send({ productIds: [bag.id, juice.id, gift.id] })
      .expect(200);
    for (const [product, cost, warehouseId, binId] of [
      [bag, '200', wh.id, shelf],
      [juice, '700', wh.id, shelf],
      [gift, '400', wh2.id, shelf2],
    ] as const) {
      const created = await http()
        .post('/api/v1/adjustments')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          warehouseId,
          reason: 'SURPLUS',
          lines: [{ productUnitId: pcs(product), enteredQty: '40', binId, unitCost: cost }],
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
          .send({ name: 'Тулгалт' })
          .expect(201)
      ).body as { id: number }
    ).id;
    const pipelineBody = (name: string, kind: string, last: string) => ({
      boardId,
      name,
      visibility: 'PUBLIC',
      ownOrdersOnly: false,
      kind,
      transferWarehouseId: kind === 'TRANSFER' ? store.id : null,
      roles: NO_ROLES,
      stages: [
        stageBody('Шинэ', 'NONE'),
        stageBody('Захиалга', 'CONFIRM'),
        stageBody('Бэлдэх', 'PICK'),
        stageBody(last, kind === 'TRANSFER' ? 'TRANSFER' : 'SALE'),
      ],
    });
    transferPipeline = (
      await http()
        .post('/api/v1/sales-pipelines')
        .set(bearer(admin))
        .send(pipelineBody('Агуулах ---> Заал', 'TRANSFER', 'Зааланд орсон'))
        .expect(201)
    ).body as PipelineJson;
    hallId = (await partnersApi(app, admin).customer({ name: 'Заал-тулгалт' })).id;
  });
  afterAll(async () => {
    await expectReconciled(app);
    await sql.end();
    await app.close();
  });

  const path = (orderId: number) => `/api/v1/sales-transfer-checks/${orderId}/${wh.id}`;
  const read = async (orderId: number, token = seller) =>
    (await http().get(path(orderId)).set(bearer(token)).expect(200)).body as CheckJson;
  const count = (
    orderId: number,
    lines: { productId: number; qty: string | null }[],
    token = seller,
  ) =>
    http()
      .put(`${path(orderId)}/counts`)
      .set(bearer(token))
      .send({ lines });
  const submit = (orderId: number, token = seller) =>
    http()
      .post(`${path(orderId)}/submit`)
      .set(bearer(token))
      .set(idempotency())
      .send({});
  /** On hand as a plain number string ("28", not "28.000"), to compare with sums. */
  const inWarehouse = async (productId: number, warehouseId: number) =>
    String(
      Number(
        (
          await sql.query<{ on_hand: string }>(
            `SELECT coalesce(sum(on_hand), 0)::text AS on_hand FROM bin_stock WHERE product_id = $1 AND warehouse_id = $2`,
            [productId, warehouseId],
          )
        ).rows[0]?.on_hand ?? '0',
      ),
    );

  it('lists the part as not checked and closes an equal count without moving stock', async () => {
    const order = await transferred('5', '2');
    const list = (await http().get('/api/v1/sales-transfer-checks').set(bearer(seller)).expect(200))
      .body as CheckJson[];
    expect(list.find((row) => row.orderId === order.id)).toMatchObject({
      warehouseId: wh.id,
      state: 'NOT_CHECKED',
      mayCount: true,
      mayConfirm: false,
    });
    // Another hall's seller neither sees nor counts it.
    const other = (
      await http().get('/api/v1/sales-transfer-checks').set(bearer(otherSeller)).expect(200)
    ).body as CheckJson[];
    expect(other.some((row) => row.orderId === order.id)).toBe(false);
    expect((await count(order.id, [{ productId: bag.id, qty: '5' }], otherSeller)).status).toBe(
      403,
    );

    const before = await inWarehouse(bag.id, store.id);
    await count(order.id, [
      { productId: bag.id, qty: '5' },
      { productId: juice.id, qty: '2' },
    ]).expect(200);
    const done = (await submit(order.id).expect(200)).body as CheckJson;
    expect(done.state).toBe('DONE');
    expect(await inWarehouse(bag.id, store.id)).toBe(before);
    // Closed: no more counts.
    expect((await count(order.id, [{ productId: bag.id, qty: '1' }])).body).toMatchObject({
      code: 'TRANSFER_CHECK_STATE',
    });
  });

  it('turns what was not scanned into «ирээгүй» and the keeper’s confirm returns it to the warehouse', async () => {
    const order = await transferred('10', '4');
    await count(order.id, [{ productId: bag.id, qty: '7' }]).expect(200);
    const counted = (await submit(order.id).expect(200)).body as CheckJson;
    expect(counted.state).toBe('COUNTED');
    expect(counted.lines.find((line) => line.productId === juice.id)?.arrivedQty).toBe('0');
    // The seller cannot confirm the warehouse's side.
    expect(
      (
        await http()
          .post(`${path(order.id)}/confirm`)
          .set(bearer(seller))
          .set(idempotency())
          .send({ note: 'Тулгалт' })
      ).status,
    ).toBe(403);
    expect((await read(order.id, keeper)).mayConfirm).toBe(true);

    const whBag = await inWarehouse(bag.id, wh.id);
    const whJuice = await inWarehouse(juice.id, wh.id);
    const storeBag = await inWarehouse(bag.id, store.id);
    const confirmed = (
      await http()
        .post(`${path(order.id)}/confirm`)
        .set(bearer(keeper))
        .set(idempotency())
        .send({ note: 'Тулгалт' })
        .expect(200)
    ).body as CheckJson;
    expect(confirmed.state).toBe('DONE');
    expect(await inWarehouse(bag.id, wh.id)).toBe(String(Number(whBag) + 3));
    expect(await inWarehouse(juice.id, wh.id)).toBe(String(Number(whJuice) + 4));
    expect(await inWarehouse(bag.id, store.id)).toBe(String(Number(storeBag) - 3));
    const corrections = await sql.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM sales_transfer_corrections WHERE order_id = $1',
      [order.id],
    );
    expect(corrections.rows[0]?.n).toBe('1');
    const delivered = await sql.query<{ product_id: string; qty_delivered: string }>(
      'SELECT product_id::text, qty_delivered::text FROM sales_order_lines WHERE order_id = $1',
      [order.id],
    );
    expect(
      delivered.rows.map((row) => [Number(row.product_id), Number(row.qty_delivered)]),
    ).toEqual(
      expect.arrayContaining([
        [bag.id, 7],
        [juice.id, 0],
      ]),
    );
  });

  it('skips what was prepared as 0, refuses other products and surplus, and takes a count back', async () => {
    const order = await transferred('3', '1', '0');
    // Owner 2026-12-17: what was prepared as 0 is not checked.
    const opened = await read(order.id);
    expect(opened.lines.map((line) => line.productId)).toEqual([bag.id]);
    // A product the warehouse did not send is never counted.
    const stray = await count(order.id, [{ productId: gift.id, qty: '2' }]);
    expect(stray.status).toBe(422);
    expect((stray.body as { code: string }).code).toBe('TRANSFER_CHECK_NOT_ON_ORDER');
    expect((await read(order.id)).lines.some((line) => line.productId === gift.id)).toBe(false);
    // No more than was sent.
    expect((await count(order.id, [{ productId: bag.id, qty: '4' }])).status).toBe(422);

    await count(order.id, [{ productId: bag.id, qty: '2' }]).expect(200);
    await submit(order.id).expect(200);
    const back = (
      await http()
        .post(`${path(order.id)}/return`)
        .set(bearer(keeper))
        .set(idempotency())
        .send({ reason: 'Уут бүгд очсон, дахин тоол' })
        .expect(200)
    ).body as CheckJson;
    expect(back).toMatchObject({ state: 'RETURNED', returnReason: 'Уут бүгд очсон, дахин тоол' });
    await count(order.id, [{ productId: bag.id, qty: '3' }]).expect(200);
    const done = (await submit(order.id).expect(200)).body as CheckJson;
    expect(done.state).toBe('DONE');
  });

  it('moves a warehouse part into the hall as soon as it is done (ADR-0376)', async () => {
    const orders = salesApi(app, admin);
    const draft = await orders.draft(
      orderBody(
        hallId,
        [
          { productUnitId: pcs(bag), qty: '2' },
          { productUnitId: pcs(gift), qty: '3' },
        ],
        { pipelineId: transferPipeline.id },
      ),
    );
    await move(draft.id, stage(transferPipeline, 'Захиалга').id).expect(200);
    await move(draft.id, stage(transferPipeline, 'Бэлдэх').id).expect(200);
    const lines = (await orders.get(draft.id)).lines;
    const pickPart = async (warehouseId: number, binId: number) => {
      await http()
        .post(`/api/v1/sales-orders/${draft.id}/picks/${warehouseId}/take`)
        .set(bearer(admin))
        .send({})
        .expect(200);
      return http()
        .post(`/api/v1/sales-orders/${draft.id}/picks/${warehouseId}/pick`)
        .set(bearer(admin))
        .set(idempotency())
        .send({
          lines: lines
            .filter((line) => line.warehouseId === warehouseId)
            .map((line) => ({ lineId: line.id, qty: line.qtyBase, binId })),
        });
    };
    const storeBag = await inWarehouse(bag.id, store.id);
    const storeGift = await inWarehouse(gift.id, store.id);

    // The first warehouse's part reaches the hall while the second still picks.
    await pickPart(wh.id, shelf).then((response) => expect(response.status).toBe(200));
    expect(await inWarehouse(bag.id, store.id)).toBe(String(Number(storeBag) + 2));
    expect((await orders.get(draft.id)).status).toBe('PICKING');
    const list = (await http().get('/api/v1/sales-transfer-checks').set(bearer(seller)).expect(200))
      .body as CheckJson[];
    expect(list.find((row) => row.orderId === draft.id && row.warehouseId === wh.id)).toMatchObject(
      { state: 'NOT_CHECKED', mayCount: true },
    );
    expect(list.some((row) => row.orderId === draft.id && row.warehouseId === wh2.id)).toBe(false);
    // A part in the hall is not opened again.
    const reopen = await http()
      .post(`/api/v1/sales-orders/${draft.id}/picks/${wh.id}/reopen`)
      .set(bearer(admin))
      .send({});
    expect(reopen.status).toBe(409);
    expect((reopen.body as { code: string }).code).toBe('PICK_PART_TRANSFERRED');
    // The hall can check it at once.
    await count(draft.id, [{ productId: bag.id, qty: '2' }]).expect(200);
    expect(((await submit(draft.id).expect(200)).body as CheckJson).state).toBe('DONE');

    await pickPart(wh2.id, shelf2).then((response) => expect(response.status).toBe(200));
    expect(await inWarehouse(gift.id, store.id)).toBe(String(Number(storeGift) + 3));
    expect((await orders.get(draft.id)).status).toBe('PACKED');
    // The TRANSFER stage pushes nothing more and closes the order.
    await move(draft.id, stage(transferPipeline, 'Зааланд орсон').id).expect(200);
    expect((await orders.get(draft.id)).status).toBe('DELIVERED');
    expect(await inWarehouse(bag.id, store.id)).toBe(String(Number(storeBag) + 2));
    expect(await inWarehouse(gift.id, store.id)).toBe(String(Number(storeGift) + 3));
    const pushes = await sql.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM transfers WHERE note = $1',
      [draft.number],
    );
    expect(pushes.rows[0]?.n).toBe('2');
  });
});
