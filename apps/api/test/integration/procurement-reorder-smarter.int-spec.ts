import { randomInt } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { addDays, businessDate } from '@tugeel/shared/time';
import type { Client } from 'pg';
import request from 'supertest';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import {
  expectReconciled,
  inventoryApi,
  shiftLayers,
  type WarehouseJson,
} from '../harness/inventory';
import { partnersApi } from '../harness/partners';

interface RowJson {
  productId: number;
  sku: string;
  available: string;
  onTheWay: string;
  monthlySales: string;
  daysLeft: string | null;
  daysWithIncoming: string | null;
  status: 'OUT' | 'LOW' | 'OK';
  mainSupplierId: number | null;
  suggestion: { target: string; targetDays: number; overMax: boolean; qty: string };
  rate: { days: string; stockedDays: number; trend: string; season: string; factor: string };
}
interface AlertsJson {
  counts: Record<string, number>;
  out: { productId: number }[];
  noSupplier: { productId: number }[];
}
interface BulkJson {
  items: { productId: number; unitPrice: string | null }[];
  money: { plan: string | null; planLeft: string | null; minOrder: string | null } | null;
}

/**
 * The smarter reorder window (ADR-0266): sales over the days in stock, the recent weeks' trend
 * and last year's season; what is on the way lifts «Дуусаж буй» and «Дууссан бараа»; the
 * maximum no longer caps a selling product; a product without a main supplier is alerted; a
 * supplier's smallest order and the plan's money beside the bulk add. Synthetic ledger rows with
 * their caches (test data only; the ledger is append-only for everyone).
 */
describe('the smarter reorder window', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let office: string;
  let w1: WarehouseJson;
  let bin: number;
  let category: number;
  let supplier: number;
  const p: Record<string, ProductJson> = {};
  const http = () => request(app.getHttpServer());
  const today = businessDate();
  const month = today.slice(0, 7);
  const lastYearTo = addDays(addDays(today, -1), -365);

  const P = (key: string) => {
    const product = p[key];
    if (!product) throw new Error(`no product ${key}`);
    return product;
  };
  const pcs = (product: ProductJson) => unitOf(product, 'PCS').id;
  const reorder = async (query: Record<string, string | number> = {}) =>
    (
      await http()
        .get('/api/v1/procurement/reorder')
        .query({ categoryId: category, status: 'ALL', ...query })
        .set(bearer(admin))
        .expect(200)
    ).body as { data: RowJson[] };
  const row = async (product: ProductJson) => {
    const found = (await reorder()).data.find((candidate) => candidate.productId === product.id);
    if (!found) throw new Error(`no row of ${product.sku}`);
    return found;
  };
  const alerts = async () =>
    (
      await http()
        .get('/api/v1/procurement/reorder/alerts')
        .query({ categoryId: category })
        .set(bearer(admin))
        .expect(200)
    ).body as AlertsJson;
  /** Today's stock through the api, so that the bin and balance rows exist. */
  const adjust = async (product: ProductJson, qty: string) => {
    const created = await http()
      .post('/api/v1/adjustments')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        warehouseId: w1.id,
        reason: 'SURPLUS',
        lines: [{ productUnitId: pcs(product), enteredQty: qty, binId: bin, unitCost: '1000' }],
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
  /** A past movement with its caches (test data only). */
  const moved = async (
    day: string,
    product: ProductJson,
    qty: number,
    movement: 'DELIVERY_ISSUE' | 'ADJUSTMENT' = 'DELIVERY_ISSUE',
  ) => {
    await sql.query(
      `INSERT INTO stock_ledger (posted_at, effective_date, warehouse_id, bin_id, product_id, qty_base,
         unit_cost, movement_type, doc_type, doc_id, doc_line_id, leg, entered_qty, product_unit_id, factor_snapshot)
       VALUES (now(), $1::date, $2, $3, $4, $5, 1000, $6, 'SO', $7, $8, 1, $9, $10, 1)`,
      [
        day,
        w1.id,
        bin,
        product.id,
        qty,
        movement,
        randomInt(1, 2 ** 31),
        randomInt(1, 2 ** 31),
        Math.abs(qty),
        pcs(product),
      ],
    );
    await sql.query(
      `UPDATE bin_stock SET on_hand = on_hand + $3 WHERE bin_id = $1 AND product_id = $2`,
      [bin, product.id, qty],
    );
    await sql.query(
      `UPDATE warehouse_stock SET on_hand = on_hand + $3, sellable_on_hand = sellable_on_hand + $3
        WHERE warehouse_id = $1 AND product_id = $2`,
      [w1.id, product.id, qty],
    );
    await shiftLayers(sql, w1.id, product.id, qty);
  };
  /** Stock through the whole sales window: in long before it, out again today. */
  const inStockAllWindow = async (product: ProductJson) => {
    await moved(addDays(today, -400), product, 1000, 'ADJUSTMENT');
    await moved(today, product, -1000, 'ADJUSTMENT');
  };

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    office = (await login(app, await seedUser(app, { roles: ['OFFICE'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    w1 = await inventory.warehouse('RXW1');
    bin = (await inventory.bin(w1.id, 'A-01-01')).id;
    supplier = (await partnersApi(app, admin).supplier({ name: 'Ухаалаг нийлүүлэгч' })).id;
    const catalog = catalogApi(app, admin);
    category = await catalog.category('Ухаалаг захиалга');
    const base = await catalog.uomId('PCS');
    const make = async (key: string, sku: string, name: string, withSupplier = true) => {
      p[key] = await catalog.product({ sku, name, categoryId: category, baseUomId: base });
      await inventory.homeShelf(P(key).id, w1.id, bin);
      if (withSupplier) {
        await http()
          .post('/api/v1/product-suppliers')
          .set(bearer(admin))
          .send({ productId: P(key).id, supplierId: supplier })
          .expect(201);
      }
      await adjust(P(key), '1');
    };
    // HALF: in stock only the last 45 days (100 in), 45 sold forty days ago: 45 days divide.
    await make('HALF', '9541', 'Ухаалаг 01 хагас');
    await moved(addDays(today, -45), P('HALF'), 100, 'ADJUSTMENT');
    await moved(addDays(today, -40), P('HALF'), -45);
    // COMING: in stock all window, 30 sold ten days ago, 1 left: running low until ordered.
    await make('COMING', '9542', 'Ухаалаг 02 замд');
    await inStockAllWindow(P('COMING'));
    await moved(addDays(today, -11), P('COMING'), 30, 'ADJUSTMENT');
    await moved(addDays(today, -10), P('COMING'), -30);
    // GONE: sold out after selling, then ordered.
    await make('GONE', '9543', 'Ухаалаг 03 дууссан замд');
    await inStockAllWindow(P('GONE'));
    await moved(addDays(today, -41), P('GONE'), 1, 'ADJUSTMENT');
    await moved(addDays(today, -40), P('GONE'), -1);
    await moved(today, P('GONE'), -1, 'ADJUSTMENT');
    // MAXED: a maximum of 10 but 5 a day of sales: the sales win.
    await make('MAXED', '9544', 'Ухаалаг 04 дээд');
    await inStockAllWindow(P('MAXED'));
    await moved(addDays(today, -40), P('MAXED'), 900, 'ADJUSTMENT');
    await moved(addDays(today, -40), P('MAXED'), -900);
    await http()
      .put('/api/v1/product-locations')
      .set(bearer(admin))
      .send({ warehouseId: w1.id, productId: P('MAXED').id, maxQty: '10' })
      .expect(200);
    // NOSUP: sold out after selling, no main supplier.
    await make('NOSUP', '9545', 'Ухаалаг 05 нийлүүлэгчгүй', false);
    await inStockAllWindow(P('NOSUP'));
    await moved(addDays(today, -40), P('NOSUP'), -1);
    // SEASON: 90 sold in last year's window, 90 in the 30 days after it: three times the pace.
    await make('SEASON', '9546', 'Ухаалаг 06 улирал');
    await inStockAllWindow(P('SEASON'));
    await moved(addDays(lastYearTo, -46), P('SEASON'), 180, 'ADJUSTMENT');
    await moved(addDays(lastYearTo, -45), P('SEASON'), -90);
    await moved(addDays(lastYearTo, 10), P('SEASON'), -90);
    await moved(addDays(today, -40), P('SEASON'), 90, 'ADJUSTMENT');
    await moved(addDays(today, -40), P('SEASON'), -90);
  });
  afterAll(async () => {
    await expectReconciled(app);
    await sql.end();
    await app.close();
  });

  it('divides the sales by the days in stock, with the recent weeks’ trend', async () => {
    const half = await row(P('HALF'));
    // 45 ÷ 45 days, halved by the trend (nothing sold in the last four weeks): 0.5 a day.
    expect(half.rate).toMatchObject({ days: '45', stockedDays: 45, trend: '0.5', season: '1' });
    expect(half.monthlySales).toBe('15');
    // Sold within the last four weeks: the trend lifts it (half its weight on 30 ÷ 28 a day).
    const coming = await row(P('COMING'));
    expect(coming.rate.stockedDays).toBe(90);
    expect(Number.parseFloat(coming.rate.trend)).toBeGreaterThan(2);
  });

  it('reads last year’s season', async () => {
    const season = await row(P('SEASON'));
    expect(season.rate).toMatchObject({ season: '3', trend: '0.5', factor: '1.5' });
    // 90 ÷ 90 days × 1.5 × 30.
    expect(season.monthlySales).toBe('45');
  });

  it('counts what is on the way: an ordered product is no longer running low', async () => {
    const before = await row(P('COMING'));
    expect(before).toMatchObject({ available: '1', status: 'LOW', onTheWay: '0' });
    const gone = await row(P('GONE'));
    expect(gone.status).toBe('OUT');
    expect((await alerts()).out.map((item) => item.productId)).toContain(P('GONE').id);

    const orderId = (
      (
        await http()
          .post('/api/v1/purchase-orders')
          .set(bearer(admin))
          .set(idempotency())
          .send({ supplierIds: [supplier] })
          .expect(201)
      ).body as { id: number }
    ).id;
    await http()
      .put(`/api/v1/purchase-orders/${orderId}/suppliers/${supplier}/lines`)
      .set(bearer(admin))
      .send({
        changes: ['COMING', 'GONE'].map((key) => ({
          productId: P(key).id,
          productUnitId: pcs(P(key)),
          qty: '100',
          previousUnitId: null,
          previousQty: null,
        })),
      })
      .expect(200);
    const after = await row(P('COMING'));
    expect(after).toMatchObject({ onTheWay: '100', status: 'OK' });
    expect(Number.parseFloat(after.daysWithIncoming ?? '0')).toBeGreaterThan(
      Number.parseFloat(after.daysLeft ?? '0'),
    );
    // Sold out stays «Дууссан» until it arrives, but «Дууссан бараа» leaves it to the order.
    expect((await row(P('GONE'))).status).toBe('OUT');
    expect((await alerts()).out.map((item) => item.productId)).not.toContain(P('GONE').id);
  });

  it('suggests the sales above a too low maximum and says so', async () => {
    const maxed = await row(P('MAXED'));
    // 900 ÷ 90 days × 0.5 (no recent sales) = 5 a day × 27 days.
    expect(maxed.suggestion).toMatchObject({ target: '135', targetDays: 27, overMax: true });
  });

  it('alerts a product to order without a main supplier', async () => {
    const found = await alerts();
    expect(found.noSupplier.map((item) => item.productId)).toEqual([P('NOSUP').id]);
    expect(found.counts.NO_SUPPLIER).toBe(1);
    expect((await row(P('NOSUP'))).mainSupplierId).toBeNull();
    const filtered = (await reorder({ alert: 'NO_SUPPLIER' })).data.map((item) => item.sku);
    expect(filtered).toEqual(['9545']);
  });

  it('keeps the supplier’s smallest order and shows the plan’s money beside the bulk add', async () => {
    const setMin = (token: string, amount: string | null, status = 200) =>
      http()
        .put(`/api/v1/procurement/plans/suppliers/${supplier}/min-order`)
        .set(bearer(token))
        .send({ amount })
        .expect(status);
    await setMin(office, '100000', 403);
    expect((await setMin(admin, '100000')).body).toEqual({
      supplierId: supplier,
      minOrder: '100000.00',
    });
    await http()
      .put(`/api/v1/procurement/plans/${month}/suppliers/${supplier}`)
      .set(bearer(admin))
      .send({ amount: '500000' })
      .expect(200);
    const plan = (
      await http()
        .get('/api/v1/procurement/plans')
        .query({ month, supplierId: supplier })
        .set(bearer(admin))
        .expect(200)
    ).body as { rows: { supplierId: number; minOrder: string | null }[] };
    expect(plan.rows[0]).toMatchObject({ supplierId: supplier, minOrder: '100000.00' });

    const bulk = (
      await http()
        .get(`/api/v1/procurement/reorder/suppliers/${supplier}/bulk`)
        .set(bearer(admin))
        .expect(200)
    ).body as BulkJson;
    expect(bulk.money).toMatchObject({ plan: '500000.00', minOrder: '100000.00' });
    // No receipt of these products yet: no last price.
    expect(bulk.items.every((item) => item.unitPrice === null)).toBe(true);

    const audit = await sql.query<{ action: string }>(
      `SELECT action FROM audit_log WHERE entity = 'supplier_order_rules' AND entity_id = $1`,
      [String(supplier)],
    );
    expect(audit.rows.map((item) => item.action)).toEqual(['CREATE']);
    expect((await setMin(admin, null)).body).toEqual({ supplierId: supplier, minOrder: null });
  });
});
