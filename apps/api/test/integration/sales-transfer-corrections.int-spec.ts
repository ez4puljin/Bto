import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import { addDays, businessDate } from '@tugeel/shared/time';
import request from 'supertest';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import { expectReconciled, inventoryApi, type WarehouseJson } from '../harness/inventory';
import { partnersApi } from '../harness/partners';
import { pricingApi } from '../harness/pricing';
import { orderBody, salesApi } from '../harness/sales';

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
  orderId: number;
  orderNumber: string | null;
  destWarehouseId: number;
  transfers: {
    transferId: number;
    number: string;
    sourceWarehouseId: number;
    lines: { productId: number; movedQty: string; qty: string; usedBy: string | null }[];
  }[];
  corrections: {
    id: number;
    transferNumber: string;
    returnNumber: string | null;
    extraNumber: string | null;
    note: string;
    lines: { productId: number; qtyBefore: string; qtyAfter: string }[];
  }[];
}

interface DocumentsJson {
  documents: {
    batchId: number | null;
    warehouseId: number;
    products: number;
    editedAt: string | null;
    orders: { id: number }[];
  }[];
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
 * «Хөдөлгөөний засвар» (ADR-0314): a transfer order's moved quantities are corrected after the
 * goods reached the store. The push itself is edited (ADR-0432): the difference alone moves, under
 * its number. The past documents are listed by day and edited as a whole.
 * Synthetic data only.
 */
describe('sales transfer corrections', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let accountant: string;
  let cashier: string;
  let wh: WarehouseJson;
  let store: WarehouseJson;
  let shelf: number;
  let bag: ProductJson;
  let juice: ProductJson;
  let gift: ProductJson;
  let transferPipeline: PipelineJson;
  let salesPipeline: PipelineJson;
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
  const onHand = async (productId: number, warehouseId: number, bin: string) =>
    (
      await sql.query<{ on_hand: string }>(
        `SELECT coalesce(sum(bs.on_hand), 0)::text AS on_hand FROM bin_stock bs JOIN bins b ON b.id = bs.bin_id
          WHERE bs.product_id = $1 AND b.warehouse_id = $2 AND b.code = $3`,
        [productId, warehouseId, bin],
      )
    ).rows[0]?.on_hand ?? '0';
  const find = async (number: string, token = accountant) =>
    (
      (
        await http()
          .get('/api/v1/sales-transfer-corrections/find')
          .query({ number })
          .set(bearer(token))
          .expect(200)
      ).body as { order: DetailJson | null }
    ).order;
  const post = (orderId: number, body: Record<string, unknown>, token = accountant) =>
    http()
      .post(`/api/v1/sales-transfer-corrections/${orderId}`)
      .set(bearer(token))
      .set(idempotency())
      .send(body);
  /** An order of 10 bags and 4 juices picked in full and moved into the store. */
  const transferred = async (bags = '10', juices = '4') => {
    const orders = salesApi(app, admin);
    const draft = await orders.draft(
      orderBody(
        hallId,
        [
          { productUnitId: pcs(bag), qty: bags },
          { productUnitId: pcs(juice), qty: juices === '0' ? '4' : juices },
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
          qty: line.productId === juice.id ? juices : line.qtyBase,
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
    accountant = (await login(app, await seedUser(app, { roles: ['ACCOUNTANT'] }))).accessToken;
    cashier = (await login(app, await seedUser(app, { roles: ['POS_CASHIER'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    wh = await inventory.warehouse('TCW1');
    store = await inventory.warehouse('TCS1', 'STORE');
    shelf = (await inventory.bin(wh.id, 'A-01-01')).id;
    const catalog = catalogApi(app, admin);
    const category = await catalog.category('Засварын бараа');
    const base = await catalog.uomId('PCS');
    bag = await catalog.product({
      sku: '8901',
      name: 'Уут',
      categoryId: category,
      baseUomId: base,
    });
    juice = await catalog.product({
      sku: '8902',
      name: 'Жүүс',
      categoryId: category,
      baseUomId: base,
    });
    gift = await catalog.product({
      sku: '8903',
      name: 'Бэлэг',
      categoryId: category,
      baseUomId: base,
    });
    for (const product of [bag, juice]) await inventory.setHome(product.id, wh.id);
    const pricing = pricingApi(app, admin);
    const profile = await pricing.profile('Засвар');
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
          lines: [{ productUnitId: pcs(product), enteredQty: '40', binId: shelf, unitCost: cost }],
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
          .send({ name: 'Засвар' })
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
    salesPipeline = (
      await http()
        .post('/api/v1/sales-pipelines')
        .set(bearer(admin))
        .send(pipelineBody('Борлуулалт', 'SALES', 'Борлуулсан'))
        .expect(201)
    ).body as PipelineJson;
    hallId = (await partnersApi(app, admin).customer({ name: 'Заал-засвар' })).id;
  });
  afterAll(async () => {
    await expectReconciled(app);
    await sql.end();
    await app.close();
  });

  it('finds only delivered orders of transfer pipelines, by the order’s or a transfer’s number', async () => {
    const order = await transferred();
    // Without the right: refused.
    await http()
      .get('/api/v1/sales-transfer-corrections/find')
      .query({ number: order.number })
      .set(bearer(cashier))
      .expect(403);
    const byOrder = await find(order.number ?? '');
    expect(byOrder).toMatchObject({ orderId: order.id, destWarehouseId: store.id });
    expect(byOrder?.transfers).toHaveLength(1);
    expect(byOrder?.transfers[0]?.sourceWarehouseId).toBe(wh.id);
    expect(
      byOrder?.transfers[0]?.lines.map((line) => [line.productId, line.movedQty, line.qty]),
    ).toEqual(
      expect.arrayContaining([
        [bag.id, '10', '10'],
        [juice.id, '4', '4'],
      ]),
    );
    const byTransfer = await find(byOrder?.transfers[0]?.number ?? '');
    expect(byTransfer?.orderId).toBe(order.id);
    expect(await find('TR-0000-999999')).toBeNull();

    // An order of a sales pipeline is never found, nor one not yet transferred.
    const orders = salesApi(app, admin);
    const sale = await orders.draft(
      orderBody(hallId, [{ productUnitId: pcs(bag), qty: '1' }], { pipelineId: salesPipeline.id }),
    );
    expect(await find(sale.number ?? '')).toBeNull();
    const waiting = await orders.draft(
      orderBody(hallId, [{ productUnitId: pcs(bag), qty: '1' }], {
        pipelineId: transferPipeline.id,
      }),
    );
    expect(await find(waiting.number ?? '')).toBeNull();
  });

  it('lowers and raises the moved quantities inside the document, with its history', async () => {
    const order = await transferred();
    const detail = await find(order.number ?? '');
    if (!detail) throw new Error('the transferred order was not found');
    const original = detail.transfers[0];
    if (!original) throw new Error('the order has no transfer');
    const inWarehouse = async (productId: number) =>
      (
        await sql.query<{ on_hand: string }>(
          `SELECT coalesce(sum(on_hand), 0)::text AS on_hand FROM bin_stock WHERE product_id = $1 AND warehouse_id = $2`,
          [productId, wh.id],
        )
      ).rows[0]?.on_hand ?? '0';
    const warehouseBag = await inWarehouse(bag.id);
    const shelfJuice = await onHand(juice.id, wh.id, 'A-01-01');
    const floorBag = await onHand(bag.id, store.id, 'SALESFLOOR');
    const floorJuice = await onHand(juice.id, store.id, 'SALESFLOOR');
    const lineOf = (productId: number, expectedQty: string, qty: string) => ({
      transferId: original.transferId,
      productId,
      expectedQty,
      qty,
    });

    // A note is required; nothing changed is refused; a stale quantity is refused.
    await post(order.id, { note: ' ', lines: [lineOf(bag.id, '10', '5')] }).expect(422);
    await post(order.id, { note: 'шалгалт', lines: [lineOf(bag.id, '10', '10')] }).expect(422);
    expect(
      (
        (await post(order.id, { note: 'шалгалт', lines: [lineOf(bag.id, '9', '5')] }).expect(409))
          .body as ProblemJson
      ).code,
    ).toBe('TRANSFER_CORRECTION_STALE');
    await post(order.id, { note: 'шалгалт', lines: [lineOf(bag.id, '10', '5')] }, cashier).expect(
      403,
    );

    // 10 bags were written but 5 arrived; 4 juices were written but 6 arrived.
    const after = (
      await post(order.id, {
        note: 'Зааланд 5 уут, 6 жүүс ирсэн',
        lines: [lineOf(bag.id, '10', '5'), lineOf(juice.id, '4', '6')],
      }).expect(200)
    ).body as DetailJson;
    const lines = after.transfers[0]?.lines ?? [];
    expect(lines.find((line) => line.productId === bag.id)).toMatchObject({
      movedQty: '10',
      qty: '5',
    });
    expect(lines.find((line) => line.productId === juice.id)).toMatchObject({
      movedQty: '4',
      qty: '6',
    });
    expect(after.corrections).toHaveLength(1);
    const correction = after.corrections[0];
    expect(correction).toMatchObject({
      transferNumber: original.number,
      returnNumber: null,
      extraNumber: null,
      note: 'Зааланд 5 уут, 6 жүүс ирсэн',
    });

    // The stock followed: 5 bags back on the warehouse's shelf, 2 more juices on the floor.
    const plus = (value: string, delta: number) => (Number.parseFloat(value) + delta).toFixed(3);
    expect(await onHand(bag.id, store.id, 'SALESFLOOR')).toBe(plus(floorBag, -5));
    expect(await onHand(juice.id, store.id, 'SALESFLOOR')).toBe(plus(floorJuice, 2));
    expect(await inWarehouse(bag.id)).toBe(plus(warehouseBag, 5));
    expect(await onHand(juice.id, wh.id, 'A-01-01')).toBe(plus(shelfJuice, -2));

    // One document still: its number and day stay, its lines say what it holds, and the ledger has
    // only the difference, a pair of legs under its own line.
    const pushes = await sql.query<{ number: string; status: string }>(
      `SELECT number, status FROM transfers WHERE note LIKE '%' || $1 || '%'`,
      [order.number],
    );
    expect(pushes.rows).toEqual([{ number: original.number, status: 'RECEIVED' }]);
    const originalLines = (
      await sql.query<{ received: string }>(
        `SELECT received_qty_base::text AS received FROM transfer_lines WHERE transfer_id = $1 ORDER BY id`,
        [original.transferId],
      )
    ).rows;
    expect(originalLines.map((line) => line.received).sort()).toEqual(['5.000', '6.000']);
    const edits = async () =>
      (
        await sql.query<{ product: number; type: string; leg: number; wh: number; qty: string }>(
          `SELECT product_id::int AS product, movement_type AS type, leg::int, warehouse_id::int AS wh,
                  qty_base::text AS qty
             FROM stock_ledger WHERE doc_type = 'TR' AND doc_id = $1 AND leg > 6 ORDER BY id`,
          [original.transferId],
        )
      ).rows;
    const first = await edits();
    expect(first).toHaveLength(4);
    expect(first).toEqual(
      expect.arrayContaining([
        { product: bag.id, type: 'TRANSFER_OUT', leg: 7, wh: store.id, qty: '-5.000' },
        { product: bag.id, type: 'TRANSFER_IN', leg: 8, wh: wh.id, qty: '5.000' },
        { product: juice.id, type: 'TRANSFER_OUT', leg: 7, wh: wh.id, qty: '-2.000' },
        { product: juice.id, type: 'TRANSFER_IN', leg: 8, wh: store.id, qty: '2.000' },
      ]),
    );

    // The order's delivered quantities follow.
    const changed = await salesApi(app, admin).get(order.id);
    expect(changed.lines.find((line) => line.productId === bag.id)?.qtyDelivered).toBe('5');
    expect(changed.lines.find((line) => line.productId === juice.id)?.qtyDelivered).toBe('6');

    // A second correction works from the corrected quantity.
    const again = (
      await post(order.id, { note: 'Дахин тоолов', lines: [lineOf(bag.id, '5', '7')] }).expect(200)
    ).body as DetailJson;
    expect(again.corrections).toHaveLength(2);
    expect(again.transfers[0]?.lines.find((line) => line.productId === bag.id)).toMatchObject({
      movedQty: '10',
      qty: '7',
    });
    expect((await edits()).slice(4).map((row) => [row.leg, row.wh, row.qty])).toEqual([
      [9, wh.id, '-2.000'],
      [10, store.id, '2.000'],
    ]);
    const recent = (
      await http().get('/api/v1/sales-transfer-corrections').set(bearer(accountant)).expect(200)
    ).body as { orderNumber: string | null }[];
    expect(recent[0]?.orderNumber).toBe(order.number);
  });

  it('lists the documents of a day, and edits all the orders of one at once or not at all', async () => {
    const [one, two] = [await transferred('10', '4'), await transferred('6', '0')];
    const today = businessDate();
    const documents = async (from: string, to: string, token = admin) =>
      http().get('/api/v1/sales-boards/transfers/documents').query({ from, to }).set(bearer(token));
    const listed = (await documents(today, today).then((res) => res.body as DocumentsJson))
      .documents;
    const docOf = (list: DocumentsJson['documents'], orderId: number) =>
      list.find((doc) => doc.orders.some((entry) => entry.id === orderId));
    expect(docOf(listed, one.id)).toMatchObject({
      batchId: null,
      warehouseId: wh.id,
      products: 2,
      editedAt: null,
    });
    // What was prepared as 0 is not on the paper.
    expect(docOf(listed, two.id)).toMatchObject({ products: 1 });
    const before = (await documents(addDays(today, -3), addDays(today, -1))).body as DocumentsJson;
    expect(docOf(before.documents, one.id)).toBeUndefined();
    expect((await documents(today, addDays(today, -1))).status).toBe(422);
    expect((await documents(addDays(today, -40), today)).status).toBe(422);

    const document = async () =>
      (
        await http()
          .get('/api/v1/sales-transfer-corrections/document')
          .query({ orderIds: `${one.id},${two.id}` })
          .set(bearer(accountant))
          .expect(200)
      ).body as DetailJson[];
    const [first, second] = await document();
    const [pushOne, pushTwo] = [first?.transfers[0], second?.transfers[0]];
    if (!pushOne || !pushTwo) throw new Error('an order has no transfer');
    // The juice nobody sent stands at 0 and can be put in.
    expect(pushTwo.lines.find((line) => line.productId === juice.id)).toMatchObject({
      movedQty: '0',
      qty: '0',
    });
    const save = (lines: Record<string, unknown>[], token = accountant) =>
      http()
        .post('/api/v1/sales-transfer-corrections/document')
        .set(bearer(token))
        .set(idempotency())
        .send({ note: 'Тоог буруу бичсэн', lines });
    const bagLine = {
      orderId: one.id,
      transferId: pushOne.transferId,
      productId: bag.id,
      expectedQty: '10',
      qty: '8',
    };
    const juiceLine = {
      orderId: two.id,
      transferId: pushTwo.transferId,
      productId: juice.id,
      expectedQty: '0',
      qty: '3',
    };
    await save([bagLine], cashier).expect(403);
    // One stale quantity: nothing of the document is changed.
    await save([bagLine, { ...juiceLine, expectedQty: '1' }]).expect(409);
    expect((await find(one.number ?? ''))?.corrections).toHaveLength(0);
    const floorJuice = await onHand(juice.id, store.id, 'SALESFLOOR');
    await save([bagLine, juiceLine]).expect(200);
    expect(await onHand(juice.id, store.id, 'SALESFLOOR')).toBe(
      (Number.parseFloat(floorJuice) + 3).toFixed(3),
    );
    const [, changed] = await document();
    expect(changed?.transfers[0]?.lines.find((line) => line.productId === juice.id)).toMatchObject({
      movedQty: '0',
      qty: '3',
    });
    expect(changed?.corrections[0]).toMatchObject({ note: 'Тоог буруу бичсэн' });
    const after = (await documents(today, today).then((res) => res.body as DocumentsJson))
      .documents;
    expect(docOf(after, two.id)).toMatchObject({ products: 2, editedAt: expect.any(String) });
    // The paper says what the document holds now.
    const lines = (await salesApi(app, admin).get(two.id)).lines;
    expect(lines.find((line) => line.productId === juice.id)?.qtyDelivered).toBe('3');
  });

  it('lowers below what the floor holds, and never lowers a good a posted conversion used', async () => {
    // The floor sold everything meanwhile: lowering still posts, below zero (ADR-0341).
    const order = await transferred('3', '2');
    const detail = await find(order.number ?? '');
    const original = detail?.transfers[0];
    if (!original) throw new Error('the order has no transfer');
    const floor = (
      await sql.query<{ id: number }>(
        `SELECT id::int FROM bins WHERE warehouse_id = $1 AND code = 'SALESFLOOR'`,
        [store.id],
      )
    ).rows[0]?.id;
    const held = await onHand(juice.id, store.id, 'SALESFLOOR');
    const out = await http()
      .post('/api/v1/adjustments')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        warehouseId: store.id,
        reason: 'DAMAGED',
        lines: [{ productUnitId: pcs(juice), enteredQty: held, binId: floor }],
      })
      .expect(201);
    const outId = (out.body as { id: number }).id;
    await http().post(`/api/v1/adjustments/${outId}/submit`).set(bearer(admin)).expect(200);
    await http()
      .post(`/api/v1/adjustments/${outId}/post`)
      .set(bearer(admin))
      .set(idempotency())
      .send({})
      .expect(200);
    expect(Number.parseFloat(await onHand(juice.id, store.id, 'SALESFLOOR'))).toBe(0);
    await post(order.id, {
      note: 'Жүүс 1 л ирсэн',
      lines: [{ transferId: original.transferId, productId: juice.id, expectedQty: '2', qty: '1' }],
    }).expect(200);
    // The empty floor gives back 1 it does not hold: below zero, nothing adjusted in (ADR-0341).
    expect(Number.parseFloat(await onHand(juice.id, store.id, 'SALESFLOOR'))).toBe(-1);

    // A conversion of the order's bags is posted: the bags can be raised, never lowered.
    const stageId = stage(transferPipeline, 'Захиалга').id;
    await http()
      .put(`/api/v1/pos/conversions/settings/${store.id}`)
      .set(bearer(admin))
      .send({ pipelineId: transferPipeline.id, stageId, customerId: hallId })
      .expect(200);
    const conversion = (
      await http()
        .post('/api/v1/pos/conversions')
        .set(bearer(cashier))
        .set(idempotency())
        .send({ warehouseId: store.id, lines: [{ productUnitId: pcs(bag), qty: '2' }] })
        .expect(201)
    ).body as { id: number };
    const conversionOrder = (
      (
        await http()
          .get(`/api/v1/pos/conversions/${conversion.id}`)
          .set(bearer(cashier))
          .expect(200)
      ).body as { salesOrderId: number }
    ).salesOrderId;
    await move(conversionOrder, stage(transferPipeline, 'Бэлдэх').id).expect(200);
    const orders = salesApi(app, admin);
    const picked = (await orders.get(conversionOrder)).lines;
    await http()
      .post(`/api/v1/sales-orders/${conversionOrder}/pick`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ lines: picked.map((line) => ({ lineId: line.id, qty: '2', binId: shelf })) })
      .expect(200);
    await move(conversionOrder, stage(transferPipeline, 'Зааланд орсон').id).expect(200);
    await http()
      .put(`/api/v1/pos/conversions/${conversion.id}/groups`)
      .set(bearer(cashier))
      .send({ groups: [{ productIds: [bag.id], outputs: [{ productId: gift.id, qty: '1' }] }] })
      .expect(200);
    await http()
      .post(`/api/v1/pos/conversions/${conversion.id}/post`)
      .set(bearer(cashier))
      .set(idempotency())
      .expect(200);
    const converted = await find((await orders.get(conversionOrder)).number ?? '');
    const push = converted?.transfers[0];
    if (!push) throw new Error('the conversion order has no transfer');
    expect(push.lines[0]?.usedBy).toMatch(/^CV-/);
    const lower = (
      await post(conversionOrder, {
        note: 'буруу',
        lines: [{ transferId: push.transferId, productId: bag.id, expectedQty: '2', qty: '1' }],
      }).expect(409)
    ).body as ProblemJson;
    expect(lower.code).toBe('TRANSFER_CORRECTION_CONVERTED');
    await post(conversionOrder, {
      note: 'нэмэгдэл',
      lines: [{ transferId: push.transferId, productId: bag.id, expectedQty: '2', qty: '3' }],
    }).expect(200);
  });
});
