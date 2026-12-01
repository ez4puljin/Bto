import { randomInt } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Decimal } from '@tugeel/shared/money';
import { addDays, businessDate } from '@tugeel/shared/time';
import type { Client } from 'pg';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { inTransaction } from '../../src/common/db/transaction';
import { systemActor } from '../../src/modules/identity';
import { type Movement, StockPostingService, StockQueryService } from '../../src/modules/inventory';
import { connectAs, createHttpApp, waitFor } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import {
  expectReconciled,
  inventoryApi,
  shiftLayers,
  type WarehouseJson,
} from '../harness/inventory';
import { partnersApi } from '../harness/partners';

interface SuggestionJson {
  target: string;
  qty: string;
  base: string;
  unit: { id: number; name: string; factor: string } | null;
}
interface RowJson {
  productId: number;
  sku: string;
  status: 'OUT' | 'LOW' | 'OK';
  available: string;
  suggestion: SuggestionJson;
  skip: { orderId: number; orderNumber: string; supplierId: number; reason: string } | null;
}
interface PageJson {
  data: RowJson[];
  counts: { OUT: number; LOW: number; OK: number };
  skipped: number;
  targetDays: number;
  attentionDays: number;
  salesDays: number;
}
interface OptionsJson {
  mainSupplierId: number | null;
  defaultUnitId: number;
  units: { id: number; name: string; factor: string; isBase: boolean }[];
  suggestion: SuggestionJson;
  orders: {
    orderId: number;
    orderNumber: string;
    status: string;
    line: { productUnitId: number; qty: string } | null;
    skipReason: string | null;
    canEdit: boolean;
  }[];
}
interface GridRowJson {
  productId: number;
  editable: boolean;
  skipReason: string | null;
  line: { productUnitId: number; qty: string } | null;
}
interface NeverRowJson {
  productId: number;
  status: string;
  reason: string;
  createdByName: string | null;
  createdAt: string;
  onHand: string;
  reserved: string;
  available: string;
  locations: { warehouseId: number; onHand: string; reserved: string; available: string }[];
  canDeactivate: boolean;
}

/**
 * The reorder window's decisions (ADR-0258, smart ordering phase 2): the suggested quantity over
 * every location (27 days of sales, or the summed maximum, rounded up to the default purchase
 * unit); «Захиалах» through the order grid's save with its stale check; «Энэ удаа захиалахгүй»
 * locking the product's cell in one order until «Буцаах»; an archived order refused; «Огт
 * захиалахгүй» leaving the window, «Сэргээх», and «Идэвхгүй болгох» only with no stock anywhere;
 * the rights; a stock posting and a deactivation of the same product serialized on the product row.
 * Synthetic data only: past sales are ledger rows written with their caches.
 */
describe('the reorder window’s decisions', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let manager: string;
  let office: string;
  let keeper: string;
  let w1: WarehouseJson;
  let w2: WarehouseJson;
  let store: WarehouseJson;
  let category: number;
  let supplier: number;
  const bins: Record<string, number> = {};
  const p: Record<string, ProductJson> = {};
  const http = () => request(app.getHttpServer());
  // The sales of these products fall on one day while they had no stock yet (their stock comes
  // in today): one day in stock, so the window divides by its floor of 14 days (ADR-0266), and
  // one recent day is too few for a trend.
  const salesDays = 14;
  const lastMonth = addDays(businessDate(), -10);

  const P = (key: string) => {
    const product = p[key];
    if (!product) throw new Error(`no product ${key}`);
    return product;
  };
  const pcs = (product: ProductJson) => unitOf(product, 'PCS').id;
  const box = (product: ProductJson) => unitOf(product, 'BOX').id;
  const reorder = async (query: Record<string, string | number | boolean> = {}) =>
    (
      await http()
        .get('/api/v1/procurement/reorder')
        .query({ categoryId: category, ...query })
        .set(bearer(admin))
        .expect(200)
    ).body as PageJson;
  const rowOf = (page: PageJson, product: ProductJson) =>
    page.data.find((row) => row.productId === product.id);
  const options = async (product: ProductJson, token = admin) =>
    (
      await http()
        .get(`/api/v1/procurement/reorder/products/${product.id}/orders`)
        .set(bearer(token))
        .expect(200)
    ).body as OptionsJson;
  const gridRow = async (orderId: number, product: ProductJson) => {
    const page = (
      await http()
        .get(`/api/v1/purchase-orders/${orderId}/suppliers/${supplier}/rows`)
        .query({ q: product.sku })
        .set(bearer(admin))
        .expect(200)
    ).body as { data: GridRowJson[] };
    const row = page.data.find((candidate) => candidate.productId === product.id);
    if (!row) throw new Error(`no grid row of ${product.sku}`);
    return row;
  };
  const adjust = async (
    warehouseId: number,
    bin: number,
    product: ProductJson,
    qty: string,
    reason: 'SURPLUS' | 'SHORTAGE' = 'SURPLUS',
  ) => {
    const created = await http()
      .post('/api/v1/adjustments')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        warehouseId,
        reason,
        lines: [
          {
            productUnitId: pcs(product),
            enteredQty: qty,
            binId: bin,
            ...(reason === 'SURPLUS' ? { unitCost: '1000' } : {}),
          },
        ],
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
  };
  /** A past wholesale delivery with its caches (test data only; the ledger is append-only). */
  const sold = async (warehouseId: number, bin: number, product: ProductJson, qty: number) => {
    await sql.query(
      `INSERT INTO stock_ledger (posted_at, effective_date, warehouse_id, bin_id, product_id, qty_base,
         unit_cost, movement_type, doc_type, doc_id, doc_line_id, leg, entered_qty, product_unit_id, factor_snapshot)
       VALUES (now(), $1::date, $2, $3, $4, $5, 1000, 'DELIVERY_ISSUE', 'SO', $6, $7, 1, $8, $9, 1)`,
      [
        lastMonth,
        warehouseId,
        bin,
        product.id,
        -qty,
        randomInt(1, 2 ** 31),
        randomInt(1, 2 ** 31),
        qty,
        pcs(product),
      ],
    );
    await sql.query(
      `UPDATE bin_stock SET on_hand = on_hand - $3 WHERE bin_id = $1 AND product_id = $2`,
      [bin, product.id, qty],
    );
    await sql.query(
      `UPDATE warehouse_stock SET on_hand = on_hand - $3, sellable_on_hand = sellable_on_hand - $3
        WHERE warehouse_id = $1 AND product_id = $2`,
      [warehouseId, product.id, qty],
    );
    await shiftLayers(sql, warehouseId, product.id, -qty);
  };
  const levels = (warehouseId: number, product: ProductJson, body: Record<string, string>) =>
    http()
      .put('/api/v1/product-locations')
      .set(bearer(admin))
      .send({ warehouseId, productId: product.id, ...body })
      .expect(200);
  const newOrder = async () =>
    (
      (
        await http()
          .post('/api/v1/purchase-orders')
          .set(bearer(admin))
          .set(idempotency())
          .send({ supplierIds: [supplier] })
          .expect(201)
      ).body as { id: number }
    ).id;
  const orderLine = (
    product: ProductJson,
    body: Record<string, unknown>,
    token = admin,
    status = 200,
  ) =>
    http()
      .put(`/api/v1/procurement/reorder/products/${product.id}/line`)
      .set(bearer(token))
      .send(body)
      .expect(status);
  const skipLine = (
    product: ProductJson,
    body: Record<string, unknown>,
    token = admin,
    status = 200,
  ) =>
    http()
      .put(`/api/v1/procurement/reorder/products/${product.id}/skip`)
      .set(bearer(token))
      .send(body)
      .expect(status);
  const neverList = async () =>
    (
      (
        await http()
          .get('/api/v1/procurement/reorder/never')
          .query({ limit: 100 })
          .set(bearer(admin))
          .expect(200)
      ).body as { data: NeverRowJson[] }
    ).data;

  /** Sessions of this database waiting for a lock. */
  const lockWaiters = async () =>
    Number.parseInt(
      (
        await sql.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        )
      ).rows[0]?.n ?? '0',
      10,
    );
  const untilWaiting = () =>
    waitFor(async () => ((await lockWaiters()) >= 1 ? true : undefined), 10_000, 20);
  /**
   * A surplus of `qty` into W1's shelf posted through `StockPostingService.post` in a transaction
   * that stays open until `commit` is called: the lock footprint of every posting (a receipt's too).
   */
  const heldPosting = async (product: ProductJson, qty: number) => {
    const { rows } = await sql.query<{ id: string }>(
      `INSERT INTO adjustments (warehouse_id, reason, status) VALUES ($1, 'SURPLUS', 'SUBMITTED')
       RETURNING id`,
      [w1.id],
    );
    const docId = Number.parseInt(rows[0]?.id ?? '0', 10);
    const movement: Movement = {
      docType: 'ADJ',
      docId,
      docLineId: randomInt(1, 2 ** 31),
      movementType: 'ADJUSTMENT',
      leg: 1,
      warehouseId: w1.id,
      binId: bins.W1 ?? 0,
      productId: product.id,
      qtyBase: new Decimal(qty),
      enteredQty: new Decimal(qty),
      productUnitId: pcs(product),
      factorSnapshot: new Decimal(1),
      unitCost: new Decimal(1000),
    };
    let commit!: () => void;
    const gate = new Promise<void>((resolve) => (commit = resolve));
    let started!: () => void;
    const begun = new Promise<void>((resolve) => (started = resolve));
    let wrote!: () => void;
    const posted = new Promise<void>((resolve) => (wrote = resolve));
    const done = inTransaction(app.get<Db>(DB), async (tx) => {
      const posting = app.get(StockPostingService).post(tx, systemActor('reorder-test'), {
        docs: [{ docType: 'ADJ', docId, expectedStatus: 'SUBMITTED', nextStatus: 'POSTED' }],
        movements: [movement],
      });
      started();
      await posting;
      wrote();
      await gate;
    });
    return { begun, posted, done, commit };
  };
  const onHandIn = async (warehouseId: number, product: ProductJson) =>
    (
      await sql.query<{ on_hand: string }>(
        `SELECT trim_scale(coalesce(sum(on_hand), 0))::text AS on_hand FROM warehouse_stock
          WHERE warehouse_id = $1 AND product_id = $2`,
        [warehouseId, product.id],
      )
    ).rows[0]?.on_hand;

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    manager = (await login(app, await seedUser(app, { roles: ['PROCUREMENT'] }))).accessToken;
    office = (await login(app, await seedUser(app, { roles: ['OFFICE'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    w1 = await inventory.warehouse('RDW1');
    w2 = await inventory.warehouse('RDW2');
    store = await inventory.warehouse('RDS1', 'STORE');
    keeper = (
      await login(app, await seedUser(app, { roles: ['WAREHOUSE'], warehouseIds: [w2.id] }))
    ).accessToken;
    bins.W1 = (await inventory.bin(w1.id, 'A-01-01')).id;
    bins.W2 = (await inventory.bin(w2.id, 'A-01-01')).id;
    bins.FLOOR = (await inventory.systemBin(store.id, 'SALESFLOOR')).id;
    supplier = (await partnersApi(app, admin).supplier({ name: 'Шийдвэрийн нийлүүлэгч' })).id;
    const catalog = catalogApi(app, admin);
    category = await catalog.category('Захиалгын шийдвэр');
    const base = await catalog.uomId('PCS');
    const boxUom = await catalog.uomId('BOX');
    const make = async (key: string, sku: string, name: string, withBox: boolean) => {
      p[key] = await catalog.product({
        sku,
        name,
        categoryId: category,
        baseUomId: base,
        ...(withBox
          ? { units: [{ uomId: boxUom, factorToBase: '12', isDefaultPurchase: true }] }
          : {}),
      });
      await inventory.homeShelf(P(key).id, w1.id, bins.W1 ?? 0);
      await http()
        .post('/api/v1/product-suppliers')
        .set(bearer(admin))
        .send({ productId: P(key).id, supplierId: supplier })
        .expect(201);
    };
    // S1: 1000 in, 900 sold ten days ago → 100 left: the suggestion is 27 days of sales less 100.
    await make('S1', '9581', 'Шийдвэр 01 борлуулалт', true);
    await adjust(w1.id, bins.W1 ?? 0, P('S1'), '1000');
    await sold(w1.id, bins.W1 ?? 0, P('S1'), 900);
    // S2: a maximum of 200 at the wholesale home, 50 there and 30 at the supermarket.
    await make('S2', '9582', 'Шийдвэр 02 дээд хэмжээ', true);
    await adjust(w1.id, bins.W1 ?? 0, P('S2'), '50');
    await adjust(store.id, bins.FLOOR ?? 0, P('S2'), '30');
    await levels(w1.id, P('S2'), { maxQty: '200' });
    // S3: pieces only, a maximum of 10 and 3 on hand.
    await make('S3', '9583', 'Шийдвэр 03 ширхэг', false);
    await adjust(w1.id, bins.W1 ?? 0, P('S3'), '3');
    await levels(w1.id, P('S3'), { maxQty: '10' });
    // S4: out of stock after selling: in the window's «Анхаарах бараа».
    await make('S4', '9584', 'Шийдвэр 04 дууссан', true);
    await adjust(w1.id, bins.W1 ?? 0, P('S4'), '60');
    await sold(w1.id, bins.W1 ?? 0, P('S4'), 60);
    // S5: 5 on hand, never to be ordered again.
    await make('S5', '9585', 'Шийдвэр 05 огт үгүй', true);
    await adjust(w1.id, bins.W1 ?? 0, P('S5'), '5');
    await levels(w1.id, P('S5'), { minQty: '10' });
    // S6: never held stock (no balance row); S7: a balance row at 0. Both never to be ordered.
    await make('S6', '9586', 'Шийдвэр 06 уралдаан', true);
    await make('S7', '9587', 'Шийдвэр 07 уралдаан', true);
    await adjust(w1.id, bins.W1 ?? 0, P('S7'), '2');
    await adjust(w1.id, bins.W1 ?? 0, P('S7'), '2', 'SHORTAGE');
  });
  afterAll(async () => {
    await expectReconciled(app);
    await sql.end();
    await app.close();
  });

  it('suggests 27 days of sales over every location, in whole boxes', async () => {
    const page = await reorder({ status: 'ALL' });
    expect(page.targetDays).toBe(27);
    expect(page.attentionDays).toBe(12);
    const target = new Decimal(900).times(27).div(salesDays);
    const need = target.minus(100);
    const boxes = need.div(12).ceil();
    expect(rowOf(page, P('S1'))?.suggestion).toEqual({
      target: target.toDecimalPlaces(3).toFixed(),
      targetDays: 27,
      overMax: false,
      qty: boxes.toFixed(),
      base: boxes.times(12).toFixed(),
      unit: { id: box(P('S1')), name: expect.any(String) as string, factor: '12' },
    });
    // Whole boxes, never less than the need.
    expect(boxes.times(12).gte(need) && boxes.minus(1).times(12).lt(need)).toBe(true);
    // Sold out: 27 days of its sales, in boxes.
    const s4 = new Decimal(60).times(27).div(salesDays).div(12).ceil();
    expect(rowOf(page, P('S4'))?.suggestion).toMatchObject({ qty: s4.toFixed() });
  });

  it('suggests up to the summed maximum, counting the supermarket, whatever the scope', async () => {
    // 200 − (50 + 30) = 120 → 10 boxes of 12.
    const all = await reorder({ status: 'ALL' });
    expect(rowOf(all, P('S2'))?.suggestion).toMatchObject({
      target: '200',
      qty: '10',
      base: '120',
      unit: { id: box(P('S2')), factor: '12' },
    });
    const storeOnly = await reorder({ status: 'ALL', storesOnly: true });
    expect(rowOf(storeOnly, P('S2'))).toMatchObject({ available: '30' });
    expect(rowOf(storeOnly, P('S2'))?.suggestion).toMatchObject({ qty: '10', base: '120' });
    // Pieces only: 10 − 3 = 7 pieces in the base unit.
    expect(rowOf(all, P('S3'))?.suggestion).toMatchObject({
      target: '10',
      qty: '7',
      base: '7',
      unit: { id: pcs(P('S3')), factor: '1' },
    });
  });

  it('orders the suggestion through the grid’s save, against the line the dialog showed', async () => {
    const orderId = await newOrder();
    const S2 = P('S2');
    const before = await options(S2);
    expect(before.mainSupplierId).toBe(supplier);
    expect(before.defaultUnitId).toBe(box(S2));
    expect(before.suggestion).toMatchObject({ qty: '10' });
    const offered = before.orders.find((row) => row.orderId === orderId);
    expect(offered).toMatchObject({
      status: 'PREPARING',
      line: null,
      skipReason: null,
      canEdit: true,
    });
    // Ordered: 10 boxes.
    expect(
      (
        await orderLine(S2, {
          orderId,
          productUnitId: box(S2),
          qty: '10',
          previousUnitId: null,
          previousQty: null,
        })
      ).body,
    ).toEqual({ applied: true, conflict: null, refused: null });
    expect((await gridRow(orderId, S2)).line).toMatchObject({ productUnitId: box(S2), qty: '10' });
    // On the way now: nothing more is suggested.
    expect((await options(S2)).suggestion).toMatchObject({ qty: '0', unit: null });
    expect((await options(S2)).orders.find((row) => row.orderId === orderId)?.line).toEqual({
      productUnitId: box(S2),
      qty: '10',
    });
    // A stale dialog (it saw no line) changes nothing and is told what stands.
    expect(
      (
        await orderLine(S2, {
          orderId,
          productUnitId: box(S2),
          qty: '3',
          previousUnitId: null,
          previousQty: null,
        })
      ).body,
    ).toEqual({ applied: false, conflict: { productUnitId: box(S2), qty: '10' }, refused: null });
    // The current line replaced: 4 boxes.
    expect(
      (
        await orderLine(S2, {
          orderId,
          productUnitId: box(S2),
          qty: '4',
          previousUnitId: box(S2),
          previousQty: '10',
        })
      ).body,
    ).toMatchObject({ applied: true });
    expect((await gridRow(orderId, S2)).line).toMatchObject({ qty: '4' });
    // A keeper of another warehouse is refused by the grid's scope rule.
    expect(
      (
        await orderLine(
          S2,
          {
            orderId,
            productUnitId: box(S2),
            qty: '5',
            previousUnitId: box(S2),
            previousQty: '4',
          },
          keeper,
        )
      ).body,
    ).toMatchObject({ applied: false, refused: 'SCOPE' });
    // A quantity of 0 is not «Захиалах».
    await orderLine(
      S2,
      { orderId, productUnitId: box(S2), qty: '0', previousUnitId: box(S2), previousQty: '4' },
      admin,
      422,
    );
  });

  it('locks the line in one order with «Энэ удаа захиалахгүй» until «Буцаах»', async () => {
    const orderId = await newOrder();
    const S4 = P('S4');
    expect(rowOf(await reorder(), S4)).toMatchObject({ status: 'OUT', skip: null });
    const attention = (await reorder()).counts;
    await orderLine(S4, {
      orderId,
      productUnitId: box(S4),
      qty: '2',
      previousUnitId: null,
      previousQty: null,
    });
    // A reason is required.
    await skipLine(
      S4,
      { orderId, reason: '  ', previousUnitId: box(S4), previousQty: '2' },
      admin,
      422,
    );
    // A stale dialog removes nothing.
    expect(
      (
        await skipLine(S4, {
          orderId,
          reason: 'Нөөц хангалттай',
          previousUnitId: null,
          previousQty: null,
        })
      ).body,
    ).toEqual({ applied: false, conflict: { productUnitId: box(S4), qty: '2' }, refused: null });
    expect(
      (
        await skipLine(S4, {
          orderId,
          reason: 'Нөөц хангалттай',
          previousUnitId: box(S4),
          previousQty: '2',
        })
      ).body,
    ).toEqual({ applied: true, conflict: null, refused: null });
    // The line is gone and the cell locked with its reason.
    expect(await gridRow(orderId, S4)).toMatchObject({
      line: null,
      editable: false,
      skipReason: 'Нөөц хангалттай',
    });
    // The grid refuses a quantity above 0 for it; «Захиалах» answers 409.
    const save = (
      await http()
        .put(`/api/v1/purchase-orders/${orderId}/suppliers/${supplier}/lines`)
        .set(bearer(admin))
        .send({
          changes: [
            {
              productId: S4.id,
              productUnitId: box(S4),
              qty: '1',
              previousUnitId: null,
              previousQty: null,
            },
          ],
        })
        .expect(200)
    ).body as { applied: number; refused: { productId: number; reason: string }[] };
    expect(save).toMatchObject({ applied: 0, refused: [{ productId: S4.id, reason: 'SKIPPED' }] });
    const refused = await orderLine(
      S4,
      { orderId, productUnitId: box(S4), qty: '1', previousUnitId: null, previousQty: null },
      admin,
      409,
    );
    expect((refused.body as { code: string }).code).toBe('PO_LINE_SKIPPED');
    // Out of «Анхаарах бараа» while the order is open; shown with its badge in «Бүгд».
    const after = await reorder();
    expect(rowOf(after, S4)).toBeUndefined();
    expect(after.skipped).toBe(1);
    expect(after.counts.OUT).toBe(attention.OUT - 1);
    expect(rowOf(await reorder({ status: 'OUT' }), S4)).toBeUndefined();
    expect(rowOf(await reorder({ status: 'ALL' }), S4)?.skip).toMatchObject({
      orderId,
      supplierId: supplier,
      reason: 'Нөөц хангалттай',
    });
    expect((await options(S4)).orders.find((row) => row.orderId === orderId)?.skipReason).toBe(
      'Нөөц хангалттай',
    );
    // The order's history names it.
    const history = (
      await http()
        .get(`/api/v1/purchase-orders/${orderId}/history`)
        .query({ productId: S4.id })
        .set(bearer(admin))
        .expect(200)
    ).body as { data: { kind: string; to: string | null }[] };
    expect(history.data.map((row) => row.kind)).toEqual(
      expect.arrayContaining(['SKIPPED', 'ORDER_QTY']),
    );
    // Readers may not decide; a reader may not undo either.
    await skipLine(
      S4,
      { orderId, reason: 'Үгүй', previousUnitId: null, previousQty: null },
      office,
      403,
    );
    await http()
      .delete(`/api/v1/procurement/reorder/products/${S4.id}/skip`)
      .query({ orderId })
      .set(bearer(office))
      .expect(403);
    // «Буцаах» by an editor opens the cell again.
    await http()
      .delete(`/api/v1/procurement/reorder/products/${S4.id}/skip`)
      .query({ orderId })
      .set(bearer(manager))
      .expect(204);
    expect(await gridRow(orderId, S4)).toMatchObject({ editable: true, skipReason: null });
    expect(rowOf(await reorder(), S4)).toMatchObject({ status: 'OUT', skip: null });
    await http()
      .delete(`/api/v1/procurement/reorder/products/${S4.id}/skip`)
      .query({ orderId })
      .set(bearer(manager))
      .expect(404);
    expect(
      (
        await orderLine(S4, {
          orderId,
          productUnitId: box(S4),
          qty: '1',
          previousUnitId: null,
          previousQty: null,
        })
      ).body,
    ).toMatchObject({ applied: true });
  });

  it('refuses an archived order and leaves it out of the dialog', async () => {
    const orderId = await newOrder();
    const S3 = P('S3');
    expect((await options(S3)).orders.map((row) => row.orderId)).toContain(orderId);
    await sql.query(`UPDATE purchase_orders SET archived_at = now() WHERE id = $1`, [orderId]);
    expect((await options(S3)).orders.map((row) => row.orderId)).not.toContain(orderId);
    const grid = await http()
      .put(`/api/v1/purchase-orders/${orderId}/suppliers/${supplier}/lines`)
      .set(bearer(admin))
      .send({
        changes: [
          {
            productId: S3.id,
            productUnitId: pcs(S3),
            qty: '1',
            previousUnitId: null,
            previousQty: null,
          },
        ],
      })
      .expect(409);
    expect(grid.body).toMatchObject({ code: 'PO_NOT_EDITABLE', params: { reason: 'ARCHIVED' } });
    await orderLine(
      S3,
      { orderId, productUnitId: pcs(S3), qty: '1', previousUnitId: null, previousQty: null },
      admin,
      409,
    );
    await skipLine(
      S3,
      { orderId, reason: 'Архив', previousUnitId: null, previousQty: null },
      admin,
      409,
    );
    expect((await gridRow(orderId, S3)).editable).toBe(false);
  });

  it('takes a never-ordered product out of the window and lists it with its stock', async () => {
    const S5 = P('S5');
    expect(rowOf(await reorder(), S5)).toMatchObject({ status: 'LOW' });
    await http()
      .put(`/api/v1/procurement/reorder/never/${S5.id}`)
      .set(bearer(office))
      .send({ reason: 'Үйлдвэрлэл зогссон' })
      .expect(403);
    await http()
      .put(`/api/v1/procurement/reorder/never/${S5.id}`)
      .set(bearer(manager))
      .send({ reason: '' })
      .expect(422);
    await http()
      .put(`/api/v1/procurement/reorder/never/${S5.id}`)
      .set(bearer(manager))
      .send({ reason: 'Үйлдвэрлэл зогссон' })
      .expect(204);
    for (const status of ['ATTENTION', 'ALL', 'LOW', 'OK']) {
      expect(rowOf(await reorder({ status }), S5)).toBeUndefined();
    }
    const listed = (await neverList()).find((row) => row.productId === S5.id);
    expect(listed).toMatchObject({
      status: 'ACTIVE',
      reason: 'Үйлдвэрлэл зогссон',
      createdByName: expect.any(String) as string,
      onHand: '5',
      reserved: '0',
      available: '5',
      locations: [{ warehouseId: w1.id, onHand: '5', reserved: '0', available: '5' }],
      canDeactivate: false,
    });
    // Readers see the list.
    await http().get('/api/v1/procurement/reorder/never').set(bearer(office)).expect(200);
    // «Сэргээх»: back in the window.
    await http()
      .delete(`/api/v1/procurement/reorder/never/${S5.id}`)
      .set(bearer(manager))
      .expect(204);
    expect(rowOf(await reorder(), S5)).toMatchObject({ status: 'LOW' });
    expect((await neverList()).some((row) => row.productId === S5.id)).toBe(false);
    await http()
      .delete(`/api/v1/procurement/reorder/never/${S5.id}`)
      .set(bearer(manager))
      .expect(404);
  });

  it('deactivates a never-ordered product only with nothing on hand anywhere', async () => {
    const S5 = P('S5');
    await http()
      .put(`/api/v1/procurement/reorder/never/${S5.id}`)
      .set(bearer(manager))
      .send({ reason: 'Дахиж авахгүй' })
      .expect(204);
    // Stock left: refused, the product stays active.
    const refused = await http()
      .post(`/api/v1/procurement/reorder/never/${S5.id}/deactivate`)
      .set(bearer(admin))
      .expect(409);
    expect(refused.body).toMatchObject({ code: 'PRODUCT_HAS_STOCK', params: { onHand: '5' } });
    // Without the catalog's right: refused whatever the stock.
    await http()
      .post(`/api/v1/procurement/reorder/never/${S5.id}/deactivate`)
      .set(bearer(manager))
      .expect(403);
    await http()
      .post(`/api/v1/procurement/reorder/never/${S5.id}/deactivate`)
      .set(bearer(office))
      .expect(403);
    // The last 5 written off: 0 everywhere, so it may be deactivated.
    await adjust(w1.id, bins.W1 ?? 0, S5, '5', 'SHORTAGE');
    expect((await neverList()).find((row) => row.productId === S5.id)).toMatchObject({
      onHand: '0',
      canDeactivate: true,
    });
    await http()
      .post(`/api/v1/procurement/reorder/never/${S5.id}/deactivate`)
      .set(bearer(admin))
      .expect(204);
    const product = await catalogApi(app, admin).get(S5.id);
    expect(product.status).toBe('INACTIVE');
    expect((await neverList()).find((row) => row.productId === S5.id)).toMatchObject({
      status: 'INACTIVE',
      canDeactivate: false,
    });
    // A product not on the list is not deactivated here.
    await http()
      .post(`/api/v1/procurement/reorder/never/${P('S3').id}/deactivate`)
      .set(bearer(admin))
      .expect(404);
  });

  it('sees the stock of a posting that commits while the deactivation waits for it', async () => {
    const S6 = P('S6');
    await http()
      .put(`/api/v1/procurement/reorder/never/${S6.id}`)
      .set(bearer(manager))
      .send({ reason: 'Уралдаан' })
      .expect(204);
    // A posting of 5 is open (its first balance row and ledger row hold the product) …
    const posting = await heldPosting(S6, 5);
    await posting.posted;
    expect(await onHandIn(w1.id, S6)).toBe('0');
    // … so the deactivation waits for the product row,
    const deactivation = http()
      .post(`/api/v1/procurement/reorder/never/${S6.id}/deactivate`)
      .set(bearer(admin))
      .then((response) => response);
    await untilWaiting();
    // and once the posting commits it sees the 5 and refuses.
    posting.commit();
    await posting.done;
    const refused = await deactivation;
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'PRODUCT_HAS_STOCK', params: { onHand: '5' } });
    expect((await catalogApi(app, admin).get(S6.id)).status).toBe('ACTIVE');
    expect(await onHandIn(w1.id, S6)).toBe('5');
  });

  it('makes a posting that comes during the deactivation wait until the product is inactive', async () => {
    const S7 = P('S7');
    await http()
      .put(`/api/v1/procurement/reorder/never/${S7.id}`)
      .set(bearer(manager))
      .send({ reason: 'Уралдаан' })
      .expect(204);
    // The deactivation is held after it locked the product, just before it reads the balances.
    const stock = app.get(StockQueryService);
    const read = stock.balancesOf.bind(stock);
    let reached!: () => void;
    const atCheck = new Promise<void>((resolve) => (reached = resolve));
    let resume!: () => void;
    const held = new Promise<void>((resolve) => (resume = resolve));
    const spy = jest.spyOn(stock, 'balancesOf').mockImplementationOnce(async (ids) => {
      reached();
      await held;
      return read(ids);
    });
    try {
      const deactivation = http()
        .post(`/api/v1/procurement/reorder/never/${S7.id}/deactivate`)
        .set(bearer(admin))
        .then((response) => response);
      await atCheck;
      // A posting of 3 onto the existing balance row locks that row, then waits for the product
      // at its ledger insert: no deadlock, as the deactivation holds no balance row.
      const posting = await heldPosting(S7, 3);
      await posting.begun;
      await untilWaiting();
      posting.commit();
      // The check sees 0 (the posting has not committed), the product becomes INACTIVE …
      resume();
      expect((await deactivation).status).toBe(204);
      // … and only then does the posting commit, onto the INACTIVE product (ADR-0258 #5).
      await posting.done;
    } finally {
      spy.mockRestore();
    }
    expect((await catalogApi(app, admin).get(S7.id)).status).toBe('INACTIVE');
    expect(await onHandIn(w1.id, S7)).toBe('3');
    expect((await neverList()).find((row) => row.productId === S7.id)).toMatchObject({
      status: 'INACTIVE',
      onHand: '3',
      canDeactivate: false,
    });
  });

  it('keeps the dialogs and decisions behind the orders rights', async () => {
    const S1 = P('S1');
    await http()
      .get(`/api/v1/procurement/reorder/products/${S1.id}/orders`)
      .set(bearer(office))
      .expect(200);
    const cashier = (await login(app, await seedUser(app, { roles: ['POS_CASHIER'] }))).accessToken;
    await http()
      .get(`/api/v1/procurement/reorder/products/${S1.id}/orders`)
      .set(bearer(cashier))
      .expect(403);
    await http().get('/api/v1/procurement/reorder/never').set(bearer(cashier)).expect(403);
    // A keeper sees the order but may not edit a product homed in another warehouse.
    const orderId = await newOrder();
    expect((await options(S1, keeper)).orders.find((row) => row.orderId === orderId)).toMatchObject(
      { canEdit: false },
    );
    expect(
      (
        await skipLine(
          S1,
          { orderId, reason: 'Үгүй', previousUnitId: null, previousQty: null },
          keeper,
        )
      ).body,
    ).toMatchObject({ applied: false, refused: 'SCOPE' });
  });
});
