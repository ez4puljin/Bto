import { randomInt } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Decimal } from '@tugeel/shared/money';
import { addDays, businessDate, businessMonthStart } from '@tugeel/shared/time';
import type { Client } from 'pg';
import request from 'supertest';
import { ReorderAlertsService } from '../../src/modules/procurement/services/reorder-alerts.service';
import { ReorderControlService } from '../../src/modules/procurement/services/reorder-control.service';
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

interface AlertProductJson {
  productId: number;
  sku: string;
  available: string;
  daysLeft: string | null;
}
interface AlertsJson {
  counts: Record<'OUT' | 'LATE' | 'SURGE' | 'OVERSTOCK' | 'TRANSFER' | 'PLAN', number>;
  total: number;
  out: AlertProductJson[];
  late: { orderId: number; supplierId: number; expectedAt: string; status: string }[];
  surge: (AlertProductJson & { lastDays: string; usualDays: string })[];
  overstock: AlertProductJson[];
  transfers: {
    productId: number;
    baseUnitId: number;
    storeId: number;
    storeStatus: 'OUT' | 'LOW';
    storeAvailable: string;
    sourceId: number;
    sourceAvailable: string;
    qty: string;
  }[];
  plan: { supplierId: number; plan: string; total: string }[] | null;
}
interface PreviewJson {
  supplierId: number;
  orderId: number | null;
  orders: { orderId: number; status: string; canEdit: boolean }[];
  items: {
    productId: number;
    status: 'OUT' | 'LOW';
    suggestion: { qty: string; unit: { id: number } | null };
    line: { productUnitId: number; qty: string } | null;
    blocked: string | null;
  }[];
}
interface BulkJson {
  added: number[];
  replaced: number[];
  skipped: { productId: number; reason: string }[];
  refused: {
    productId: number;
    reason: string;
    current: { productUnitId: number | null; qty: string | null } | null;
  }[];
}

/**
 * Smart ordering phase 4 (ADR-0260): the window's alerts, computed live from its own data — sold
 * out (not never-ordered, not left this time on an open order), late deliveries, a sudden rise of
 * sales (twice the usual week and at least the floor), too much stock (over 90 days of cover), a
 * supermarket short of what a wholesale location has free, and the suppliers over their monthly
 * plan for price readers only —; the menu's badge counting a transfer only for who may make it; a
 * product without sales in the three months never a surge; a cached answer never stored by a
 * computation a decision overtook; the list filtered to an alert line; and «Саналыг захиалгад нэмэх»
 * through the order grid's save (added, a line already there left unless replaced, skipped and
 * never-ordered products left, the stale check, the rights). Synthetic data only.
 */
describe('the reorder window’s alerts and bulk add', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let office: string;
  let keeper: string;
  let w1: WarehouseJson;
  let w2: WarehouseJson;
  let store: WarehouseJson;
  let category: number;
  let supplierA: number;
  let supplierB: number;
  const bins: Record<string, number> = {};
  const p: Record<string, ProductJson> = {};
  const http = () => request(app.getHttpServer());
  const monthStart = businessMonthStart();
  const lastMonth = addDays(businessDate(), -10);
  const today = businessDate();

  const P = (key: string) => {
    const product = p[key];
    if (!product) throw new Error(`no product ${key}`);
    return product;
  };
  const pcs = (product: ProductJson) => unitOf(product, 'PCS').id;
  const alerts = async (token = admin, query: Record<string, number> = { categoryId: category }) =>
    (
      await http()
        .get('/api/v1/procurement/reorder/alerts')
        .query(query)
        .set(bearer(token))
        .expect(200)
    ).body as AlertsJson;
  const ids = (rows: { productId: number }[]) => rows.map((row) => row.productId).sort();
  const adjust = async (warehouseId: number, bin: number, product: ProductJson, qty: string) => {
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
  /** A wholesale delivery on `day` with its caches (test data only; the ledger is append-only). */
  const sold = async (product: ProductJson, qty: number, day = lastMonth) => {
    const bin = bins.W1 ?? 0;
    await sql.query(
      `INSERT INTO stock_ledger (posted_at, effective_date, warehouse_id, bin_id, product_id, qty_base,
         unit_cost, movement_type, doc_type, doc_id, doc_line_id, leg, entered_qty, product_unit_id, factor_snapshot)
       VALUES (now(), $1::date, $2, $3, $4, $5, 1000, 'DELIVERY_ISSUE', 'SO', $6, $7, 1, $8, $9, 1)`,
      [
        day,
        w1.id,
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
      [w1.id, product.id, qty],
    );
    await shiftLayers(sql, w1.id, product.id, -qty);
  };
  /**
   * Stock through the whole sales window (ADR-0266: its days count): in long before it, out again
   * today, after it (test data only).
   */
  const inStockAllWindow = async (product: ProductJson) => {
    const bin = bins.W1 ?? 0;
    for (const [day, qty] of [
      [addDays(today, -200), 1000],
      [today, -1000],
    ] as const) {
      await sql.query(
        `INSERT INTO stock_ledger (posted_at, effective_date, warehouse_id, bin_id, product_id, qty_base,
           unit_cost, movement_type, doc_type, doc_id, doc_line_id, leg, entered_qty, product_unit_id, factor_snapshot)
         VALUES (now(), $1::date, $2, $3, $4, $5, 1000, 'ADJUSTMENT', 'SO', $6, $7, 1, $8, $9, 1)`,
        [
          day,
          w1.id,
          bin,
          product.id,
          qty,
          randomInt(1, 2 ** 31),
          randomInt(1, 2 ** 31),
          Math.abs(qty),
          pcs(product),
        ],
      );
    }
  };
  const levels = (warehouseId: number, product: ProductJson, body: Record<string, string>) =>
    http()
      .put('/api/v1/product-locations')
      .set(bearer(admin))
      .send({ warehouseId, productId: product.id, ...body })
      .expect(200);
  const newOrder = async (supplierId: number) =>
    (
      (
        await http()
          .post('/api/v1/purchase-orders')
          .set(bearer(admin))
          .set(idempotency())
          .send({ supplierIds: [supplierId] })
          .expect(201)
      ).body as { id: number }
    ).id;
  const gridLine = async (orderId: number, product: ProductJson) => {
    const page = (
      await http()
        .get(`/api/v1/purchase-orders/${orderId}/suppliers/${supplierA}/rows`)
        .query({ q: product.sku })
        .set(bearer(admin))
        .expect(200)
    ).body as {
      data: { productId: number; line: { productUnitId: number; qty: string } | null }[];
    };
    return page.data.find((row) => row.productId === product.id)?.line ?? null;
  };
  const gridOrder = (orderId: number, product: ProductJson, qty: string) =>
    http()
      .put(`/api/v1/purchase-orders/${orderId}/suppliers/${supplierA}/lines`)
      .set(bearer(admin))
      .send({
        changes: [
          {
            productId: product.id,
            productUnitId: pcs(product),
            qty,
            previousUnitId: null,
            previousQty: null,
          },
        ],
      })
      .expect(200);
  const deliver = (orderId: number, supplierId: number, expectedAt: string) =>
    http()
      .put(`/api/v1/purchase-orders/${orderId}/suppliers/${supplierId}/delivery`)
      .set(bearer(admin))
      .send({ expectedAt })
      .expect(200);
  const preview = async (orderId?: number, token = admin) =>
    (
      await http()
        .get(`/api/v1/procurement/reorder/suppliers/${supplierA}/bulk`)
        .query(orderId === undefined ? {} : { orderId })
        .set(bearer(token))
        .expect(200)
    ).body as PreviewJson;
  const bulk = (body: Record<string, unknown>, token = admin, status = 200) =>
    http()
      .put(`/api/v1/procurement/reorder/suppliers/${supplierA}/bulk`)
      .set(bearer(token))
      .send(body)
      .expect(status);
  const line = (
    product: ProductJson,
    qty: string,
    previous: { productUnitId: number; qty: string } | null = null,
  ) => ({
    productId: product.id,
    productUnitId: pcs(product),
    qty,
    previousUnitId: previous?.productUnitId ?? null,
    previousQty: previous?.qty ?? null,
  });

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    office = (await login(app, await seedUser(app, { roles: ['OFFICE'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    w1 = await inventory.warehouse('RAW1');
    w2 = await inventory.warehouse('RAW2');
    store = await inventory.warehouse('RAS1', 'STORE');
    keeper = (
      await login(app, await seedUser(app, { roles: ['WAREHOUSE'], warehouseIds: [w2.id] }))
    ).accessToken;
    bins.W1 = (await inventory.bin(w1.id, 'A-01-01')).id;
    bins.FLOOR = (await inventory.systemBin(store.id, 'SALESFLOOR')).id;
    const partners = partnersApi(app, admin);
    supplierA = (await partners.supplier({ name: 'Анхааруулгын нийлүүлэгч А' })).id;
    supplierB = (await partners.supplier({ name: 'Анхааруулгын нийлүүлэгч Б' })).id;
    const catalog = catalogApi(app, admin);
    category = await catalog.category('Анхааруулга ба нэмэх');
    const base = await catalog.uomId('PCS');
    const make = async (key: string, sku: string, name: string, supplierId = supplierA) => {
      p[key] = await catalog.product({ sku, name, categoryId: category, baseUomId: base });
      await inventory.homeShelf(P(key).id, w1.id, bins.W1 ?? 0);
      await http()
        .post('/api/v1/product-suppliers')
        .set(bearer(admin))
        .send({ productId: P(key).id, supplierId })
        .expect(201);
    };
    // Sold out after selling: «Дууссан бараа», and offered to the bulk add.
    await make('OUT', '9561', 'Анхааруулга 01 дууссан');
    await adjust(w1.id, bins.W1 ?? 0, P('OUT'), '60');
    await sold(P('OUT'), 60);
    // 1000 in, 900 sold: about 10 days of cover, «Дуусаж буй».
    await make('LOW', '9562', 'Анхааруулга 02 дуусаж буй');
    await adjust(w1.id, bins.W1 ?? 0, P('LOW'), '1000');
    await sold(P('LOW'), 900);
    // Sold out but left this time on the bulk order: neither alerted nor offered.
    await make('SKIP', '9563', 'Анхааруулга 03 энэ удаа үгүй');
    await adjust(w1.id, bins.W1 ?? 0, P('SKIP'), '40');
    await sold(P('SKIP'), 40);
    // Sold out but never to be ordered again: neither alerted nor offered.
    await make('NEVER', '9564', 'Анхааруулга 04 огт үгүй');
    await adjust(w1.id, bins.W1 ?? 0, P('NEVER'), '30');
    await sold(P('NEVER'), 30);
    // 1000 left of 90 sold in three months: far over 90 days of cover.
    await make('OVER', '9565', 'Анхааруулга 05 хэт их');
    await adjust(w1.id, bins.W1 ?? 0, P('OVER'), '1090');
    await sold(P('OVER'), 90);
    // About one a day for three months, 20 today: a surge.
    await make('SURGE', '9566', 'Анхааруулга 06 огцом');
    await adjust(w1.id, bins.W1 ?? 0, P('SURGE'), '132');
    // (Sold before the recent four weeks: no trend lifts its days of cover, ADR-0266.)
    await sold(P('SURGE'), 92, addDays(today, -40));
    await sold(P('SURGE'), 20, today);
    await inStockAllWindow(P('SURGE'));
    // No sales before, 3 today: under the floor, no surge.
    await make('SLOW', '9567', 'Анхааруулга 07 удаан');
    await adjust(w1.id, bins.W1 ?? 0, P('SLOW'), '10');
    await sold(P('SLOW'), 3, today);
    // No sales in the three months, 6 today: over the floor, but nothing to compare with, no surge.
    await make('NEW', '9560', 'Анхааруулга 10 шинэ');
    await adjust(w1.id, bins.W1 ?? 0, P('NEW'), '20');
    await sold(P('NEW'), 6, today);
    // The supermarket holds 2 of a minimum of 10 while the wholesale location has 50 free.
    await make('MOVE', '9568', 'Анхааруулга 08 шилжүүлэх');
    await adjust(w1.id, bins.W1 ?? 0, P('MOVE'), '50');
    await adjust(store.id, bins.FLOOR ?? 0, P('MOVE'), '2');
    await levels(store.id, P('MOVE'), { minQty: '10' });
    // Supplier B's product, received over its plan this month.
    await make('PLAN', '9569', 'Анхааруулга 09 төлөвлөгөө', supplierB);
  });
  afterAll(async () => {
    await expectReconciled(app);
    await sql.end();
    await app.close();
  });

  it('alerts sold-out products, leaving the skipped and the never-ordered out', async () => {
    const orderId = await newOrder(supplierA);
    await http()
      .put(`/api/v1/procurement/reorder/products/${P('SKIP').id}/skip`)
      .set(bearer(admin))
      .send({ orderId, reason: 'Нөөц хангалттай', previousUnitId: null, previousQty: null })
      .expect(200);
    await http()
      .put(`/api/v1/procurement/reorder/never/${P('NEVER').id}`)
      .set(bearer(admin))
      .send({ reason: 'Үйлдвэрлэл зогссон' })
      .expect(204);
    const found = await alerts();
    expect(ids(found.out)).toEqual([P('OUT').id]);
    expect(found.counts.OUT).toBe(1);
    // The list filtered to the line shows the same product.
    const page = (
      await http()
        .get('/api/v1/procurement/reorder')
        .query({ categoryId: category, status: 'ALL', alert: 'OUT' })
        .set(bearer(admin))
        .expect(200)
    ).body as { data: { productId: number }[] };
    expect(ids(page.data)).toEqual([P('OUT').id]);
  });

  it('alerts a surge only above twice the usual week and the floor', async () => {
    const found = await alerts();
    // SURGE has three months of sales behind it; NEW sold over the floor but has no history.
    expect(ids(found.surge)).toEqual([P('SURGE').id]);
    expect(found.surge.some((row) => row.productId === P('NEW').id)).toBe(false);
    const surge = found.surge[0];
    expect(surge?.lastDays).toBe('20');
    expect(new Decimal(surge?.usualDays ?? '0').times(2).lte(20)).toBe(true);
    expect(found.counts.SURGE).toBe(1);
  });

  it('alerts too much stock: over 90 days of cover with sales', async () => {
    const found = await alerts();
    expect(ids(found.overstock)).toEqual([P('OVER').id]);
    expect(new Decimal(found.overstock[0]?.daysLeft ?? '0').gt(90)).toBe(true);
    // SLOW has stock but no sales in the window: not overstock.
    expect(found.overstock.some((row) => row.productId === P('SLOW').id)).toBe(false);
    const page = (
      await http()
        .get('/api/v1/procurement/reorder')
        .query({ categoryId: category, status: 'ALL', alert: 'OVERSTOCK' })
        .set(bearer(admin))
        .expect(200)
    ).body as { data: { productId: number }[] };
    expect(ids(page.data)).toEqual([P('OVER').id]);
  });

  it('offers a transfer when the supermarket is short and a wholesale location has it', async () => {
    const found = await alerts();
    expect(found.transfers).toEqual([
      expect.objectContaining({
        productId: P('MOVE').id,
        baseUnitId: pcs(P('MOVE')),
        storeId: store.id,
        storeStatus: 'LOW',
        storeAvailable: '2',
        sourceId: w1.id,
        sourceAvailable: '50',
        // Up to the store's minimum: 10 − 2.
        qty: '8',
      }),
    ]);
    expect(found.counts.TRANSFER).toBe(1);
    // The request it leads to goes through the existing transfer endpoint unchanged.
    const created = await http()
      .post('/api/v1/transfers')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        origin: 'REQUEST',
        sourceWarehouseId: w1.id,
        destWarehouseId: store.id,
        lines: [{ productUnitId: pcs(P('MOVE')), qty: '8' }],
      })
      .expect(201);
    expect((created.body as { id: number }).id).toBeGreaterThan(0);
  });

  it('counts a possible transfer in the badge only for who may make it', async () => {
    const sum = (found: AlertsJson, kinds: (keyof AlertsJson['counts'])[]) =>
      kinds.reduce((total, kind) => total + found.counts[kind], 0);
    const others = ['OUT', 'LATE', 'SURGE', 'OVERSTOCK', 'PLAN'] as const;
    // The keeper holds inventory.transfers.manage: the line is shown and counted.
    const keeperView = await alerts(keeper);
    expect(keeperView.counts.TRANSFER).toBe(1);
    expect(ids(keeperView.transfers)).toEqual([P('MOVE').id]);
    expect(keeperView.total).toBe(sum(keeperView, [...others, 'TRANSFER']));
    // The office reads the window without that right: the line is shown, not counted.
    const officeView = await alerts(office);
    expect(officeView.counts.TRANSFER).toBe(1);
    expect(ids(officeView.transfers)).toEqual([P('MOVE').id]);
    expect(officeView.total).toBe(sum(officeView, [...others]));
    // The menu's badge, from one cached answer for both (neither reads prices): the keeper's
    // exceeds the office's by exactly the possible transfers.
    const everything = await alerts(keeper, {});
    expect(everything.counts.TRANSFER).toBeGreaterThanOrEqual(1);
    const badge = async (token: string) =>
      (
        (
          await http()
            .get('/api/v1/procurement/reorder/alerts/count')
            .set(bearer(token))
            .expect(200)
        ).body as { total: number }
      ).total;
    const keeperBadge = await badge(keeper);
    const officeBadge = await badge(office);
    expect(keeperBadge - officeBadge).toBe(everything.counts.TRANSFER);
    expect(keeperBadge).toBe(everything.total);
    app.get(ReorderAlertsService).forget();
  });

  it('never stores an answer that a decision overtook while it was computed', async () => {
    const service = app.get(ReorderAlertsService);
    const reorder = app.get(ReorderControlService);
    const original = reorder.window.bind(reorder);
    const window = jest.spyOn(reorder, 'window');
    try {
      service.forget();
      // A decision lands (forget) while the computation is reading the window.
      window.mockImplementationOnce(async (...args) => {
        const read = await original(...args);
        service.forget();
        return read;
      });
      await service.productIdsOf('OUT', { categoryId: category });
      expect(window).toHaveBeenCalledTimes(1);
      // The overtaken answer was not kept: the next read computes afresh …
      await service.productIdsOf('OUT', { categoryId: category });
      expect(window).toHaveBeenCalledTimes(2);
      // … and that one, undisturbed, is reused within the TTL.
      expect(await service.productIdsOf('OUT', { categoryId: category })).toEqual(
        new Set([P('OUT').id]),
      );
      expect(window).toHaveBeenCalledTimes(2);
    } finally {
      window.mockRestore();
      service.forget();
    }
  });

  it('alerts late deliveries before «Ирсэн»', async () => {
    const late = await newOrder(supplierB);
    const onTime = await newOrder(supplierB);
    await deliver(late, supplierB, new Date(Date.now() - 3_600_000).toISOString());
    await deliver(onTime, supplierB, new Date(Date.now() + 3 * 86_400_000).toISOString());
    const found = await alerts();
    expect(found.late.find((row) => row.orderId === late)).toMatchObject({
      supplierId: supplierB,
      status: 'PREPARING',
    });
    expect(found.late.some((row) => row.orderId === onTime)).toBe(false);
    expect(found.counts.LATE).toBe(found.late.length);
  });

  it('shows the plan alert only to price readers', async () => {
    await http()
      .put(`/api/v1/procurement/plans/${monthStart.slice(0, 7)}/suppliers/${supplierB}`)
      .set(bearer(admin))
      .send({ amount: '1000.00' })
      .expect(200);
    const created = (
      await http()
        .post('/api/v1/receipts')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          supplierId: supplierB,
          supplierDocDate: today,
          noteTotalQty: '10',
          noteTotalAmount: '12000.00',
          lines: [{ productUnitId: pcs(P('PLAN')), enteredQty: '10', docAmount: '12000.00' }],
        })
        .expect(201)
    ).body as { id: number };
    await http()
      .post(`/api/v1/receipts/${created.id}/post`)
      .set(bearer(admin))
      .set(idempotency())
      .expect(200);
    const priced = await alerts();
    const row = priced.plan?.find((candidate) => candidate.supplierId === supplierB);
    expect(row).toMatchObject({ plan: '1000.00' });
    expect(new Decimal(row?.total ?? '0').gte(12000)).toBe(true);
    expect(priced.counts.PLAN).toBe(priced.plan?.length);
    // A reader without the price right: no money alert, nothing counted for it.
    const plain = await alerts(office);
    expect(plain.plan).toBeNull();
    expect(plain.counts.PLAN).toBe(0);
    expect(ids(plain.out)).toEqual([P('OUT').id]);
    // The menu's badge: the total of what the reader may see.
    const badge = (
      await http().get('/api/v1/procurement/reorder/alerts/count').set(bearer(office)).expect(200)
    ).body as { total: number };
    expect(badge.total).toBeGreaterThanOrEqual(
      plain.counts.OUT + plain.counts.LATE + plain.counts.SURGE + plain.counts.OVERSTOCK,
    );
  });

  it('refuses the alerts to a user without the read right', async () => {
    const nobody = (await login(app, await seedUser(app, { roles: ['HR'] }))).accessToken;
    await http().get('/api/v1/procurement/reorder/alerts').set(bearer(nobody)).expect(403);
    await http().get('/api/v1/procurement/reorder/alerts/count').set(bearer(nobody)).expect(403);
  });

  it('adds a supplier’s suggestions in one request, leaving lines already there', async () => {
    const orderId = await newOrder(supplierA);
    await http()
      .put(`/api/v1/procurement/reorder/products/${P('SKIP').id}/skip`)
      .set(bearer(admin))
      .send({ orderId, reason: 'Нөөц хангалттай', previousUnitId: null, previousQty: null })
      .expect(200);
    // OUT already has 2 pieces there.
    await gridOrder(orderId, P('OUT'), '2');

    const shown = await preview(orderId);
    expect(shown.orderId).toBe(orderId);
    expect(shown.orders.find((row) => row.orderId === orderId)).toMatchObject({
      status: 'PREPARING',
      canEdit: true,
    });
    // Out or running low with a suggestion, not skipped in that order, not never-ordered.
    expect(ids(shown.items)).toEqual([P('OUT').id, P('LOW').id].sort());
    const out = shown.items.find((item) => item.productId === P('OUT').id);
    const low = shown.items.find((item) => item.productId === P('LOW').id);
    expect(out).toMatchObject({
      status: 'OUT',
      line: { productUnitId: pcs(P('OUT')), qty: '2' },
      blocked: null,
    });
    expect(low).toMatchObject({ status: 'LOW', line: null, blocked: null });
    expect(new Decimal(low?.suggestion.qty ?? '0').gt(0)).toBe(true);
    const lowQty = low?.suggestion.qty ?? '1';

    // «Нэмэх» without «Одоогийн тоог солих»: OUT's line stays; the skipped and the never-ordered
    // are left by rule.
    const done = (
      await bulk({
        orderId,
        replace: false,
        lines: [
          line(P('OUT'), '9', { productUnitId: pcs(P('OUT')), qty: '2' }),
          line(P('LOW'), lowQty),
          line(P('SKIP'), '5'),
          line(P('NEVER'), '5'),
        ],
      })
    ).body as BulkJson;
    expect(done.added).toEqual([P('LOW').id]);
    expect(done.replaced).toEqual([]);
    expect(done.refused).toEqual([]);
    expect(done.skipped).toEqual(
      expect.arrayContaining([
        { productId: P('OUT').id, reason: 'EXISTS' },
        { productId: P('SKIP').id, reason: 'SKIPPED' },
        { productId: P('NEVER').id, reason: 'NEVER_ORDER' },
      ]),
    );
    expect(done.skipped).toHaveLength(3);
    expect(await gridLine(orderId, P('OUT'))).toMatchObject({ qty: '2' });
    expect(await gridLine(orderId, P('LOW'))).toMatchObject({
      productUnitId: pcs(P('LOW')),
      qty: lowQty,
    });
    expect(await gridLine(orderId, P('SKIP'))).toBeNull();

    // «Одоогийн тоог солих»: OUT's line replaced against what the dialog showed.
    const replaced = (
      await bulk({
        orderId,
        replace: true,
        lines: [line(P('OUT'), '15', { productUnitId: pcs(P('OUT')), qty: '2' })],
      })
    ).body as BulkJson;
    expect(replaced).toEqual({ added: [], replaced: [P('OUT').id], skipped: [], refused: [] });
    expect(await gridLine(orderId, P('OUT'))).toMatchObject({ qty: '15' });

    // A stale dialog (it saw no line of LOW) changes nothing and is told what stands.
    const stale = (await bulk({ orderId, replace: true, lines: [line(P('LOW'), '1')] }))
      .body as BulkJson;
    expect(stale.refused).toEqual([
      {
        productId: P('LOW').id,
        reason: 'CHANGED',
        current: { productUnitId: pcs(P('LOW')), qty: lowQty },
      },
    ]);
    expect(stale.added).toEqual([]);
    expect(await gridLine(orderId, P('LOW'))).toMatchObject({ qty: lowQty });
  });

  it('keeps the grid’s rights: a reader refused, a keeper of another warehouse by scope', async () => {
    const orderId = await newOrder(supplierA);
    // A reader sees the dialog's data but may not add. LOW is on the way enough by now; OUT's 15
    // on the way still leave a suggestion; SKIP is left this time only in the other orders.
    const seen = await preview(orderId, office);
    expect(seen.orders.find((row) => row.orderId === orderId)?.canEdit).toBe(false);
    expect(ids(seen.items)).toEqual([P('OUT').id, P('SKIP').id].sort());
    expect(seen.items.every((item) => item.blocked === 'NOT_EDITABLE')).toBe(true);
    await bulk({ orderId, replace: false, lines: [line(P('OUT'), '1')] }, office, 403);
    // A keeper of another warehouse: the products' home is not theirs.
    const scoped = await preview(orderId, keeper);
    expect(scoped.items.find((item) => item.productId === P('OUT').id)?.blocked).toBe('SCOPE');
    const refused = (await bulk({ orderId, replace: false, lines: [line(P('OUT'), '1')] }, keeper))
      .body as BulkJson;
    expect(refused).toEqual({
      added: [],
      replaced: [],
      skipped: [],
      refused: [{ productId: P('OUT').id, reason: 'SCOPE', current: null }],
    });
    expect(await gridLine(orderId, P('OUT'))).toBeNull();
    // An order the supplier is not open in, and a malformed request, are refused.
    await http()
      .get(`/api/v1/procurement/reorder/suppliers/${supplierA}/bulk`)
      .query({ orderId: 999_999_999 })
      .set(bearer(admin))
      .expect(422);
    await bulk({ orderId, replace: false, lines: [] }, admin, 422);
    await bulk(
      { orderId, replace: false, lines: [line(P('LOW'), '1'), line(P('LOW'), '2')] },
      admin,
      422,
    );
  });
});
