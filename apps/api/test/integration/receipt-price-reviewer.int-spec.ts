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
} from '../harness/inventory';
import { partnersApi } from '../harness/partners';
import { PROFILE_BODY } from '../harness/pricing';

interface ReceiptJson {
  id: number;
  costingVersion: number;
  lines: { id: number; productId: number; enteredQty: string }[];
}
interface ReviewJson {
  eventId: number;
  productId: number;
  reason: string;
  receiptId: number | null;
  receiptDate: string | null;
  receiptWarehouses: string[];
  receivers: string[];
  currentPrice: string | null;
  proposedPrice: string | null;
  purchasePrice: string | null;
}
interface StatusJson {
  productId: number;
  status: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  previousBy: string | null;
  previousAt: string | null;
}

/**
 * ADR-0368 (owner 2026-12-16): a receipt says who reviewed each product's price, and a price that
 * changes later, by an edit or by another price check, waits for a person again.
 */
describe('who reviewed a receipt’s prices', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let clerk: string;
  let viewer: string;
  let clerkName: string;
  let plain: number;
  let ruled: number;
  let categoryId: number;
  let pcsUom: number;
  let warehouseId: number;
  let adminName: string;
  let sequence = 0;
  const http = () => request(app.getHttpServer());
  const pcs = (product: ProductJson) => unitOf(product, 'PCS').id;
  const product = async (name: string): Promise<ProductJson> => {
    const made = await catalogApi(app, admin).product({
      sku: String(9976100 + ++sequence),
      name,
      categoryId,
      baseUomId: pcsUom,
    });
    await inventoryApi(app, admin).setHome(made.id, warehouseId);
    return made;
  };
  const receipt = async (id: number): Promise<ReceiptJson> =>
    (await http().get(`/api/v1/receipts/${id}`).set(bearer(admin)).expect(200)).body as ReceiptJson;
  const receive = async (
    supplierId: number,
    item: ProductJson,
    qty: string,
    price: string,
    checked = true,
  ): Promise<ReceiptJson> => {
    const draft = await http()
      .post('/api/v1/receipts')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        supplierId,
        lines: [{ productUnitId: pcs(item), enteredQty: qty, docUnitPrice: price }],
      })
      .expect(201);
    const id = (draft.body as { id: number }).id;
    await postReceipt(app, admin, id);
    // The accountant's price check, where a receipt's prices start to count (ADR-0384).
    if (checked) await costReceiptAsTyped(app, admin, id);
    return receipt(id);
  };
  const revise = async (id: number, item: ProductJson, qty: string, unitPrice?: string) => {
    const line = (await receipt(id)).lines[0];
    await http()
      .post(`/api/v1/receipts/${id}/revise`)
      .set(bearer(admin))
      .set(idempotency())
      .send({
        reason: 'Тоо буруу',
        lines: [
          {
            lineId: line?.id,
            productUnitId: pcs(item),
            enteredQty: qty,
            ...(unitPrice === undefined ? {} : { unitPrice }),
          },
        ],
      })
      .expect(200);
  };
  /** Another price check of a costed receipt, at one unit price. */
  const recost = async (id: number, unitPrice: string) => {
    const doc = await receipt(id);
    await http()
      .put(`/api/v1/receipts/${id}/costs`)
      .set(bearer(admin))
      .set(idempotency())
      .send({
        costingVersion: doc.costingVersion,
        lines: doc.lines.map((line) => ({ lineId: line.id, unitPrice, freeGoods: false })),
      })
      .expect(200);
  };
  const waiting = async (item: ProductJson): Promise<ReviewJson | undefined> =>
    (
      (
        await http()
          .get('/api/v1/pricing/reviews')
          .query({ limit: 200 })
          .set(bearer(admin))
          .expect(200)
      ).body as { data: ReviewJson[] }
    ).data.find((row) => row.productId === item.id);
  const answer = async (item: ProductJson, body: Record<string, unknown>) => {
    const row = await waiting(item);
    await http()
      .post(`/api/v1/pricing/reviews/${row?.eventId}`)
      .set(bearer(clerk))
      .send(body)
      .expect(204);
  };
  const statusOf = async (id: number, item: ProductJson): Promise<StatusJson | undefined> =>
    (
      (await http().get(`/api/v1/pricing/reviews/receipts/${id}`).set(bearer(viewer)).expect(200))
        .body as StatusJson[]
    ).find((row) => row.productId === item.id);
  const price = async (item: ProductJson) =>
    (
      await sql.query<{ price: string }>(
        `SELECT warehouse_price::text AS price FROM product_prices
          WHERE product_id = $1 AND valid_to IS NULL`,
        [item.id],
      )
    ).rows[0]?.price ?? null;

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    const receiver = await seedUser(app, { roles: ['ADMIN'] });
    admin = (await login(app, receiver)).accessToken;
    adminName = 'Орлого Авагч';
    const reviewer = await seedUser(app, { roles: ['ADMIN'] });
    clerk = (await login(app, reviewer)).accessToken;
    clerkName = 'Үнэ Хянагч';
    const owner = await connectAs('admin');
    await owner.query(`UPDATE users SET full_name = $2 WHERE id = $1`, [reviewer.id, clerkName]);
    await owner.query(`UPDATE users SET full_name = $2 WHERE id = $1`, [receiver.id, adminName]);
    await owner.end();
    // Reading who reviewed needs no pricing right: the receipt's readers see it.
    viewer = (await login(app, await seedUser(app, { roles: [] }))).accessToken;
    warehouseId = (await inventoryApi(app, admin).warehouse('RPW')).id;
    const partners = partnersApi(app, admin);
    plain = (await partners.supplier({ name: 'RPW дүрэмгүй' })).id;
    ruled = (await partners.supplier({ name: 'RPW дүрэмтэй' })).id;
    const catalog = catalogApi(app, admin);
    categoryId = await catalog.category('RPW бараа');
    pcsUom = await catalog.uomId('PCS');
    await http()
      .put('/api/v1/pricing/supplier-settings/' + ruled)
      .set(bearer(admin))
      .set(idempotency())
      .send({
        expectedVersion: 0,
        enabled: true,
        rules: [
          { scope: 'ALL', markupPct: '10', markupAmount: '0', rounding: 'WHOLE', retail: null },
        ],
      })
      .expect(200);
  });
  afterAll(async () => {
    if (app) await expectReconciled(app);
    await sql?.end();
    await app?.close();
  });

  it('names the reviewer, and waits again after an edit changes the price', async () => {
    const tea = await product('RPW цай');
    const doc = await receive(plain, tea, '10', '1000');
    expect(await statusOf(doc.id, tea)).toMatchObject({ status: 'WAITING', reviewedBy: null });
    // The review names the receipt's day, its place and who took the goods in.
    const row = await waiting(tea);
    expect(row?.receiptDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(row?.receiptWarehouses).toHaveLength(1);
    expect(row?.receivers).toEqual([adminName]);

    await answer(tea, { action: 'SET', price: '1500' });
    const reviewed = await statusOf(doc.id, tea);
    expect(reviewed).toMatchObject({ status: 'REVIEWED', reviewedBy: clerkName, previousBy: null });
    expect(reviewed?.reviewedAt).not.toBeNull();

    // The count alone: the review stands.
    await revise(doc.id, tea, '11');
    expect(await statusOf(doc.id, tea)).toMatchObject({ status: 'REVIEWED' });

    await revise(doc.id, tea, '11', '1100');
    expect(await statusOf(doc.id, tea)).toMatchObject({
      status: 'WAITING',
      reviewedBy: null,
      previousBy: clerkName,
      previousAt: reviewed?.reviewedAt,
    });
    expect(await price(tea)).toBe('1500.00');
    await answer(tea, { action: 'KEPT' });
    expect(await statusOf(doc.id, tea)).toMatchObject({ status: 'REVIEWED' });
  });

  it('asks again when a price check changes the price, not when it confirms it', async () => {
    const salt = await product('RPW давс');
    const doc = await receive(plain, salt, '10', '1000');
    await answer(salt, { action: 'KEPT' });
    // Another check confirms the reviewed price: nothing waits again.
    await costReceiptAsTyped(app, admin, doc.id);
    expect(await waiting(salt)).toBeUndefined();
    expect(await statusOf(doc.id, salt)).toMatchObject({ status: 'REVIEWED' });

    // A check at another price.
    await recost(doc.id, '1200');
    expect(await waiting(salt)).toMatchObject({ receiptId: doc.id, purchasePrice: '1200' });
    expect(await statusOf(doc.id, salt)).toMatchObject({
      status: 'WAITING',
      previousBy: clerkName,
    });
    await answer(salt, { action: 'SET', price: '1600' });

    // The same price again, then an edit of the count alone: the last checked price stands.
    await recost(doc.id, '1200');
    await revise(doc.id, salt, '9');
    expect(await waiting(salt)).toBeUndefined();
    expect(await statusOf(doc.id, salt)).toMatchObject({ status: 'REVIEWED' });

    // The edited line at a third price.
    await recost(doc.id, '1300');
    expect(await waiting(salt)).toMatchObject({ purchasePrice: '1300', currentPrice: '1600' });
  });

  it('shows and changes nothing before the accountant’s price check (ADR-0384)', async () => {
    const jam = await product('RPW чанамал');
    const honey = await product('RPW зөгийн бал');
    // A wrong price, as a scanned note may be read: the goods are in, their price does not count.
    const doc = await receive(plain, jam, '10', '20000', false);
    const sweet = await receive(ruled, honey, '10', '9000', false);
    expect(await waiting(jam)).toBeUndefined();
    expect(await statusOf(doc.id, jam)).toBeUndefined();
    expect(await price(honey)).toBeNull();
    const events = async (id: number) =>
      (
        await sql.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM base_price_events WHERE receipt_id = $1',
          [id],
        )
      ).rows[0]?.n;
    // An edit before the check prices nothing either.
    await revise(sweet.id, honey, '10', '8000');
    expect(await price(honey)).toBeNull();
    expect(await events(doc.id)).toBe(0);
    expect(await events(sweet.id)).toBe(0);

    // The check at the right price: only that price is ever seen.
    await recost(doc.id, '2200');
    expect(await waiting(jam)).toMatchObject({ receiptId: doc.id, purchasePrice: '2200' });
    expect(await statusOf(doc.id, jam)).toMatchObject({ status: 'WAITING' });
    await costReceiptAsTyped(app, admin, sweet.id);
    expect(await price(honey)).toBe('8800.00');
    expect(await statusOf(sweet.id, honey)).toMatchObject({ status: 'AUTO' });
  });

  it('keeps a price a person set between the goods’ arrival and the price check', async () => {
    const jam = await product('RPW тосон түрхлэг');
    const doc = await receive(ruled, jam, '10', '1000', false);
    await http()
      .put(`/api/v1/pricing/base-prices/${jam.id}`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ expectedPrice: null, expectedEventId: null, price: '1050', reason: 'RPW гараар' })
      .expect(200);
    await costReceiptAsTyped(app, admin, doc.id);
    expect(await price(jam)).toBe('1050.00');
    expect(await waiting(jam)).toMatchObject({
      reason: 'RECEIPT_REPRICED',
      currentPrice: '1050',
      proposedPrice: '1100',
    });
  });

  it('follows the order of the postings, whichever receipt is checked first', async () => {
    const nuts = await product('RPW самар');
    const older = await receive(ruled, nuts, '10', '2000', false);
    const newer = await receive(ruled, nuts, '10', '1000', false);
    await costReceiptAsTyped(app, admin, newer.id);
    expect(await price(nuts)).toBe('1100.00');
    await costReceiptAsTyped(app, admin, older.id);
    expect(await price(nuts)).toBe('1100.00');
    expect(await statusOf(older.id, nuts)).toMatchObject({ status: 'REPLACED' });
    expect(await statusOf(newer.id, nuts)).toMatchObject({ status: 'AUTO' });
  });

  it('follows a corrected quantity under an unchanged amount', async () => {
    const eggs = await product('RPW өндөг');
    const made = await http()
      .post('/api/v1/receipts')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        supplierId: plain,
        lines: [{ productUnitId: pcs(eggs), enteredQty: '10', docAmount: '60000' }],
      })
      .expect(201);
    const draft = made.body as ReceiptJson;
    await http()
      .patch(`/api/v1/receipt-lines/${draft.lines[0]?.id}`)
      .set(bearer(admin))
      .send({ enteredQty: '120' })
      .expect(200);
    await postReceipt(app, admin, draft.id);
    await costReceiptAsTyped(app, admin, draft.id);
    expect(await waiting(eggs)).toMatchObject({ purchasePrice: '500' });
  });

  it('follows the same amount typed over a price per unit for another quantity', async () => {
    // Flour typed per kilogram, corrected on the draft to 20 bags for the same money.
    const flour = await product('RPW гурил 25кг');
    const made = await http()
      .post('/api/v1/receipts')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        supplierId: plain,
        lines: [{ productUnitId: pcs(flour), enteredQty: '500', docUnitPrice: '2000' }],
      })
      .expect(201);
    const draft = made.body as ReceiptJson;
    await http()
      .patch(`/api/v1/receipt-lines/${draft.lines[0]?.id}`)
      .set(bearer(admin))
      .send({ enteredQty: '20', docAmount: '1000000' })
      .expect(200);
    await postReceipt(app, admin, draft.id);
    await costReceiptAsTyped(app, admin, draft.id);
    expect(await waiting(flour)).toMatchObject({ purchasePrice: '50000' });
  });

  it('never raises by itself a price a person set', async () => {
    const oil = await product('RPW тос');
    const doc = await receive(ruled, oil, '10', '1000');
    expect(await price(oil)).toBe('1100.00');
    expect(await statusOf(doc.id, oil)).toMatchObject({ status: 'AUTO', reviewedBy: null });

    // A lower price waits; the clerk sets another.
    await revise(doc.id, oil, '10', '900');
    expect(await statusOf(doc.id, oil)).toMatchObject({ status: 'WAITING' });
    await answer(oil, { action: 'SET', price: '1050' });

    // The rule would raise it now: it waits with the rule's price as the proposal.
    for (const [typed, proposed] of [
      ['1200', '1320'],
      ['1300', '1430'],
    ] as const) {
      await revise(doc.id, oil, '10', typed);
      expect(await price(oil)).toBe('1050.00');
      expect(await waiting(oil)).toMatchObject({
        reason: 'RECEIPT_REPRICED',
        currentPrice: '1050',
        proposedPrice: proposed,
        purchasePrice: typed,
      });
    }
    const count = (await http().get('/api/v1/pricing/reviews/count').set(bearer(admin)).expect(200))
      .body as { total: number; decreases: number; noRule: number; repriced: number };
    expect(count.repriced).toBeGreaterThanOrEqual(1);
    expect(count.decreases + count.noRule + count.repriced).toBe(count.total);
    await answer(oil, { action: 'ACCEPTED' });
    expect(await price(oil)).toBe('1430.00');
    expect(await statusOf(doc.id, oil)).toMatchObject({ status: 'REVIEWED' });
  });

  it('holds a ruled price at a later price check until a person answers', async () => {
    const milk = await product('RPW сүү');
    const doc = await receive(ruled, milk, '10', '1000');
    expect(await price(milk)).toBe('1100.00');
    await recost(doc.id, '1200');
    expect(await price(milk)).toBe('1100.00');
    expect(await waiting(milk)).toMatchObject({
      reason: 'RECEIPT_REPRICED',
      currentPrice: '1100',
      proposedPrice: '1320',
      purchasePrice: '1200',
    });
    await answer(milk, { action: 'ACCEPTED' });
    expect(await price(milk)).toBe('1320.00');
    expect(await statusOf(doc.id, milk)).toMatchObject({ status: 'REVIEWED' });
  });

  it('says an older receipt’s price was replaced, also when it changes after its review', async () => {
    const soap = await product('RPW саван');
    const older = await receive(plain, soap, '10', '100');
    await answer(soap, { action: 'KEPT' });
    const newer = await receive(plain, soap, '10', '120');
    expect(await statusOf(older.id, soap)).toMatchObject({ status: 'REVIEWED' });
    await revise(older.id, soap, '10', '110');
    expect(await statusOf(older.id, soap)).toMatchObject({
      status: 'REPLACED',
      reviewedBy: null,
      previousBy: clerkName,
    });
    expect(await waiting(soap)).toMatchObject({ receiptId: newer.id, purchasePrice: '120' });
    expect(await statusOf(newer.id, soap)).toMatchObject({ status: 'WAITING' });
  });

  it('takes the price profile chosen with «Өөр үнэ»', async () => {
    const today = (
      await sql.query<{ d: string }>(
        `SELECT to_char((now() AT TIME ZONE 'Asia/Ulaanbaatar')::date, 'YYYY-MM-DD') AS d`,
      )
    ).rows[0]?.d;
    const made = await http()
      .post('/api/v1/price-profiles')
      .set(bearer(admin))
      .set(idempotency())
      .send({ name: 'RPW загвар', validFrom: today, ...PROFILE_BODY })
      .expect(201);
    const profileId = (made.body as { id: number }).id;
    const rice = await product('RPW будаа');
    await receive(plain, rice, '10', '1000');
    await answer(rice, { action: 'SET', price: '1400', profileId });
    expect(await price(rice)).toBe('1400.00');
    const row = (
      await sql.query<{ profile_id: string }>(
        `SELECT profile_id FROM product_prices WHERE product_id = $1 AND valid_to IS NULL`,
        [rice.id],
      )
    ).rows[0];
    // A bigint column comes back from pg as text.
    expect(row?.profile_id).toBe(String(profileId));
  });
});
