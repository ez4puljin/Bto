import { randomInt } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Decimal } from '@tugeel/shared/money';
import {
  addDays,
  addMonths,
  businessDate,
  businessInstant,
  businessMonthStart,
} from '@tugeel/shared/time';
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

interface PlanRowJson {
  supplierId: number;
  supplierName: string;
  plan: string | null;
  received: string;
  ordered: string;
  total: string;
  receivedPct: string | null;
  totalPct: string | null;
}
interface PlanMonthJson {
  month: string;
  rows: PlanRowJson[];
  totals: Omit<PlanRowJson, 'supplierId' | 'supplierName'>;
  canEdit: boolean;
}
interface SupplierJson {
  supplierId: number;
  status: string;
  expectedDeliveryAt: string | null;
  late: boolean;
  canSetDelivery: boolean;
}
interface DetailJson {
  id: number;
  suppliers: SupplierJson[];
}
interface ReorderRowJson {
  productId: number;
  status: 'OUT' | 'LOW' | 'OK';
  daysLeft: string | null;
  suggestion: { target: string; qty: string };
  lead: { days: number; samples: number };
  arrival: { expectedAt: string; late: boolean } | null;
}

/**
 * Smart ordering phase 3 (ADR-0259): the expected delivery of an order's supplier — set by who
 * types its quantities until «Ирсэн», audited, «Хоцорсон» when it has passed —, each supplier's lead
 * time learned from its last deliveries feeding the reorder window's status and suggestion, and the
 * monthly purchase plan per supplier with its fulfilment (received + ordered). Synthetic data only.
 */
describe('delivery times and the purchase plan', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let manager: string;
  let accountant: string;
  let keeper: string;
  let office: string;
  let w1: WarehouseJson;
  let bin: number;
  let category: number;
  let supplierA: number;
  let supplierB: number;
  let supplierC: number;
  let x: ProductJson;
  let y: ProductJson;
  let z: ProductJson;
  const http = () => request(app.getHttpServer());
  const monthStart = businessMonthStart();
  const month = monthStart.slice(0, 7);
  const lastMonth = addMonths(monthStart, -1).slice(0, 7);
  const nextMonth = addMonths(monthStart, 1).slice(0, 7);
  // Y sold 900 forty days ago and had stock through the whole window: 900 ÷ 90 days a day, halved
  // by the trend (nothing sold in the recent four weeks), so 5 a day (ADR-0266).
  const yDaily = new Decimal(900).div(90).times('0.5');

  const pcs = (product: ProductJson) => unitOf(product, 'PCS').id;
  const plans = (token: string, query: Record<string, string | number>, status = 200) =>
    http().get('/api/v1/procurement/plans').query(query).set(bearer(token)).expect(status);
  const planRow = async (supplierId: number, inMonth = month) => {
    const body = (await plans(admin, { month: inMonth, supplierId })).body as PlanMonthJson;
    const row = body.rows.find((candidate) => candidate.supplierId === supplierId);
    if (!row) throw new Error(`no plan row of ${supplierId}`);
    return row;
  };
  const setPlan = (token: string, supplierId: number, amount: string | null, inMonth = month) =>
    http()
      .put(`/api/v1/procurement/plans/${inMonth}/suppliers/${supplierId}`)
      .set(bearer(token))
      .send({ amount });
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
  const order = (orderId: number, supplierId: number, product: ProductJson, qty: string) =>
    http()
      .put(`/api/v1/purchase-orders/${orderId}/suppliers/${supplierId}/lines`)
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
  const move = (orderId: number, supplierId: number, to: string) =>
    http()
      .post(`/api/v1/purchase-orders/${orderId}/suppliers/${supplierId}/status`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ to })
      .expect(200);
  const deliver = (token: string, orderId: number, supplierId: number, expectedAt: string | null) =>
    http()
      .put(`/api/v1/purchase-orders/${orderId}/suppliers/${supplierId}/delivery`)
      .set(bearer(token))
      .send({ expectedAt });
  const detailSupplier = async (orderId: number, supplierId: number) => {
    const detail = (
      await http().get(`/api/v1/purchase-orders/${orderId}`).set(bearer(admin)).expect(200)
    ).body as DetailJson;
    const row = detail.suppliers.find((candidate) => candidate.supplierId === supplierId);
    if (!row) throw new Error(`no supplier ${supplierId}`);
    return row;
  };
  const reorderRow = async (product: ProductJson) => {
    const page = (
      await http()
        .get('/api/v1/procurement/reorder')
        .query({ categoryId: category, status: 'ALL' })
        .set(bearer(admin))
        .expect(200)
    ).body as { data: ReorderRowJson[] };
    const row = page.data.find((candidate) => candidate.productId === product.id);
    if (!row) throw new Error(`no reorder row of ${product.sku}`);
    return row;
  };
  /** A posted manual receipt of `qty` pieces at 1,200₮ each, its delivery note dated `day`. */
  const received = async (supplierId: number, product: ProductJson, qty: number, day: string) => {
    const amount = new Decimal(qty).times(1200).toFixed(2);
    const created = (
      await http()
        .post('/api/v1/receipts')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          supplierId,
          supplierDocDate: day,
          noteTotalQty: String(qty),
          noteTotalAmount: amount,
          lines: [{ productUnitId: pcs(product), enteredQty: String(qty), docAmount: amount }],
        })
        .expect(201)
    ).body as { id: number };
    await http()
      .post(`/api/v1/receipts/${created.id}/post`)
      .set(bearer(admin))
      .set(idempotency())
      .expect(200);
  };
  /** A past wholesale delivery with its caches (test data only; the ledger is append-only). */
  const sold = async (
    product: ProductJson,
    qty: number,
    day = addDays(businessDate(), -40),
    movement = 'DELIVERY_ISSUE',
  ) => {
    await sql.query(
      `INSERT INTO stock_ledger (posted_at, effective_date, warehouse_id, bin_id, product_id, qty_base,
         unit_cost, movement_type, doc_type, doc_id, doc_line_id, leg, entered_qty, product_unit_id, factor_snapshot)
       VALUES (now(), $1::date, $2, $3, $4, $5, 1000, $10, 'SO', $6, $7, 1, $8, $9, 1)`,
      [
        day,
        w1.id,
        bin,
        product.id,
        -qty,
        randomInt(1, 2 ** 31),
        randomInt(1, 2 ** 31),
        Math.abs(qty),
        pcs(product),
        movement,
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

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    manager = (await login(app, await seedUser(app, { roles: ['PROCUREMENT'] }))).accessToken;
    accountant = (await login(app, await seedUser(app, { roles: ['ACCOUNTANT'] }))).accessToken;
    office = (await login(app, await seedUser(app, { roles: ['OFFICE'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    w1 = await inventory.warehouse('PLW1');
    keeper = (
      await login(app, await seedUser(app, { roles: ['WAREHOUSE'], warehouseIds: [w1.id] }))
    ).accessToken;
    bin = (await inventory.bin(w1.id, 'A-01-01')).id;
    const partners = partnersApi(app, admin);
    supplierA = (await partners.supplier({ name: 'Төлөвлөгөөт нийлүүлэгч А' })).id;
    supplierB = (await partners.supplier({ name: 'Төлөвлөгөөт нийлүүлэгч Б' })).id;
    supplierC = (await partners.supplier({ name: 'Хүргэлтийн түүхтэй нийлүүлэгч' })).id;
    const catalog = catalogApi(app, admin);
    category = await catalog.category('Төлөвлөгөө ба хүргэлт');
    const base = await catalog.uomId('PCS');
    const make = async (sku: string, name: string, supplierId: number) => {
      const product = await catalog.product({ sku, name, categoryId: category, baseUomId: base });
      await inventory.homeShelf(product.id, w1.id, bin);
      await http()
        .post('/api/v1/product-suppliers')
        .set(bearer(admin))
        .send({ productId: product.id, supplierId })
        .expect(201);
      return product;
    };
    x = await make('9591', 'Төлөвлөгөө 01', supplierA);
    y = await make('9592', 'Хүргэлт 02 борлуулалт', supplierC);
    z = await make('9593', 'Хүргэлт 03 түүх', supplierC);
    // Y: 50 left after 900 sold in the window at 5 a day: 10 days of cover, «Дуусаж буй» with the
    // default 5 + 7 days. Written before any reorder read: the window keeps past sales a while.
    const adjusted = (
      await http()
        .post('/api/v1/adjustments')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          warehouseId: w1.id,
          reason: 'SURPLUS',
          lines: [{ productUnitId: pcs(y), enteredQty: '950', binId: bin, unitCost: '1000' }],
        })
        .expect(201)
    ).body as { id: number };
    await http().post(`/api/v1/adjustments/${adjusted.id}/submit`).set(bearer(admin)).expect(200);
    await http()
      .post(`/api/v1/adjustments/${adjusted.id}/post`)
      .set(bearer(admin))
      .set(idempotency())
      .send({})
      .expect(200);
    await sold(y, 900);
    // In stock through the whole window: in long before it, out again today (test data).
    await sold(y, -1000, addDays(businessDate(), -200), 'ADJUSTMENT');
    await sold(y, 1000, businessDate(), 'ADJUSTMENT');
  });
  afterAll(async () => {
    await expectReconciled(app);
    await sql.end();
    await app.close();
  });

  it('shows the plan to price readers and lets only managers enter it', async () => {
    await plans(office, { month }, 403);
    await plans(keeper, { month }, 403);
    const seen = (await plans(accountant, { month, supplierId: supplierA })).body as PlanMonthJson;
    expect(seen.canEdit).toBe(false);
    // No plan yet: the row says so with an empty plan.
    expect(seen.rows).toEqual([
      expect.objectContaining({
        supplierId: supplierA,
        plan: null,
        received: '0.00',
        ordered: '0.00',
        receivedPct: null,
        totalPct: null,
      }),
    ]);
    await setPlan(accountant, supplierA, '48000').expect(403);
    await setPlan(keeper, supplierA, '48000').expect(403);
    await setPlan(manager, supplierA, '-1').expect(422);
    await setPlan(manager, supplierA, '1.234').expect(422);
    await plans(manager, { month: '2026-13' }, 422);
    expect((await setPlan(manager, supplierA, '40000').expect(200)).body).toEqual({
      supplierId: supplierA,
      month,
      plan: '40000.00',
    });
    await setPlan(manager, supplierA, '48000').expect(200);
    expect((await plans(manager, { month })).body).toMatchObject({ canEdit: true });
    expect(await planRow(supplierA)).toMatchObject({ plan: '48000.00' });
    // Removed and entered again: every change audited.
    await setPlan(manager, supplierA, null).expect(200);
    expect(await planRow(supplierA)).toMatchObject({ plan: null });
    await setPlan(manager, supplierA, '48000').expect(200);
    const audit = await sql.query<{ action: string }>(
      `SELECT action FROM audit_log WHERE entity = 'purchase_plans' AND entity_id = $1 ORDER BY id`,
      [`${supplierA}:${month}`],
    );
    expect(audit.rows.map((row) => row.action)).toEqual(['CREATE', 'UPDATE', 'DELETE', 'CREATE']);
  });

  it('counts the posted receipts dated in the month as received', async () => {
    await received(supplierA, x, 10, businessDate());
    await received(supplierA, x, 5, addDays(monthStart, -3));
    expect(await planRow(supplierA)).toMatchObject({
      plan: '48000.00',
      received: '12000.00',
      ordered: '0.00',
      total: '12000.00',
      receivedPct: '25.0',
      totalPct: '25.0',
    });
    // The receipt of last month is last month's; without a plan there.
    expect(await planRow(supplierA, lastMonth)).toMatchObject({
      plan: null,
      received: '6000.00',
      receivedPct: null,
    });
  });

  it('counts an open order in the month of its delivery, else of its date', async () => {
    const orderId = await newOrder(supplierA);
    await order(orderId, supplierA, x, '10');
    // 10 pieces × the last purchase price, 1,200₮, in the order's month.
    expect(await planRow(supplierA)).toMatchObject({
      received: '12000.00',
      ordered: '12000.00',
      total: '24000.00',
      receivedPct: '25.0',
      totalPct: '50.0',
    });
    const whole = (await plans(admin, { month })).body as PlanMonthJson;
    expect(whole.rows.some((row) => row.supplierId === supplierA)).toBe(true);
    expect(new Decimal(whole.totals.total).gte(24000)).toBe(true);
    // Expected next month: it leaves this month and counts there.
    const nextDay = addDays(addMonths(monthStart, 1), 2);
    await deliver(
      admin,
      orderId,
      supplierA,
      businessInstant(`${nextDay} 12:00:00`).toISOString(),
    ).expect(200);
    expect(await planRow(supplierA)).toMatchObject({ ordered: '0.00', total: '12000.00' });
    expect(await planRow(supplierA, nextMonth)).toMatchObject({
      plan: null,
      ordered: '12000.00',
    });
    await deliver(admin, orderId, supplierA, null).expect(200);
    expect(await planRow(supplierA)).toMatchObject({ ordered: '12000.00' });
  });

  it('copies last month’s plans where none is entered yet', async () => {
    await setPlan(manager, supplierA, '30000', lastMonth).expect(200);
    await setPlan(manager, supplierB, '20000', lastMonth).expect(200);
    const copy = () =>
      http()
        .post(`/api/v1/procurement/plans/${month}/copy-previous`)
        .set(bearer(manager))
        .set(idempotency())
        .expect(200);
    await http()
      .post(`/api/v1/procurement/plans/${month}/copy-previous`)
      .set(bearer(accountant))
      .set(idempotency())
      .expect(403);
    expect((await copy()).body).toEqual({ copied: 1, from: lastMonth });
    expect(await planRow(supplierB)).toMatchObject({ plan: '20000.00' });
    // The plan already entered stays.
    expect(await planRow(supplierA)).toMatchObject({ plan: '48000.00' });
    expect((await copy()).body).toEqual({ copied: 0, from: lastMonth });
  });

  it('sets the delivery time under the grid’s rule, flags it late, until «Ирсэн»', async () => {
    const orderId = await newOrder(supplierA);
    await order(orderId, supplierA, x, '2');
    const later = new Date(Date.now() + 3 * 86_400_000).toISOString();
    // A keeper of the product's home in «Бэлдэж» may; a reader may not.
    await deliver(office, orderId, supplierA, later).expect(403);
    const set = (await deliver(keeper, orderId, supplierA, later).expect(200)).body as DetailJson;
    expect(set.suppliers[0]).toMatchObject({ expectedDeliveryAt: later, late: false });
    await deliver(admin, orderId, supplierA, 'tomorrow').expect(422);
    // Past it, still before «Ирсэн»: «Хоцорсон» on the page, the list and the reorder window.
    const past = new Date(Date.now() - 3_600_000).toISOString();
    await deliver(manager, orderId, supplierA, past).expect(200);
    expect(await detailSupplier(orderId, supplierA)).toMatchObject({ late: true });
    const list = (
      await http()
        .get('/api/v1/purchase-orders')
        .query({ supplierId: supplierA })
        .set(bearer(admin))
        .expect(200)
    ).body as { data: { id: number; nextDeliveryAt: string | null; lateCount: number }[] };
    expect(list.data.find((row) => row.id === orderId)).toMatchObject({
      nextDeliveryAt: past,
      lateCount: 1,
    });
    expect((await reorderRow(x)).arrival).toEqual({ expectedAt: past, late: true });
    // «Илгээсэн»: only a manager or the orderer now.
    await move(orderId, supplierA, 'SENT');
    await deliver(keeper, orderId, supplierA, later).expect(403);
    await deliver(manager, orderId, supplierA, later).expect(200);
    expect((await reorderRow(x)).arrival).toEqual({ expectedAt: later, late: false });
    // The history shows the change in Ulaanbaatar time.
    const history = (
      await http().get(`/api/v1/purchase-orders/${orderId}/history`).set(bearer(admin)).expect(200)
    ).body as { data: { kind: string; from: string | null; to: string | null }[] };
    expect(history.data.filter((row) => row.kind === 'DELIVERY')).toHaveLength(3);
    // «Ирсэн»: no longer late, no longer changed.
    await move(orderId, supplierA, 'SHIPPING');
    await move(orderId, supplierA, 'IN_TRANSIT');
    await deliver(manager, orderId, supplierA, past).expect(200);
    await move(orderId, supplierA, 'ARRIVED');
    const arrived = await detailSupplier(orderId, supplierA);
    expect(arrived).toMatchObject({ status: 'ARRIVED', late: false, canSetDelivery: false });
    expect((await deliver(manager, orderId, supplierA, later).expect(409)).body).toMatchObject({
      code: 'PO_NOT_EDITABLE',
    });
  });

  it('learns the supplier’s lead time and feeds the status and the suggestion', async () => {
    // No delivery of C yet: the default.
    const before = await reorderRow(y);
    expect(before.lead).toEqual({
      days: 5,
      samples: 0,
      cycleDays: 15,
      cycleSamples: 0,
      safetyDays: 7,
    });
    expect(before.status).toBe('LOW');
    expect(before.suggestion.target).toBe(yDaily.times(27).toDecimalPlaces(3).toFixed());
    // Three deliveries of C, each stamped by its moves; their days from the supplier's line being
    // opened made 2, 3 and 4 (test data).
    const days = ['2 days', '3 days', '4 days'];
    for (const span of days) {
      const orderId = await newOrder(supplierC);
      await order(orderId, supplierC, z, '1');
      for (const to of ['SENT', 'SHIPPING', 'IN_TRANSIT', 'ARRIVED']) {
        await move(orderId, supplierC, to);
      }
      const stamped = await sql.query<{ sent: boolean; arrived: boolean }>(
        `SELECT sent_at IS NOT NULL AS sent, arrived_at IS NOT NULL AS arrived
           FROM purchase_order_suppliers WHERE order_id = $1`,
        [orderId],
      );
      expect(stamped.rows[0]).toEqual({ sent: true, arrived: true });
      await sql.query(
        `UPDATE purchase_order_suppliers SET created_at = arrived_at - $2::interval WHERE order_id = $1`,
        [orderId, span],
      );
    }
    // A step back out of «Илгээсэн» clears its moment: an open one never counts.
    const open = await newOrder(supplierC);
    await order(open, supplierC, z, '1');
    await move(open, supplierC, 'SENT');
    await move(open, supplierC, 'PREPARING');
    const cleared = await sql.query<{ sent_at: string | null }>(
      `SELECT sent_at FROM purchase_order_suppliers WHERE order_id = $1`,
      [open],
    );
    expect(cleared.rows[0]?.sent_at).toBeNull();
    // Median 3 days, the slowest one day later: 3 + 1 safety days, so «Дуусаж буй» below 3 + 4 = 7
    // days and 10 days of cover is normal now. Its orders came a day or so apart: the cycle is
    // the floor of 3 days. The suggestion brings 3 + 3 + 4 = 10 days of sales: what Y holds.
    const after = await reorderRow(y);
    expect(after.lead).toEqual({
      days: 3,
      samples: 3,
      cycleDays: 3,
      cycleSamples: 3,
      safetyDays: 4,
    });
    expect(after.status).toBe('OK');
    expect(after.suggestion).toMatchObject({
      target: yDaily.times(10).toDecimalPlaces(3).toFixed(),
      targetDays: 10,
      qty: '0',
    });
    // A's one delivery above took minutes: half a day at least.
    expect((await reorderRow(x)).lead).toMatchObject({ days: 0.5, samples: 1 });
  });

  it('puts the supplier on the truck chosen with its delivery and weighs the truck’s day', async () => {
    const partners = partnersApi(app, admin);
    const supplierD = (await partners.supplier({ name: 'Машинтай нийлүүлэгч Д' })).id;
    const supplierE = (await partners.supplier({ name: 'Машинтай нийлүүлэгч Е' })).id;
    const catalog = catalogApi(app, admin);
    const base = await catalog.uomId('PCS');
    const make = async (sku: string, name: string, supplierId: number, weightKg: string | null) => {
      const product = await catalog.product({
        sku,
        name,
        categoryId: category,
        baseUomId: base,
        ...(weightKg === null ? {} : { weightKg }),
      });
      await inventoryApi(app, admin).homeShelf(product.id, w1.id, bin);
      await http()
        .post('/api/v1/product-suppliers')
        .set(bearer(admin))
        .send({ productId: product.id, supplierId })
        .expect(201);
      return product;
    };
    const heavy = await make('9594', 'Машин 01 хоёр кг', supplierD, '2');
    const bare = await make('9595', 'Машин 02 жингүй', supplierD, null);
    const other = await make('9596', 'Машин 03 таван кг', supplierE, '5');
    const truck = async (name: string, capacityKg: string) =>
      (
        (
          await http()
            .post('/api/v1/procurement/trucks')
            .set(bearer(manager))
            .send({ name, capacityKg })
            .expect(201)
        ).body as { id: number }
      ).id;
    const small = await truck('Төлөвлөгөөний жижиг машин', '100');
    const big = await truck('Төлөвлөгөөний том машин', '1000');
    // Two orders delivered the same day, ten days on.
    const day = addDays(businessDate(), 10);
    const first = await newOrder(supplierD);
    await order(first, supplierD, heavy, '30');
    await order(first, supplierD, bare, '5');
    await deliver(
      manager,
      first,
      supplierD,
      businessInstant(`${day} 10:00:00`).toISOString(),
    ).expect(200);
    const second = await newOrder(supplierE);
    await order(second, supplierE, other, '10');
    await deliver(
      manager,
      second,
      supplierE,
      businessInstant(`${day} 15:00:00`).toISOString(),
    ).expect(200);
    const plan = async (orderId: number, supplierId: number, truckId: number) =>
      (
        await http()
          .get(`/api/v1/purchase-orders/${orderId}/suppliers/${supplierId}/truck-plan`)
          .query({ truckId, date: day })
          .set(bearer(keeper))
          .expect(200)
      ).body as Record<string, unknown>;
    const place = (token: string, orderId: number, supplierId: number, truckId: number) =>
      http()
        .put(`/api/v1/purchase-orders/${orderId}/suppliers/${supplierId}/truck`)
        .set(bearer(token))
        .send({ truckId });
    // Before choosing: 30 × 2 kg, the product without a weight named apart.
    expect(await plan(first, supplierD, small)).toEqual({
      date: day,
      truckId: small,
      truckName: 'Төлөвлөгөөний жижиг машин',
      capacityKg: '100',
      supplierKg: '60',
      plannedKg: '60',
      leftKg: '40',
      over: false,
      unweighted: 1,
    });
    // The truck is a manager's choice, as every load.
    await place(keeper, first, supplierD, small).expect(403);
    const placed = (await place(manager, first, supplierD, small).expect(200)).body as {
      loads: {
        truckId: number;
        items: { productId: number; qty: string }[];
        days: { date: string | null; plannedKg: string; over: boolean; unweighted: number }[];
      }[];
    };
    const onSmall = placed.loads.find((load) => load.truckId === small);
    expect(onSmall?.items.map((item) => [item.productId, item.qty]).sort()).toEqual(
      [
        [heavy.id, '30'],
        [bare.id, '5'],
      ].sort(),
    );
    expect(onSmall?.days).toEqual([
      { date: day, capacityKg: '100', plannedKg: '60', leftKg: '40', over: false, unweighted: 1 },
    ]);
    // Another order the same day on the same truck: 60 + 50 kg is over its 100.
    expect(await plan(second, supplierE, small)).toMatchObject({
      supplierKg: '50',
      plannedKg: '110',
      leftKg: '-10',
      over: true,
      unweighted: 1,
    });
    await place(manager, second, supplierE, small).expect(200);
    const firstDetail = (
      await http().get(`/api/v1/purchase-orders/${first}`).set(bearer(admin)).expect(200)
    ).body as typeof placed;
    expect(firstDetail.loads.find((load) => load.truckId === small)?.days[0]).toMatchObject({
      plannedKg: '110',
      over: true,
    });
    // Another truck: D's goods move off the small one; E's stay.
    const moved = (await place(manager, first, supplierD, big).expect(200)).body as typeof placed;
    expect(moved.loads.find((load) => load.truckId === small)?.items).toEqual([]);
    expect(
      moved.loads
        .find((load) => load.truckId === big)
        ?.items.map((item) => [item.productId, item.qty])
        .sort(),
    ).toEqual(
      [
        [heavy.id, '30'],
        [bare.id, '5'],
      ].sort(),
    );
    expect(await plan(second, supplierE, small)).toMatchObject({
      plannedKg: '50',
      leftKg: '50',
      over: false,
      unweighted: 0,
    });
  });
});
