import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import request from 'supertest';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import {
  costReceiptAsTyped,
  expectReconciled,
  inventoryApi,
  postReceipt,
  type WarehouseJson,
} from '../harness/inventory';
import { partnersApi } from '../harness/partners';

interface BatchJson {
  id: number;
  status: string;
  archivedAt?: string | null;
  supplierCount: number;
  matchedCount: number;
  lineCount: number;
  totalAmount: string;
  suppliers: {
    receivingId: number;
    supplierId: number | null;
    status: string;
    lineCount: number;
    totalQtyBase: string;
    totalAmount: string;
    enteredByNames: string[];
    corrections: number;
    receiptNumber: string | null;
    supplierDocNo: string | null;
    noteNo: number | null;
  }[];
  lines?: { lineId: number; productId: number }[];
}
interface ReceivingJson {
  id: number;
  status: string;
  batchId: number | null;
  lines: {
    id: number;
    productId: number;
    enteredByName: string | null;
    correctionCount: number;
  }[];
}
interface ReviewJson {
  eventId: number;
  productId: number;
  reason: string;
  currentPrice: string | null;
  proposedPrice: string | null;
  purchasePrice: string | null;
  receivers: string[];
  receiptWarehouses: string[];
}

/**
 * The day's store receiving (ADR-0307): the floor organizer opens it for a day and a place, two
 * sellers enter one supplier's goods together and another's apart, the organizer corrects a line,
 * matches each supplier (its receipt posted at once, without a photo) and closes the day; each
 * person's day is kept; a lower price or a supplier without rules waits in «Үнэ хянах».
 */
describe('store receiving batches', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let sellerA: string;
  let sellerB: string;
  let organizer: string;
  let organizerId: number;
  let sellerAId: number;
  let sellerBId: number;
  let store: WarehouseJson;
  let homeId: number;
  let categoryId: number;
  let ruled: number;
  let plain: number;
  let cola: ProductJson;
  let water: ProductJson;
  let juice: ProductJson;
  let settingsVersion = 0;
  const http = () => request(app.getHttpServer());
  const pcs = (product: ProductJson) => unitOf(product, 'PCS').id;
  const box = (product: ProductJson) => unitOf(product, 'BOX').id;
  const batchGet = async (id: number, token = organizer) =>
    (await http().get(`/api/v1/store-receiving-batches/${id}`).set(bearer(token)).expect(200))
      .body as BatchJson;
  const openSupplier = async (token: string, batchId: number, supplierId: number) =>
    (
      (
        await http()
          .post(`/api/v1/store-receiving-batches/${batchId}/suppliers`)
          .set(bearer(token))
          .send({ supplierId })
          .expect(200)
      ).body as { receivingId: number }
    ).receivingId;
  const putLine = (token: string, id: number, body: Record<string, unknown>) =>
    http().put(`/api/v1/store-receivings/${id}/lines`).set(bearer(token)).send(body);
  const onHand = async (productId: number) => {
    const { rows } = await sql.query<{ on_hand: string }>(
      `SELECT on_hand::text FROM warehouse_stock WHERE warehouse_id = $1 AND product_id = $2`,
      [store.id, productId],
    );
    return rows[0]?.on_hand ?? '0';
  };
  const price = async (productId: number) =>
    (
      await sql.query<{ price: string }>(
        `SELECT warehouse_price::text AS price FROM product_prices
          WHERE product_id = $1 AND valid_to IS NULL`,
        [productId],
      )
    ).rows[0]?.price ?? null;
  /** The accountant's price check of the supplier's receipts that wait for it. */
  const checkPrices = async (supplierId: number) => {
    const { rows } = await sql.query<{ id: number }>(
      `SELECT id::int FROM goods_receipts
        WHERE supplier_id = $1 AND costing_status = 'PENDING' ORDER BY id`,
      [supplierId],
    );
    for (const row of rows) await costReceiptAsTyped(app, admin, row.id);
  };
  const reviews = async () =>
    (
      (await http().get('/api/v1/pricing/reviews').set(bearer(admin)).expect(200)).body as {
        data: ReviewJson[];
      }
    ).data;

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    store = await inventory.warehouse('SRB', 'STORE');
    // The wholesale warehouse is the products' home: where an office receipt lands.
    const home = await inventory.warehouse('SRBW');
    homeId = home.id;
    const a = await seedUser(app, { roles: ['POS_CASHIER'], warehouseIds: [store.id] });
    const b = await seedUser(app, { roles: ['POS_CASHIER'], warehouseIds: [store.id] });
    sellerAId = a.id;
    sellerBId = b.id;
    // The price review names who scanned the goods in: seller B by a name of their own.
    const owner = await connectAs('admin');
    await owner.query(`UPDATE users SET full_name = $2 WHERE id = $1`, [b.id, 'Худалдагч Б']);
    await owner.end();
    sellerA = (await login(app, a)).accessToken;
    sellerB = (await login(app, b)).accessToken;
    const role = await http()
      .post('/api/v1/roles')
      .set(bearer(admin))
      .send({ name: 'ЗБ SRB', permissions: ['inventory.store_receivings.approve'] })
      .expect(201);
    const person = await seedUser(app, { warehouseIds: [store.id] });
    organizerId = person.id;
    await http()
      .patch(`/api/v1/users/${person.id}`)
      .set(bearer(admin))
      .send({ roleIds: [(role.body as { id: number }).id] })
      .expect(200);
    organizer = (await login(app, person)).accessToken;

    const partners = partnersApi(app, admin);
    ruled = (await partners.supplier({ name: 'SRB дүрэмтэй' })).id;
    plain = (await partners.supplier({ name: 'SRB дүрэмгүй' })).id;
    const catalog = catalogApi(app, admin);
    const category = await catalog.category('SRB ундаа');
    categoryId = category;
    const boxUom = await catalog.uomId('BOX');
    const base = await catalog.uomId('PCS');
    const product = async (sku: string, name: string) => {
      const made = await catalog.product({
        sku,
        name,
        categoryId: category,
        baseUomId: base,
        units: [{ uomId: boxUom, factorToBase: '12' }],
      });
      await inventory.setHome(made.id, home.id);
      return made;
    };
    cola = await product('9930', 'Кола SRB');
    water = await product('9931', 'Ус SRB');
    juice = await product('9932', 'Шүүс SRB');
    // The ruled supplier: + 10 % on every product.
    const saved = await http()
      .put('/api/v1/pricing/supplier-settings/' + ruled)
      .set(bearer(admin))
      .set(idempotency())
      .send({
        expectedVersion: settingsVersion,
        enabled: true,
        rules: [
          { scope: 'ALL', markupPct: '10', markupAmount: '0', rounding: 'WHOLE', retail: null },
        ],
      })
      .expect(200);
    settingsVersion = (saved.body as { version: number }).version;
  });
  afterAll(async () => {
    await expectReconciled(app);
    await sql?.end();
    await app?.close();
  });

  it('two sellers enter a day’s suppliers; the organizer corrects, matches and closes it', async () => {
    // Only the organizer opens a day.
    await http()
      .post('/api/v1/store-receiving-batches')
      .set(bearer(sellerA))
      .set(idempotency())
      .send({ warehouseId: store.id, businessDate: '2026-12-09' })
      .expect(403);
    const made = (
      await http()
        .post('/api/v1/store-receiving-batches')
        .set(bearer(organizer))
        .set(idempotency())
        .send({ warehouseId: store.id, businessDate: '2026-12-09', note: 'Өглөөний ачаа' })
        .expect(201)
    ).body as BatchJson;
    expect(made.status).toBe('OPEN');
    const sellers = (
      await http()
        .get('/api/v1/store-receiving-batches')
        .query({ status: 'OPEN' })
        .set(bearer(sellerA))
        .expect(200)
    ).body as { data: { id: number }[] };
    expect(sellers.data.map((row) => row.id)).toContain(made.id);

    // Both sellers choose the ruled supplier: one receiving for it.
    const ruledA = await openSupplier(sellerA, made.id, ruled);
    const ruledB = await openSupplier(sellerB, made.id, ruled);
    expect(ruledB).toBe(ruledA);
    const plainId = await openSupplier(sellerB, made.id, plain);
    expect(plainId).not.toBe(ruledA);

    await putLine(sellerA, ruledA, {
      productUnitId: box(cola),
      qty: '2',
      unitPrice: '12000',
    }).expect(200);
    await putLine(sellerB, ruledA, {
      productUnitId: pcs(water),
      qty: '10',
      unitPrice: '500',
    }).expect(200);
    await putLine(sellerB, plainId, {
      productUnitId: pcs(juice),
      qty: '6',
      unitPrice: '1500',
    }).expect(200);
    // A seller cannot match.
    await http()
      .post(`/api/v1/store-receivings/${ruledA}/approve`)
      .set(bearer(sellerA))
      .expect(403);

    // The organizer corrects seller B's water: one correction against B.
    const corrected = (
      await putLine(organizer, ruledA, {
        productUnitId: pcs(water),
        qty: '12',
        unitPrice: '500',
      }).expect(200)
    ).body as ReceivingJson;
    expect(corrected.batchId).toBe(made.id);
    expect(corrected.lines.find((line) => line.productId === water.id)?.correctionCount).toBe(1);
    // The same values again are no correction.
    await putLine(organizer, ruledA, {
      productUnitId: pcs(water),
      qty: '12',
      unitPrice: '500',
    }).expect(200);

    let day = await batchGet(made.id);
    expect(day.supplierCount).toBe(2);
    const ruledGroup = day.suppliers.find((row) => row.supplierId === ruled);
    expect(ruledGroup).toMatchObject({ lineCount: 2, totalQtyBase: '36', corrections: 1 });
    expect(ruledGroup?.totalAmount).toBe('30000.00');
    expect(ruledGroup?.enteredByNames).toHaveLength(2);

    // The day cannot close while a supplier with goods is unmatched.
    await http()
      .post(`/api/v1/store-receiving-batches/${made.id}/close`)
      .set(bearer(organizer))
      .expect(409);

    // «Тулгасан»: straight from OPEN, no photo; the receipt is posted at once.
    const matched = (
      await http()
        .post(`/api/v1/store-receivings/${ruledA}/approve`)
        .set(bearer(organizer))
        .expect(200)
    ).body as { status: string; receiptNumber: string };
    expect(matched.status).toBe('APPROVED');
    expect(matched.receiptNumber).toMatch(/^R-/);
    expect(await onHand(cola.id)).toBe('24.000');
    expect(await onHand(water.id)).toBe('12.000');
    // Nothing is priced before the accountant's check (ADR-0384); then the supplier's rule does
    // (1,000 a piece + 10 %).
    expect(await price(cola.id)).toBeNull();
    await checkPrices(ruled);
    expect(await price(cola.id)).toBe('1100.00');

    // After a match the next seller of that supplier starts a new receiving.
    const again = await openSupplier(sellerA, made.id, ruled);
    expect(again).not.toBe(ruledA);
    await http()
      .post(`/api/v1/store-receivings/${plainId}/approve`)
      .set(bearer(organizer))
      .expect(200);
    await checkPrices(plain);
    await http()
      .post(`/api/v1/store-receiving-batches/${made.id}/close`)
      .set(bearer(organizer))
      .expect(200);
    day = await batchGet(made.id);
    expect(day.status).toBe('CLOSED');
    expect(day.matchedCount).toBe(2);
    // The empty one was cancelled with the close.
    expect(day.suppliers.find((row) => row.receivingId === again)?.status).toBe('CANCELLED');
    // A closed day takes nothing more.
    await http()
      .post(`/api/v1/store-receiving-batches/${made.id}/suppliers`)
      .set(bearer(sellerA))
      .send({ supplierId: ruled })
      .expect(409);

    // Each person's day.
    const { rows } = await sql.query<{
      user_id: string;
      lines_matched: number;
      qty_matched: string;
      amount_matched: string;
      lines_corrected: number;
      corrections: number;
      suppliers_matched: number;
    }>(
      `SELECT user_id::text, lines_matched, qty_matched::text, amount_matched::text,
              lines_corrected, corrections, suppliers_matched
         FROM store_receiving_staff_daily WHERE user_id = ANY($1::bigint[]) ORDER BY user_id`,
      [[sellerAId, sellerBId, organizerId]],
    );
    const of = (id: number) => rows.find((row) => row.user_id === String(id));
    expect(of(sellerAId)).toMatchObject({
      lines_matched: 1,
      qty_matched: '24.000',
      corrections: 0,
    });
    expect(of(sellerBId)).toMatchObject({
      lines_matched: 2,
      qty_matched: '18.000',
      amount_matched: '15000.00',
      lines_corrected: 1,
      corrections: 1,
    });
    expect(of(organizerId)).toMatchObject({ suppliers_matched: 2, lines_matched: 0 });

    const month = new Date().toISOString().slice(0, 7);
    const stats = (
      await http()
        .get('/api/v1/store-receiving-batches/stats')
        .query({ month })
        .set(bearer(organizer))
        .expect(200)
    ).body as {
      staff: { userId: number; linesMatched: number; corrections: number; qtyErrors: number }[];
    };
    // B's water was changed from 10 to 12 before the match: one error of B's two matched lines.
    expect(stats.staff.find((row) => row.userId === sellerBId)).toMatchObject({
      linesMatched: 2,
      corrections: 1,
      qtyErrors: 1,
    });
    expect(stats.staff.find((row) => row.userId === sellerAId)).toMatchObject({ qtyErrors: 0 });
    await http()
      .get('/api/v1/store-receiving-batches/stats')
      .query({ month })
      .set(bearer(sellerA))
      .expect(403);
  });

  it('a lower price and a supplier without rules wait in the price review', async () => {
    // The plain supplier's juice has no rule: it waits, with what the supplier charged.
    let waiting = await reviews();
    const juiceReview = waiting.find((row) => row.productId === juice.id);
    expect(juiceReview).toMatchObject({ reason: 'RULE_NOT_CONFIGURED', proposedPrice: null });
    expect(juiceReview?.purchasePrice).toBe('1500');
    // Seller B scanned the juice in; the organizer who matched it did not take it in.
    expect(juiceReview?.receivers).toEqual(['Худалдагч Б']);
    expect(juiceReview?.receiptWarehouses).toEqual([store.name]);

    // A cheaper delivery of cola from the ruled supplier: the price stays, the proposal waits.
    const draft = await http()
      .post('/api/v1/receipts')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        supplierId: ruled,
        lines: [{ productUnitId: box(cola), enteredQty: '1', docUnitPrice: '9600' }],
      })
      .expect(201);
    await postReceipt(app, admin, (draft.body as { id: number }).id);
    await costReceiptAsTyped(app, admin, (draft.body as { id: number }).id);
    expect(await price(cola.id)).toBe('1100.00');
    waiting = await reviews();
    const colaReview = waiting.find((row) => row.productId === cola.id);
    expect(colaReview).toMatchObject({
      reason: 'PRICE_DECREASE',
      currentPrice: '1100',
      proposedPrice: '880',
    });

    // A dearer delivery still raises the price at once (and replaces the waiting proposal).
    // Accept the proposal first: the price goes down to 880.
    await http()
      .post(`/api/v1/pricing/reviews/${colaReview?.eventId}`)
      .set(bearer(admin))
      .send({ action: 'ACCEPTED' })
      .expect(204);
    expect(await price(cola.id)).toBe('880.00');
    // Answered: it no longer waits, and a second answer is refused.
    await http()
      .post(`/api/v1/pricing/reviews/${colaReview?.eventId}`)
      .set(bearer(admin))
      .send({ action: 'KEPT' })
      .expect(409);

    // Set a price by hand for the juice.
    await http()
      .post(`/api/v1/pricing/reviews/${juiceReview?.eventId}`)
      .set(bearer(admin))
      .send({ action: 'SET', price: '1900' })
      .expect(204);
    expect(await price(juice.id)).toBe('1900.00');
    waiting = await reviews();
    expect(waiting.find((row) => row.productId === juice.id)).toBeUndefined();
    expect(waiting.find((row) => row.productId === cola.id)).toBeUndefined();

    // A seller cannot read or answer the review.
    await http().get('/api/v1/pricing/reviews').set(bearer(sellerA)).expect(403);
  });

  it('a seller scans straight into the day; goods group by supplier and move to another', async () => {
    const catalog = catalogApi(app, admin);
    const inventory = inventoryApi(app, admin);
    const make = async (sku: string, name: string) => {
      const made = await catalog.product({
        sku,
        name,
        categoryId,
        baseUomId: await catalog.uomId('PCS'),
        units: [{ uomId: await catalog.uomId('BOX'), factorToBase: '12' }],
      });
      await inventory.setHome(made.id, homeId);
      return made;
    };
    const known = await make('9933', 'Пиво SRB');
    const stray = await make('9934', 'Чихэр SRB');
    await http()
      .post('/api/v1/product-suppliers')
      .set(bearer(admin))
      .send({ productId: known.id, supplierId: ruled })
      .expect(201);
    const openDay = async (date: string) =>
      (
        (
          await http()
            .post('/api/v1/store-receiving-batches')
            .set(bearer(organizer))
            .set(idempotency())
            .send({ warehouseId: store.id, businessDate: date })
            .expect(201)
        ).body as BatchJson
      ).id;
    const scan = (token: string, dayId: number, body: Record<string, unknown>) =>
      http().post(`/api/v1/store-receiving-batches/${dayId}/lines`).set(bearer(token)).send(body);
    const dayId = await openDay('2026-12-10');

    const first = (
      await scan(sellerA, dayId, {
        productUnitId: box(known),
        qty: '1',
        unitPrice: '24000',
      }).expect(200)
    ).body as { receivingId: number; supplierId: number | null; supplierName: string };
    expect(first.supplierId).toBe(ruled);
    expect(first.supplierName).toBe('SRB дүрэмтэй');
    const loose = (
      await scan(sellerB, dayId, { productUnitId: pcs(stray), qty: '30', unitPrice: '200' }).expect(
        200,
      )
    ).body as { receivingId: number; supplierId: number | null };
    expect(loose.supplierId).toBeNull();
    // A second product without a supplier joins the same group.
    let day = await batchGet(dayId);
    expect(day.suppliers.map((row) => row.supplierId).sort()).toEqual([ruled, null].sort());
    const lines = day.lines ?? [];
    expect(lines).toHaveLength(2);
    const strayLine = lines.find((line) => line.productId === stray.id);

    // The goods without a supplier cannot be matched, and the day cannot close.
    await http()
      .post(`/api/v1/store-receivings/${loose.receivingId}/approve`)
      .set(bearer(organizer))
      .expect(409)
      .expect((res) =>
        expect((res.body as { code: string }).code).toBe('STORE_RECEIVING_NO_SUPPLIER'),
      );
    await http()
      .post(`/api/v1/store-receiving-batches/${dayId}/close`)
      .set(bearer(organizer))
      .expect(409);

    // A seller moves it to its supplier; the product gets that supplier as its main one.
    const moved = (
      await http()
        .post(`/api/v1/store-receiving-batches/${dayId}/lines/${strayLine?.lineId}/move`)
        .set(bearer(sellerB))
        .send({ supplierId: plain })
        .expect(200)
    ).body as { receivingId: number; supplierId: number };
    expect(moved.supplierId).toBe(plain);
    // Scanned again, it lands where it was moved to and replaces the line.
    const again = (
      await scan(sellerA, dayId, { productUnitId: pcs(stray), qty: '36', unitPrice: '200' }).expect(
        200,
      )
    ).body as { receivingId: number };
    expect(again.receivingId).toBe(moved.receivingId);
    day = await batchGet(dayId);
    const plainRow = day.suppliers.find((row) => row.supplierId === plain);
    expect(plainRow?.lineCount).toBe(1);
    expect(plainRow?.totalAmount).toBe('7200.00');

    for (const row of day.suppliers.filter((item) => item.supplierId !== null)) {
      await http()
        .post(`/api/v1/store-receivings/${row.receivingId}/approve`)
        .set(bearer(organizer))
        .expect(200);
    }
    await http()
      .post(`/api/v1/store-receiving-batches/${dayId}/close`)
      .set(bearer(organizer))
      .expect(200);

    // Next day the product groups under that supplier by itself.
    const next = await openDay('2026-12-11');
    const later = (
      await scan(sellerA, next, { productUnitId: pcs(stray), qty: '12', unitPrice: '200' }).expect(
        200,
      )
    ).body as { supplierId: number | null };
    expect(later.supplierId).toBe(plain);
    await http()
      .post(`/api/v1/store-receiving-batches/${next}/cancel`)
      .set(bearer(organizer))
      .expect(200);
  });

  it('the organizer adds an unscanned product to a supplier; a line belongs to who set its quantity last', async () => {
    const catalog = catalogApi(app, admin);
    const inventory = inventoryApi(app, admin);
    const made = await catalog.product({
      sku: '9935',
      name: 'Шинэ бараа SRB',
      categoryId,
      baseUomId: await catalog.uomId('PCS'),
      units: [{ uomId: await catalog.uomId('BOX'), factorToBase: '12' }],
    });
    await inventory.setHome(made.id, homeId);
    const linksOf = async (productId: number) =>
      (
        await sql.query<{ supplier_id: string; is_main: boolean }>(
          `SELECT supplier_id::text, is_main FROM product_suppliers
            WHERE product_id = $1 ORDER BY id`,
          [productId],
        )
      ).rows;
    const dayId = (
      (
        await http()
          .post('/api/v1/store-receiving-batches')
          .set(bearer(organizer))
          .set(idempotency())
          .send({ warehouseId: store.id, businessDate: '2026-12-13' })
          .expect(201)
      ).body as BatchJson
    ).id;
    const scan = (token: string, body: Record<string, unknown>) =>
      http().post(`/api/v1/store-receiving-batches/${dayId}/lines`).set(bearer(token)).send(body);

    // The new product is on the note but was never scanned: the organizer adds it by hand to
    // the supplier, and it becomes that supplier's product.
    const plainId = await openSupplier(organizer, dayId, plain);
    expect(await linksOf(made.id)).toEqual([]);
    const added = (
      await putLine(organizer, plainId, {
        productUnitId: pcs(made),
        qty: '24',
        unitPrice: '700',
      }).expect(200)
    ).body as ReceivingJson;
    expect(added.lines.map((line) => line.productId)).toEqual([made.id]);
    expect(await linksOf(made.id)).toEqual([{ supplier_id: String(plain), is_main: true }]);

    // Juice is the plain supplier's (its first delivery linked it) but came from the ruled one
    // today: moved there, the ruled supplier becomes one more supplier of it, the main one stays.
    const before = await linksOf(juice.id);
    const scanned = (
      await scan(sellerA, { productUnitId: pcs(juice), qty: '5', unitPrice: '1500' }).expect(200)
    ).body as { receivingId: number; supplierId: number | null };
    expect(scanned.supplierId).toBe(plain);
    const juiceLine = (await batchGet(dayId)).lines?.find((line) => line.productId === juice.id);
    await http()
      .post(`/api/v1/store-receiving-batches/${dayId}/lines/${juiceLine?.lineId}/move`)
      .set(bearer(organizer))
      .send({ supplierId: ruled })
      .expect(200);
    const after = await linksOf(juice.id);
    expect(after).toHaveLength(before.length + 1);
    expect(after.filter((link) => link.is_main)).toEqual(before.filter((link) => link.is_main));
    expect(after.at(-1)).toEqual({ supplier_id: String(ruled), is_main: false });

    // Seller B enters the juice again with another quantity: the line is B's from now on, and
    // the organizer's correction of it counts against B, not against A who scanned it first.
    const ruledId = (await batchGet(dayId)).suppliers.find((row) => row.supplierId === ruled)
      ?.receivingId as number;
    await putLine(sellerB, ruledId, {
      productUnitId: pcs(juice),
      qty: '6',
      unitPrice: '1500',
    }).expect(200);
    const owner = async () =>
      (
        await sql.query<{ entered_by: string }>(
          `SELECT entered_by::text FROM store_receiving_lines WHERE id = $1`,
          [juiceLine?.lineId],
        )
      ).rows[0]?.entered_by;
    expect(await owner()).toBe(String(sellerBId));
    // A price alone does not change whose line it is.
    await putLine(sellerA, ruledId, {
      productUnitId: pcs(juice),
      qty: '6',
      unitPrice: '1600',
    }).expect(200);
    expect(await owner()).toBe(String(sellerBId));
    await putLine(organizer, ruledId, {
      productUnitId: pcs(juice),
      qty: '7',
      unitPrice: '1600',
    }).expect(200);
    expect(await owner()).toBe(String(sellerBId));
    const { rows: fixes } = await sql.query<{ entered_by: string; corrected_by: string }>(
      `SELECT entered_by::text, corrected_by::text FROM store_receiving_line_corrections
        WHERE line_id = $1`,
      [juiceLine?.lineId],
    );
    expect(fixes).toEqual([{ entered_by: String(sellerBId), corrected_by: String(organizerId) }]);

    // The day's work per person: the juice is B's line and B's one error (6 → 7); the organizer's
    // own line is no one's error; the line shows the seller's quantity before the change.
    const work = (
      await http()
        .get(`/api/v1/store-receiving-batches/${dayId}/work`)
        .set(bearer(organizer))
        .expect(200)
    ).body as {
      staff: {
        userId: number;
        lines: number;
        linesMatched: number;
        qtyErrors: number;
        qtyErrorsMatched: number;
        removed: number;
        priceFixes: number;
      }[];
      corrections: { userId: number; kind: string; beforeQty: string; afterQty: string | null }[];
    };
    expect(work.staff.find((row) => row.userId === sellerBId)).toMatchObject({
      lines: 1,
      linesMatched: 0,
      qtyErrors: 1,
      qtyErrorsMatched: 0,
      removed: 0,
      priceFixes: 0,
    });
    expect(work.staff.find((row) => row.userId === organizerId)).toMatchObject({
      lines: 1,
      qtyErrors: 0,
    });
    expect(work.staff.find((row) => row.userId === sellerAId)).toBeUndefined();
    expect(work.corrections).toEqual([
      expect.objectContaining({ userId: sellerBId, kind: 'CHANGE', beforeQty: '6', afterQty: '7' }),
    ]);
    const shown = (
      await http().get(`/api/v1/store-receivings/${ruledId}`).set(bearer(organizer)).expect(200)
    ).body as { lines: { productId: number; qtyBefore: string | null; enteredAt: string }[] };
    expect(shown.lines.find((line) => line.productId === juice.id)).toMatchObject({
      qtyBefore: '6',
    });
    // A seller does not read the work.
    await http()
      .get(`/api/v1/store-receiving-batches/${dayId}/work`)
      .set(bearer(sellerA))
      .expect(403);

    await http()
      .post(`/api/v1/store-receiving-batches/${dayId}/cancel`)
      .set(bearer(organizer))
      .expect(200);
  });

  it('asks the organizer why a seller’s line is deleted, and nobody about their own (ADR-0392)', async () => {
    const made = (
      await http()
        .post('/api/v1/store-receiving-batches')
        .set(bearer(organizer))
        .set(idempotency())
        .send({ warehouseId: store.id, businessDate: '2026-12-13' })
        .expect(201)
    ).body as BatchJson;
    const id = await openSupplier(sellerA, made.id, plain);
    for (const [product, qty] of [
      [cola, '1'],
      [water, '2'],
      [juice, '3'],
    ] as const) {
      await putLine(sellerA, id, {
        productUnitId: pcs(product),
        qty,
        unitPrice: '100',
      }).expect(200);
    }
    const linesFor = async (token: string) => {
      const { lines } = (
        await http().get(`/api/v1/store-receivings/${id}`).set(bearer(token)).expect(200)
      ).body as { lines: { id: number; productId: number; deletionAsksReason: boolean }[] };
      return new Map(lines.map((line) => [line.productId, line]));
    };
    const lines = await linesFor(organizer);
    expect([...lines.values()].map((line) => line.deletionAsksReason)).toEqual([true, true, true]);
    expect((await linesFor(sellerA)).get(cola.id)?.deletionAsksReason).toBe(false);

    const remove = (token: string, product: ProductJson, reason?: string) =>
      http()
        .delete(`/api/v1/store-receivings/${id}/lines/${lines.get(product.id)?.id}`)
        .query(reason ? { reason } : {})
        .set(bearer(token));
    await remove(organizer, cola, 'BAD_MOOD').expect(422);
    await remove(organizer, cola, 'NOT_DELIVERED').expect(200);
    // A client that does not ask yet still deletes: no reason, and nobody's error.
    await remove(organizer, water).expect(200);
    // The seller takes back their own line: no correction at all.
    await remove(sellerA, juice).expect(200);
    const { rows } = await sql.query<{ product_id: number; delete_reason: string | null }>(
      `SELECT product_id::int, delete_reason FROM store_receiving_line_corrections
        WHERE receiving_id = $1 AND kind = 'DELETE' ORDER BY id`,
      [id],
    );
    expect(rows).toEqual([
      { product_id: cola.id, delete_reason: 'NOT_DELIVERED' },
      { product_id: water.id, delete_reason: null },
    ]);
    await http()
      .post(`/api/v1/store-receiving-batches/${made.id}/cancel`)
      .set(bearer(organizer))
      .expect(200);
  });

  describe('several notes, moves, the archive and the halls (ADR-0403)', () => {
    let hall: WarehouseJson;
    const newDay = async (warehouseId: number) =>
      (
        await http()
          .post('/api/v1/store-receiving-batches')
          .set(bearer(organizer))
          .set(idempotency())
          .send({ warehouseId, businessDate: '2026-12-26' })
          .expect(201)
      ).body as BatchJson;
    const move = (token: string, id: number, what: 'lines' | 'notes', body: object) =>
      http()
        .post(`/api/v1/store-receiving-batches/${id}/move-${what}`)
        .set(bearer(token))
        .set(idempotency())
        .send(body);
    const lineOf = async (batchId: number, product: ProductJson) =>
      (await batchGet(batchId)).lines?.find((line) => line.productId === product.id)?.lineId ?? 0;
    const listed = async (token: string, query = {}) =>
      (
        (
          await http()
            .get('/api/v1/store-receiving-batches')
            .query({ limit: 100, ...query })
            .set(bearer(token))
            .expect(200)
        ).body as { data: BatchJson[] }
      ).data.map((row) => row.id);
    const setRoles = (token: string, warehouseId: number, roleIds: number[]) =>
      http()
        .put(`/api/v1/store-receiving-batches/halls/${warehouseId}`)
        .set(bearer(token))
        .send({ roleIds });

    beforeAll(async () => {
      hall = await inventoryApi(app, admin).warehouse('SRC', 'STORE');
      await sql.query(`INSERT INTO user_scopes (user_id, warehouse_id) VALUES ($1, $3), ($2, $3)`, [
        organizerId,
        sellerBId,
        hall.id,
      ]);
    });

    it('checked goods split onto another note of the supplier, each matched by itself', async () => {
      const day = await newDay(store.id);
      const first = await openSupplier(sellerA, day.id, plain);
      for (const product of [cola, water, juice]) {
        await putLine(sellerA, first, {
          productUnitId: pcs(product),
          qty: '2',
          unitPrice: '100',
        }).expect(200);
      }
      const water1 = await lineOf(day.id, water);
      const juice1 = await lineOf(day.id, juice);
      await move(sellerA, day.id, 'lines', { lineIds: [water1] }).expect(403);
      await move(organizer, day.id, 'lines', { lineIds: [] }).expect(422);
      const { receivingId: second } = (
        await move(organizer, day.id, 'lines', {
          lineIds: [water1, juice1],
          supplierDocNo: 'П-2',
        }).expect(200)
      ).body as { receivingId: number };
      let detail = await batchGet(day.id);
      expect(
        detail.suppliers.map((row) => [
          row.receivingId,
          row.supplierId,
          row.noteNo,
          row.supplierDocNo,
          row.lineCount,
        ]),
      ).toEqual([
        [first, plain, 1, null, 1],
        [second, plain, 2, 'П-2', 2],
      ]);
      expect(detail.supplierCount).toBe(2);

      // Back to the first note; the same product twice on one note is refused by name.
      await move(organizer, day.id, 'lines', { lineIds: [juice1], toReceivingId: first }).expect(
        200,
      );
      await putLine(organizer, second, {
        productUnitId: pcs(cola),
        qty: '1',
        unitPrice: '100',
      }).expect(200);
      const cola2 = (await batchGet(day.id)).lines?.filter((line) => line.productId === cola.id);
      expect(cola2).toHaveLength(2);
      const refused = await move(organizer, day.id, 'lines', {
        lineIds: [cola2?.[1]?.lineId],
        toReceivingId: first,
      }).expect(409);
      expect(refused.body).toMatchObject({
        code: 'STORE_RECEIVING_PRODUCT_TAKEN',
        params: { count: 1, products: 'Кола SRB' },
      });

      // An extra empty note does not stop the closing; each note posts its own receipt.
      await http()
        .post(`/api/v1/store-receiving-batches/${day.id}/suppliers`)
        .set(bearer(sellerA))
        .send({ supplierId: plain, separate: true })
        .expect(403);
      await http()
        .post(`/api/v1/store-receiving-batches/${day.id}/suppliers`)
        .set(bearer(organizer))
        .send({ supplierId: plain, separate: true, supplierDocNo: 'П-3' })
        .expect(200);
      const before = await onHand(cola.id);
      for (const id of [first, second]) {
        await http()
          .post(`/api/v1/store-receivings/${id}/approve`)
          .set(bearer(organizer))
          .set(idempotency())
          .expect(200);
      }
      expect(Number(await onHand(cola.id)) - Number(before)).toBe(3);
      const archive = (id: number, verb = 'archive') =>
        http().post(`/api/v1/store-receiving-batches/${id}/${verb}`).set(bearer(organizer));
      await archive(day.id).expect(409);
      detail = (
        await http()
          .post(`/api/v1/store-receiving-batches/${day.id}/close`)
          .set(bearer(organizer))
          .expect(200)
      ).body as BatchJson;
      expect(detail).toMatchObject({ status: 'CLOSED', supplierCount: 2, matchedCount: 2 });
      expect(new Set(detail.suppliers.map((row) => row.receiptNumber)).size).toBeGreaterThan(1);

      // The price review of a closed day: nothing before the accountant's check, then who and how many.
      const progress = async () =>
        (
          (
            await http()
              .get('/api/v1/pricing/reviews/receiving-days')
              .query({ batchIds: `${day.id}` })
              .set(bearer(organizer))
              .expect(200)
          ).body as { receivingId: number; checked: boolean; reviewed: number; waiting: number }[]
        ).map((row) => [row.receivingId, row.checked, row.reviewed, row.waiting]);
      expect(await progress()).toEqual([
        [first, false, 0, 0],
        [second, false, 0, 0],
      ]);
      await checkPrices(plain);
      const waiting = (await progress()).reduce((sum, row) => sum + Number(row[3]), 0);
      expect(waiting).toBe(3);
      const review = (await reviews()).find((row) => row.productId === water.id);
      await http()
        .post(`/api/v1/pricing/reviews/${review?.eventId}`)
        .set(bearer(admin))
        .send({ action: 'KEPT' })
        .expect(204);
      expect((await progress())[1]?.[2]).toBe(1);
      await http()
        .get('/api/v1/pricing/reviews/receiving-days')
        .query({ batchIds: 'x' })
        .set(bearer(organizer))
        .expect(422);

      // The archive: out of the everyday list, in its own, and back.
      await archive(day.id).expect(200);
      expect(await listed(organizer)).not.toContain(day.id);
      expect(await listed(organizer, { archived: true })).toContain(day.id);
      expect((await batchGet(day.id)).archivedAt).not.toBeNull();
      await archive(day.id, 'unarchive').expect(200);
      expect(await listed(organizer)).toContain(day.id);
    });

    it('whole suppliers move to another hall’s day; the hall takes the stock', async () => {
      const wrong = await newDay(store.id);
      const right = await newDay(hall.id);
      const mine = await openSupplier(sellerA, wrong.id, plain);
      await putLine(sellerA, mine, {
        productUnitId: pcs(cola),
        qty: '4',
        unitPrice: '100',
      }).expect(200);
      const stays = await openSupplier(sellerA, wrong.id, ruled);
      await putLine(sellerA, stays, {
        productUnitId: pcs(water),
        qty: '1',
        unitPrice: '100',
      }).expect(200);
      await move(sellerA, wrong.id, 'notes', {
        receivingIds: [mine],
        toBatchId: right.id,
      }).expect(403);
      await move(organizer, wrong.id, 'notes', { receivingIds: [mine] }).expect(422);
      await move(organizer, wrong.id, 'notes', {
        receivingIds: [mine],
        toBatchId: right.id,
      }).expect(200);
      expect((await batchGet(wrong.id)).suppliers.map((row) => row.receivingId)).toEqual([stays]);
      expect((await batchGet(right.id)).suppliers).toMatchObject([
        { receivingId: mine, supplierId: plain, lineCount: 1 },
      ]);
      // Matched in its new day, the goods are the new hall's; a matched note no longer moves.
      const before = await onHand(cola.id);
      await http()
        .post(`/api/v1/store-receivings/${mine}/approve`)
        .set(bearer(organizer))
        .set(idempotency())
        .expect(200);
      expect(await onHand(cola.id)).toBe(before);
      const { rows } = await sql.query<{ on_hand: string }>(
        `SELECT on_hand::int::text AS on_hand FROM warehouse_stock
          WHERE warehouse_id = $1 AND product_id = $2`,
        [hall.id, cola.id],
      );
      expect(rows).toEqual([{ on_hand: '4' }]);
      await move(organizer, right.id, 'notes', {
        receivingIds: [mine],
        toBatchId: wrong.id,
      }).expect(409);
      // To a day opened for it.
      const { batchId } = (
        await move(organizer, wrong.id, 'notes', {
          receivingIds: [stays],
          newBatch: { warehouseId: hall.id, businessDate: '2026-12-25' },
        }).expect(200)
      ).body as { batchId: number };
      expect((await batchGet(batchId)).suppliers.map((row) => row.receivingId)).toEqual([stays]);
      for (const id of [wrong.id, batchId]) {
        await http()
          .post(`/api/v1/store-receiving-batches/${id}/cancel`)
          .set(bearer(organizer))
          .expect(200);
      }
    });

    it('a hall given to a position takes only its people; organizers pass everywhere', async () => {
      const day = await newDay(hall.id);
      expect(await listed(sellerB)).toContain(day.id);
      const role = (
        await http()
          .post('/api/v1/roles')
          .set(bearer(admin))
          .send({ name: 'Архины касс SRC', permissions: ['inventory.store_receivings.manage'] })
          .expect(201)
      ).body as { id: number };
      await setRoles(sellerB, hall.id, [role.id]).expect(403);
      await setRoles(organizer, hall.id, [999_999]).expect(422);
      const halls = (await setRoles(organizer, hall.id, [role.id]).expect(200)).body as {
        halls: { warehouseId: number; roleIds: number[] }[];
        roles: { id: number }[];
      };
      expect(halls.halls.find((row) => row.warehouseId === hall.id)?.roleIds).toEqual([role.id]);
      expect(halls.roles.map((row) => row.id)).toContain(role.id);

      expect(await listed(sellerB)).not.toContain(day.id);
      const refused = await http()
        .get(`/api/v1/store-receiving-batches/${day.id}`)
        .set(bearer(sellerB))
        .expect(403);
      expect((refused.body as { code: string }).code).toBe('STORE_RECEIVING_OTHER_HALL');
      const scan = (token: string) =>
        http()
          .post(`/api/v1/store-receiving-batches/${day.id}/lines`)
          .set(bearer(token))
          .send({ productUnitId: pcs(cola), qty: '1', unitPrice: '100' });
      await scan(sellerB).expect(403);
      await batchGet(day.id, organizer);
      const context = (
        await http().get('/api/v1/store-receivings/context').set(bearer(sellerB)).expect(200)
      ).body as { storeWarehouses: { id: number }[] };
      expect(context.storeWarehouses.map((row) => row.id)).toEqual([store.id]);

      const drinks = await seedUser(app, {});
      await http()
        .patch(`/api/v1/users/${drinks.id}`)
        .set(bearer(admin))
        .send({ roleIds: [role.id] })
        .expect(200);
      await scan((await login(app, drinks)).accessToken).expect(200);

      await setRoles(organizer, hall.id, []).expect(200);
      expect(await listed(sellerB)).toContain(day.id);
      await http()
        .post(`/api/v1/store-receiving-batches/${day.id}/cancel`)
        .set(bearer(organizer))
        .expect(200);
    });
  });
});
