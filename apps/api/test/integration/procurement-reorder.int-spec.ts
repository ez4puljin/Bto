import { randomInt } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Decimal } from '@tugeel/shared/money';
import { addDays, businessDate } from '@tugeel/shared/time';
import type { Client } from 'pg';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { inTransaction } from '../../src/common/db/transaction';
import { ReservationService } from '../../src/modules/inventory';
import {
  dailyOf,
  salesRateOf,
} from '../../src/modules/procurement/services/reorder-control.service';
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

interface FiguresJson {
  onHand: string;
  reserved: string;
  available: string;
  onTheWay: string;
  minQty: string | null;
  monthlySales: string;
  daysLeft: string | null;
  status: 'OUT' | 'LOW' | 'OK';
}
interface RowJson extends FiguresJson {
  productId: number;
  sku: string;
  name: string;
  baseUnitName: string;
  homeWarehouseId: number | null;
  mainSupplierId: number | null;
  mainSupplierName: string | null;
  locations: (FiguresJson & { warehouseId: number })[];
}
interface PageJson {
  data: RowJson[];
  nextCursor: string | null;
  total: number;
  counts: { OUT: number; LOW: number; OK: number };
  locations: { id: number; code: string; name: string; kind: string }[];
  salesFrom: string;
  salesTo: string;
  salesDays: number;
  attentionDays: number;
  refreshedAt: string;
}

/**
 * «Захиалах барааны хяналт» (ADR-0257): the reorder window over every location, one location or
 * the supermarket's; on hand, reserved, available, on the way (open purchase orders to the home),
 * the minimum and the forecast sales of the last 90 days up to yesterday (ADR-0266: wholesale
 * deliveries, the tills' sales less their returns, over the days in stock, the recent four weeks
 * weighed in); the status rule with its 12 days of cover; the order and the pages. Synthetic data
 * only: the past sales are ledger rows written with their caches, as the pos module's posting
 * leaves them; every product with sales had stock through the whole window.
 */
describe('the reorder control window', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let cashier: string;
  let w1: WarehouseJson;
  let w2: WarehouseJson;
  let store: WarehouseJson;
  let category: number;
  let supplierA: number;
  let supplierB: number;
  const bins: Record<string, number> = {};
  // P1 out after selling; P2 below its minimum; P3 under 12 days of cover; P4 normal; P5 all of it
  // reserved; P6 short at the supermarket only.
  const p: Record<string, ProductJson> = {};
  const http = () => request(app.getHttpServer());
  const today = businessDate();
  const salesTo = addDays(today, -1);
  const salesFrom = addDays(salesTo, -89);
  const salesDays = 90;
  // Within the recent four weeks, earlier in the window, and before it.
  const lastMonth = addDays(today, -10);
  const twoMonthsAgo = addDays(today, -50);
  const fourMonthsAgo = addDays(today, -120);
  const longAgo = addDays(today, -200);

  const pcs = (product: ProductJson) => unitOf(product, 'PCS').id;
  const reorder = async (query: Record<string, string | number | boolean>, token = admin) =>
    (
      await http()
        .get('/api/v1/procurement/reorder')
        .query({ categoryId: category, ...query })
        .set(bearer(token))
        .expect(200)
    ).body as PageJson;
  const rowOf = (page: PageJson, product: ProductJson) => {
    const row = page.data.find((candidate) => candidate.productId === product.id);
    if (!row) throw new Error(`no row of ${product.sku}`);
    return row;
  };
  /** The rate of a product in stock all window, `recent` of its `total` sold in the last weeks. */
  const rateOf = (total: string, recent: string) =>
    salesRateOf({
      sales: new Decimal(total),
      stockedDays: salesDays,
      recentSales: new Decimal(recent),
      recentStockedDays: 28,
      lastYearSales: new Decimal(0),
      lastYearAhead: new Decimal(0),
    });
  /** `sales` of a location at the rate of a product that sold `total`, `recent` of it lately. */
  const monthly = (sales: string, total: string, recent = total) =>
    dailyOf(new Decimal(sales), rateOf(total, recent)).times(30).toDecimalPlaces(3).toFixed();
  const cover = (available: string, sales: string, total = sales, recent = total) =>
    new Decimal(available)
      .div(dailyOf(new Decimal(sales), rateOf(total, recent)))
      .toDecimalPlaces(1, Decimal.ROUND_DOWN);

  const stock = async (warehouseId: number, bin: number, product: ProductJson, qty: string) => {
    const created = await http()
      .post('/api/v1/adjustments')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        warehouseId,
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
  /** A past movement with its caches (test data only; the ledger is append-only for everyone). */
  const moved = async (
    on: string,
    warehouseId: number,
    bin: number,
    product: ProductJson,
    qty: number,
    movement: 'DELIVERY_ISSUE' | 'POS_SALE' | 'RETURN_IN' | 'TRANSFER_OUT' | 'ADJUSTMENT',
    docType: 'SO' | 'POS' | 'TR',
    docId = randomInt(1, 2 ** 31),
  ) => {
    await sql.query(
      `INSERT INTO stock_ledger (posted_at, effective_date, warehouse_id, bin_id, product_id, qty_base,
         unit_cost, movement_type, doc_type, doc_id, doc_line_id, leg, entered_qty, product_unit_id, factor_snapshot)
       VALUES (now(), $1::date, $2, $3, $4, $5, 1000, $6, $7, $8, $9, 1, $10, $11, 1)`,
      [
        on,
        warehouseId,
        bin,
        product.id,
        qty,
        movement,
        docType,
        docId,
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
      [warehouseId, product.id, qty],
    );
    await shiftLayers(sql, warehouseId, product.id, qty);
  };
  /** Stock through the whole window: in long before it, out again today (after the window). */
  const inStockAllWindow = async (warehouseId: number, bin: number, product: ProductJson) => {
    await moved(longAgo, warehouseId, bin, product, 1000, 'ADJUSTMENT', 'SO');
    await moved(today, warehouseId, bin, product, -1000, 'ADJUSTMENT', 'SO');
  };
  const minimum = (warehouseId: number, product: ProductJson, minQty: string) =>
    http()
      .put('/api/v1/product-locations')
      .set(bearer(admin))
      .send({ warehouseId, productId: product.id, minQty })
      .expect(200);
  const move = (orderId: number, supplierId: number, to: string) =>
    http()
      .post(`/api/v1/purchase-orders/${orderId}/suppliers/${supplierId}/status`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ to })
      .expect(200);

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    cashier = (await login(app, await seedUser(app, { roles: ['POS_CASHIER'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    w1 = await inventory.warehouse('RCW1');
    w2 = await inventory.warehouse('RCW2');
    store = await inventory.warehouse('RCS1', 'STORE');
    bins.W1 = (await inventory.bin(w1.id, 'A-01-01')).id;
    bins.W2 = (await inventory.bin(w2.id, 'A-01-01')).id;
    bins.FLOOR = (await inventory.systemBin(store.id, 'SALESFLOOR')).id;
    const partners = partnersApi(app, admin);
    supplierA = (await partners.supplier({ name: 'Хяналтын нийлүүлэгч А' })).id;
    supplierB = (await partners.supplier({ name: 'Хяналтын нийлүүлэгч Б' })).id;
    const catalog = catalogApi(app, admin);
    category = await catalog.category('Захиалгын хяналт');
    const base = await catalog.uomId('PCS');
    const box = await catalog.uomId('BOX');
    const make = (key: string, sku: string, name: string) =>
      catalog
        .product({
          sku,
          name,
          categoryId: category,
          baseUomId: base,
          units: [{ uomId: box, factorToBase: '12' }],
        })
        .then((product) => {
          p[key] = product;
        });
    await make('P1', '9571', 'Хяналт 01 дууссан');
    await make('P2', '9572', 'Хяналт 02 доод хэмжээ');
    await make('P3', '9573', 'Хяналт 03 хоног');
    await make('P4', '9574', 'Хяналт 04 хэвийн');
    await make('P5', '9575', 'Хяналт 05 бэлдэж буй');
    await make('P6', '9576', 'Хяналт 06 супермаркет');
    const all = Object.values(p);
    for (const product of all) {
      const home = product === p.P4 || product === p.P5 ? w2 : w1;
      await inventory.homeShelf(product.id, home.id, home === w1 ? bins.W1 : bins.W2);
      await http()
        .post('/api/v1/product-suppliers')
        .set(bearer(admin))
        .send({ productId: product.id, supplierId: product === p.P4 ? supplierB : supplierA })
        .expect(201);
    }
    const P = (key: string) => p[key] as ProductJson;
    // P1: 100 in, 90 sold within the window and 10 before it → nothing left.
    await stock(w1.id, bins.W1, P('P1'), '100');
    await inStockAllWindow(w1.id, bins.W1, P('P1'));
    await moved(lastMonth, w1.id, bins.W1, P('P1'), -60, 'DELIVERY_ISSUE', 'SO');
    await moved(twoMonthsAgo, w1.id, bins.W1, P('P1'), -30, 'DELIVERY_ISSUE', 'SO');
    await moved(fourMonthsAgo, w1.id, bins.W1, P('P1'), -10, 'DELIVERY_ISSUE', 'SO');
    // P2: 40 on hand against a minimum of 50, no sales.
    await stock(w1.id, bins.W1, P('P2'), '40');
    await minimum(w1.id, P('P2'), '50');
    // P3: 200 in, 180 sold → 20 left, two a day: about ten days.
    await stock(w1.id, bins.W1, P('P3'), '200');
    await inStockAllWindow(w1.id, bins.W1, P('P3'));
    await moved(lastMonth, w1.id, bins.W1, P('P3'), -180, 'DELIVERY_ISSUE', 'SO');
    // P4: 130 in, 30 sold → 100 left: about 300 days.
    await stock(w2.id, bins.W2, P('P4'), '130');
    await inStockAllWindow(w2.id, bins.W2, P('P4'));
    await moved(lastMonth, w2.id, bins.W2, P('P4'), -30, 'DELIVERY_ISSUE', 'SO');
    // P5: 10 on hand, all of it reserved by a submitted order; a minimum of 5.
    await stock(w2.id, bins.W2, P('P5'), '10');
    await minimum(w2.id, P('P5'), '5');
    await inTransaction(app.get<Db>(DB), (tx) =>
      app.get(ReservationService).reserveInTx(tx, {
        docType: 'SO',
        docId: randomInt(1, 2 ** 31),
        lines: [
          {
            lineId: randomInt(1, 2 ** 31),
            warehouseId: w2.id,
            productId: P('P5').id,
            qtyBase: new Decimal(10),
          },
        ],
      }),
    );
    // P6: 500 at its wholesale home; at the supermarket 59 in, 6 back over the till, 60 sold → 5.
    await stock(w1.id, bins.W1, P('P6'), '500');
    await inStockAllWindow(w1.id, bins.W1, P('P6'));
    await stock(store.id, bins.FLOOR, P('P6'), '59');
    await moved(lastMonth, store.id, bins.FLOOR, P('P6'), 6, 'RETURN_IN', 'POS');
    await moved(lastMonth, store.id, bins.FLOOR, P('P6'), -60, 'POS_SALE', 'POS');
  });
  afterAll(async () => {
    await expectReconciled(app);
    await sql.end();
    await app.close();
  });

  it('refuses a user without the orders right and a location outside the window', async () => {
    await http().get('/api/v1/procurement/reorder').set(bearer(cashier)).expect(403);
    const transit = (
      await sql.query<{ id: string }>(`SELECT id::text FROM warehouses WHERE kind = 'TRANSIT'`)
    ).rows[0]?.id;
    await http()
      .get('/api/v1/procurement/reorder')
      .query({ warehouseId: transit })
      .set(bearer(admin))
      .expect(422);
  });

  it('lists what needs attention over every location, out of stock first', async () => {
    const page = await reorder({});
    expect(page.salesFrom).toBe(salesFrom);
    expect(page.salesTo).toBe(salesTo);
    expect(page.salesDays).toBe(salesDays);
    expect(page.attentionDays).toBe(12);
    expect(page.locations.map((row) => row.id)).toEqual(
      expect.arrayContaining([w1.id, w2.id, store.id]),
    );
    // Out first by name; then running low by days of cover (P2 has no sales, so it comes last).
    expect(page.data.map((row) => row.sku)).toEqual(['9571', '9575', '9573', '9572']);
    expect(page.counts).toEqual({ OUT: 2, LOW: 2, OK: 2 });
    expect(page.total).toBe(4);
    expect(rowOf(page, p.P1 as ProductJson)).toMatchObject({
      onHand: '0',
      reserved: '0',
      available: '0',
      onTheWay: '0',
      minQty: null,
      monthlySales: monthly('90', '90', '60'),
      daysLeft: '0.0',
      status: 'OUT',
      baseUnitName: expect.any(String) as string,
      homeWarehouseId: w1.id,
      mainSupplierId: supplierA,
      mainSupplierName: 'Хяналтын нийлүүлэгч А',
    });
    expect(rowOf(page, p.P5 as ProductJson)).toMatchObject({
      onHand: '10',
      reserved: '10',
      available: '0',
      minQty: '5',
      monthlySales: '0',
      daysLeft: null,
      status: 'OUT',
    });
    expect(rowOf(page, p.P3 as ProductJson)).toMatchObject({
      onHand: '20',
      available: '20',
      monthlySales: monthly('180', '180'),
      daysLeft: cover('20', '180').toFixed(1),
      status: 'LOW',
    });
    expect(rowOf(page, p.P2 as ProductJson)).toMatchObject({
      onHand: '40',
      available: '40',
      minQty: '50',
      daysLeft: null,
      status: 'LOW',
    });
    // «Бүгд»: the normal ones after them, by name; P6's supermarket shortage is lost in the whole.
    const all = await reorder({ status: 'ALL' });
    expect(all.data.map((row) => row.sku)).toEqual([
      '9571',
      '9575',
      '9573',
      '9572',
      '9574',
      '9576',
    ]);
    const p6 = rowOf(all, p.P6 as ProductJson);
    expect(p6).toMatchObject({
      onHand: '505',
      available: '505',
      monthlySales: monthly('54', '54'),
      status: 'OK',
    });
    // The breakdown: one line per location where the product has anything, by location code.
    expect(p6.locations).toEqual([
      expect.objectContaining({
        warehouseId: store.id,
        onHand: '5',
        available: '5',
        monthlySales: monthly('54', '54'),
        daysLeft: cover('5', '54').toFixed(1),
        status: 'LOW',
      }),
      expect.objectContaining({
        warehouseId: w1.id,
        onHand: '500',
        monthlySales: '0',
        daysLeft: null,
        status: 'OK',
      }),
    ]);
    expect((await reorder({ status: 'OUT' })).data.map((row) => row.sku)).toEqual(['9571', '9575']);
    expect((await reorder({ status: 'OK' })).data.map((row) => row.sku)).toEqual(['9574', '9576']);
    // The main supplier and the search narrow the same window.
    expect((await reorder({ status: 'ALL', supplierId: supplierB })).data).toEqual([
      expect.objectContaining({ sku: '9574', mainSupplierName: 'Хяналтын нийлүүлэгч Б' }),
    ]);
    expect((await reorder({ status: 'ALL', q: '9573' })).data.map((row) => row.sku)).toEqual([
      '9573',
    ]);
  });

  it('counts one location, or the supermarket alone', async () => {
    const second = await reorder({ warehouseId: w2.id, status: 'ALL' });
    expect(second.locations.map((row) => row.id)).toEqual([w2.id]);
    expect(second.data.map((row) => row.sku)).toEqual(['9575', '9574']);
    expect(second.data.every((row) => row.locations.length === 0)).toBe(true);
    expect(second.counts).toEqual({ OUT: 1, LOW: 0, OK: 1 });

    const first = await reorder({ warehouseId: w1.id, status: 'ALL' });
    expect(rowOf(first, p.P6 as ProductJson)).toMatchObject({ onHand: '500', status: 'OK' });

    const stores = await reorder({ storesOnly: true });
    expect(stores.locations.every((row) => row.kind === 'STORE')).toBe(true);
    expect(stores.locations.map((row) => row.id)).toContain(store.id);
    expect(stores.data.map((row) => row.sku)).toEqual(['9576']);
    expect(rowOf(stores, p.P6 as ProductJson)).toMatchObject({
      onHand: '5',
      available: '5',
      monthlySales: monthly('54', '54'),
      daysLeft: cover('5', '54').toFixed(1),
      status: 'LOW',
    });
    const one = await reorder({ warehouseId: store.id, status: 'ALL' });
    expect(one.data.map((row) => row.sku)).toEqual(['9576']);
    // A wholesale location is not the supermarket's.
    await http()
      .get('/api/v1/procurement/reorder')
      .query({ warehouseId: w1.id, storesOnly: true })
      .set(bearer(admin))
      .expect(422);
  });

  it('adds the open purchase orders to the home as on the way', async () => {
    const P2 = p.P2 as ProductJson;
    const created = (
      await http()
        .post('/api/v1/purchase-orders')
        .set(bearer(admin))
        .set(idempotency())
        .send({ supplierIds: [supplierA] })
        .expect(201)
    ).body as { id: number };
    await http()
      .put(`/api/v1/purchase-orders/${created.id}/suppliers/${supplierA}/lines`)
      .set(bearer(admin))
      .send({
        changes: [
          {
            productId: P2.id,
            productUnitId: unitOf(P2, 'BOX').id,
            qty: '2',
            previousUnitId: null,
            previousQty: null,
          },
        ],
      })
      .expect(200);
    const p2 = async (query: Record<string, string | number | boolean> = {}) =>
      rowOf(await reorder({ status: 'ALL', ...query }), P2);
    // «Бэлдэж»: 2 boxes of 12 on the way; 40 + 24 is no longer below 50.
    expect(await p2()).toMatchObject({ onTheWay: '24', status: 'OK' });
    expect(await p2({ warehouseId: w1.id })).toMatchObject({ onTheWay: '24', status: 'OK' });
    await move(created.id, supplierA, 'SENT');
    expect(await p2()).toMatchObject({ onTheWay: '24' });
    // «Ачигдаж байна» with one box shipped: the shipped quantity counts.
    await move(created.id, supplierA, 'SHIPPING');
    await http()
      .put(`/api/v1/purchase-orders/${created.id}/suppliers/${supplierA}/lines`)
      .set(bearer(admin))
      .send({
        changes: [
          {
            productId: P2.id,
            field: 'SHIPPED',
            productUnitId: null,
            qty: '1',
            previousUnitId: null,
            previousQty: null,
          },
        ],
      })
      .expect(200);
    expect(await p2()).toMatchObject({ onTheWay: '12', status: 'OK' });
    await move(created.id, supplierA, 'IN_TRANSIT');
    expect(await p2()).toMatchObject({ onTheWay: '12', status: 'OK' });
    // An archived order brings nothing (test data: only an empty or received order is archived).
    const other = (
      await http()
        .post('/api/v1/purchase-orders')
        .set(bearer(admin))
        .set(idempotency())
        .send({ supplierIds: [supplierA] })
        .expect(201)
    ).body as { id: number };
    await http()
      .put(`/api/v1/purchase-orders/${other.id}/suppliers/${supplierA}/lines`)
      .set(bearer(admin))
      .send({
        changes: [
          {
            productId: P2.id,
            productUnitId: unitOf(P2, 'PCS').id,
            qty: '5',
            previousUnitId: null,
            previousQty: null,
          },
        ],
      })
      .expect(200);
    expect(await p2()).toMatchObject({ onTheWay: '17' });
    await sql.query(`UPDATE purchase_orders SET archived_at = now() WHERE id = $1`, [other.id]);
    expect(await p2()).toMatchObject({ onTheWay: '12' });
    // Arrived: the receipt takes over and nothing is on the way; below the minimum again.
    await move(created.id, supplierA, 'ARRIVED');
    expect(await p2()).toMatchObject({ onTheWay: '0', status: 'LOW' });
    // The supermarket is not the home: its window never counts the wholesale order.
    expect((await reorder({ storesOnly: true, status: 'ALL' })).data.map((row) => row.sku)).toEqual(
      ['9576'],
    );
  });

  it('counts a transfer to the supermarket once over the locations it joins', async () => {
    // P8 in a category of its own: 100 in at RCW1, 20 shipped to the supermarket last month (a
    // transfer), 15 of them sold over the till there.
    const catalog = catalogApi(app, admin);
    const w1Bin = bins.W1 ?? 0;
    const floor = bins.FLOOR ?? 0;
    const own = await catalog.category('Захиалгын хяналт шилжүүлэг');
    const P8 = await catalog.product({
      sku: '9578',
      name: 'Хяналт 08 шилжүүлэг',
      categoryId: own,
      baseUomId: await catalog.uomId('PCS'),
    });
    await inventoryApi(app, admin).homeShelf(P8.id, w1.id, w1Bin);
    await stock(w1.id, w1Bin, P8, '100');
    await inStockAllWindow(w1.id, w1Bin, P8);
    const transfer = (
      await sql.query<{ id: string }>(
        `INSERT INTO transfers (origin, source_warehouse_id, dest_warehouse_id, status)
         VALUES ('PUSH', $1, $2, 'DRAFT') RETURNING id::text`,
        [w1.id, store.id],
      )
    ).rows[0]?.id;
    await moved(
      lastMonth,
      w1.id,
      w1Bin,
      P8,
      -20,
      'TRANSFER_OUT',
      'TR',
      Number.parseInt(transfer ?? '0', 10),
    );
    await stock(store.id, floor, P8, '20');
    await moved(lastMonth, store.id, floor, P8, -15, 'POS_SALE', 'POS');
    const p8 = async (query: Record<string, string | number | boolean>) =>
      rowOf(await reorder({ categoryId: own, status: 'ALL', ...query }), P8);

    // Every location: the till's 15 only, not the transfer as well.
    const all = await p8({});
    expect(all).toMatchObject({ onHand: '85', available: '85', monthlySales: monthly('15', '15') });
    // The breakdown keeps each location's own outflow: the wholesale one counts what it shipped.
    expect(all.locations).toEqual([
      expect.objectContaining({
        warehouseId: store.id,
        onHand: '5',
        monthlySales: monthly('15', '15'),
      }),
      expect.objectContaining({
        warehouseId: w1.id,
        onHand: '80',
        monthlySales: monthly('20', '15'),
      }),
    ]);
    // The wholesale location alone counts the transfer; the supermarket alone its till.
    expect(await p8({ warehouseId: w1.id })).toMatchObject({ monthlySales: monthly('20', '15') });
    expect(await p8({ storesOnly: true })).toMatchObject({
      onHand: '5',
      monthlySales: monthly('15', '15'),
    });
  });

  it('pages the window by cursor in the same order', async () => {
    const whole = await reorder({ status: 'ALL' });
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: PageJson = await reorder({
        status: 'ALL',
        limit: 2,
        ...(cursor === null ? {} : { cursor }),
      });
      expect(page.data.length).toBeLessThanOrEqual(2);
      expect(page.total).toBe(whole.total);
      seen.push(...page.data.map((row) => row.sku));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor !== null && pages < 10);
    expect(seen).toEqual(whole.data.map((row) => row.sku));
    expect(pages).toBe(3);
    await http()
      .get('/api/v1/procurement/reorder')
      .query({ limit: 101 })
      .set(bearer(admin))
      .expect(422);
  });
});
