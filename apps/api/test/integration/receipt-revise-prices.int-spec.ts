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

interface ReviewJson {
  eventId: number;
  productId: number;
  reason: string;
  receiptId: number | null;
  currentPrice: string | null;
  proposedPrice: string | null;
  purchasePrice: string | null;
}
interface ReceiptJson {
  id: number;
  costingVersion: number;
  lines: {
    id: number;
    productId: number;
    enteredQty: string;
    printedUnitPrice?: string | null;
  }[];
}

/**
 * ADR-0363: an edit of a posted receipt that corrects a supplier's price reaches the price review
 * and the base price. The owner's cases (2026-12-15): flour bags typed per kilogram, eggs typed
 * per piece, both corrected on the posted receipt while «Үнэ хянах» kept the wrong price.
 */
describe('a posted receipt’s edit prices its products again', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let plain: number;
  let ruled: number;
  let categoryId: number;
  let pcsUom: number;
  let warehouseId: number;
  let sequence = 0;
  const http = () => request(app.getHttpServer());
  const pcs = (product: ProductJson) => unitOf(product, 'PCS').id;
  const product = async (name: string): Promise<ProductJson> => {
    const made = await catalogApi(app, admin).product({
      sku: String(9974100 + ++sequence),
      name,
      categoryId,
      baseUomId: pcsUom,
    });
    await inventoryApi(app, admin).setHome(made.id, warehouseId);
    return made;
  };
  const receive = async (
    supplierId: number,
    lines: { item: ProductJson; qty: string; price: string }[],
  ): Promise<ReceiptJson> => {
    const draft = await http()
      .post('/api/v1/receipts')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        supplierId,
        lines: lines.map((line) => ({
          productUnitId: pcs(line.item),
          enteredQty: line.qty,
          docUnitPrice: line.price,
        })),
      })
      .expect(201);
    const id = (draft.body as { id: number }).id;
    await postReceipt(app, admin, id);
    await costReceiptAsTyped(app, admin, id);
    return receipt(id);
  };
  const receipt = async (id: number): Promise<ReceiptJson> =>
    (await http().get(`/api/v1/receipts/${id}`).set(bearer(admin)).expect(200)).body as ReceiptJson;
  const revise = async (id: number, lines: Record<string, unknown>[]): Promise<ReceiptJson> =>
    (
      await http()
        .post(`/api/v1/receipts/${id}/revise`)
        .set(bearer(admin))
        .set(idempotency())
        .send({ reason: 'Үнэ буруу', lines })
        .expect(200)
    ).body as ReceiptJson;
  const lineOf = (doc: ReceiptJson, item: ProductJson) => {
    const line = doc.lines.find((row) => row.productId === item.id);
    if (!line) throw new Error(`receipt ${doc.id} has no line of product ${item.id}`);
    return line;
  };
  const waiting = async (item: ProductJson): Promise<ReviewJson | undefined> => {
    const found: ReviewJson[] = [];
    let cursor: number | null = null;
    do {
      const page = (
        await http()
          .get('/api/v1/pricing/reviews')
          .query({ limit: 200, ...(cursor ? { cursor } : {}) })
          .set(bearer(admin))
          .expect(200)
      ).body as { data: ReviewJson[]; nextCursor: number | null };
      found.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor);
    return found.find((row) => row.productId === item.id);
  };
  const price = async (item: ProductJson) =>
    (
      await sql.query<{ price: string }>(
        `SELECT warehouse_price::text AS price FROM product_prices
          WHERE product_id = $1 AND valid_to IS NULL`,
        [item.id],
      )
    ).rows[0]?.price ?? null;
  const phases = async (receiptId: number, item: ProductJson) =>
    (
      await sql.query<{ phase: string; reason: string | null }>(
        `SELECT phase, reason FROM base_price_events
          WHERE receipt_id = $1 AND product_id = $2 ORDER BY id`,
        [receiptId, item.id],
      )
    ).rows;

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    warehouseId = (await inventoryApi(app, admin).warehouse('RRP')).id;
    const partners = partnersApi(app, admin);
    plain = (await partners.supplier({ name: 'RRP дүрэмгүй' })).id;
    ruled = (await partners.supplier({ name: 'RRP дүрэмтэй' })).id;
    const catalog = catalogApi(app, admin);
    categoryId = await catalog.category('RRP гурил, өндөг');
    pcsUom = await catalog.uomId('PCS');
    // The ruled supplier: + 10 % on every product.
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

  it('shows the corrected price in the review of a supplier without a rule', async () => {
    // Eggs typed per piece: 3,600 pieces at 550 instead of 120 trays at 16,500.
    const eggs = await product('RRP өндөг 30ш');
    const posted = await receive(plain, [{ item: eggs, qty: '3600', price: '550' }]);
    const wrong = await waiting(eggs);
    expect(wrong).toMatchObject({
      reason: 'RULE_NOT_CONFIGURED',
      receiptId: posted.id,
      purchasePrice: '550',
    });

    const fixed = await revise(posted.id, [
      {
        lineId: lineOf(posted, eggs).id,
        productUnitId: pcs(eggs),
        enteredQty: '120',
        unitPrice: '16500',
      },
    ]);
    expect(lineOf(fixed, eggs).printedUnitPrice).toBe('16500.00');
    const right = await waiting(eggs);
    expect(right).toMatchObject({
      reason: 'RULE_NOT_CONFIGURED',
      receiptId: posted.id,
      purchasePrice: '16500',
    });
    expect(right?.eventId).not.toBe(wrong?.eventId);
    // The wrong price no longer waits: answering it is refused.
    await http()
      .post(`/api/v1/pricing/reviews/${wrong?.eventId}`)
      .set(bearer(admin))
      .send({ action: 'KEPT' })
      .expect(409);

    // A corrected count alone leaves the price, and the review, as they are.
    const counted = await revise(posted.id, [
      { lineId: lineOf(fixed, eggs).id, productUnitId: pcs(eggs), enteredQty: '121' },
    ]);
    expect(lineOf(counted, eggs).printedUnitPrice).toBe('16500.00');
    expect((await waiting(eggs))?.eventId).toBe(right?.eventId);
    expect(await phases(posted.id, eggs)).toEqual([
      { phase: 'FIRST_PRICED', reason: 'RULE_NOT_CONFIGURED' },
      { phase: 'REVISED', reason: 'RULE_NOT_CONFIGURED' },
    ]);

    // A person sets the price; a later change of the receipt's price asks again (ADR-0368) and
    // leaves the person's price in force.
    await http()
      .post(`/api/v1/pricing/reviews/${right?.eventId}`)
      .set(bearer(admin))
      .send({ action: 'SET', price: '19000' })
      .expect(204);
    await revise(posted.id, [
      {
        lineId: lineOf(counted, eggs).id,
        productUnitId: pcs(eggs),
        enteredQty: '121',
        unitPrice: '16600',
      },
    ]);
    expect(await waiting(eggs)).toMatchObject({
      reason: 'RULE_NOT_CONFIGURED',
      currentPrice: '19000',
      purchasePrice: '16600',
    });
    expect(await price(eggs)).toBe('19000.00');
  });

  it('prices a ruled supplier’s product from the corrected price', async () => {
    const flour = await product('RRP гурил 25кг');
    await receive(ruled, [{ item: flour, qty: '10', price: '50000' }]);
    expect(await price(flour)).toBe('55000.00');
    // The bag typed per kilogram: 250 at 2,000 instead of 10 at 60,000.
    const posted = await receive(ruled, [{ item: flour, qty: '250', price: '2000' }]);
    expect(await price(flour)).toBe('55000.00');
    expect(await waiting(flour)).toMatchObject({
      reason: 'PRICE_DECREASE',
      currentPrice: '55000',
      proposedPrice: '2200',
      purchasePrice: '2000',
    });

    // Corrected: the dearer bag raises the price at once, nothing waits.
    const fixed = await revise(posted.id, [
      {
        lineId: lineOf(posted, flour).id,
        productUnitId: pcs(flour),
        enteredQty: '10',
        unitPrice: '60000',
      },
    ]);
    expect(await price(flour)).toBe('66000.00');
    expect(await waiting(flour)).toBeUndefined();

    // Corrected again, lower: the price stays and the new proposal waits.
    await revise(posted.id, [
      {
        lineId: lineOf(fixed, flour).id,
        productUnitId: pcs(flour),
        enteredQty: '10',
        unitPrice: '52000',
      },
    ]);
    expect(await price(flour)).toBe('66000.00');
    expect(await waiting(flour)).toMatchObject({
      reason: 'PRICE_DECREASE',
      receiptId: posted.id,
      currentPrice: '66000',
      proposedPrice: '57200',
      purchasePrice: '52000',
    });
  });

  it('follows an edit of a costed receipt', async () => {
    const rice = await product('RRP будаа 10кг');
    const posted = await receive(plain, [{ item: rice, qty: '100', price: '3000' }]);
    expect(await waiting(rice)).toMatchObject({ purchasePrice: '3000' });
    const fixed = await revise(posted.id, [
      {
        lineId: lineOf(posted, rice).id,
        productUnitId: pcs(rice),
        enteredQty: '10',
        unitPrice: '30000',
      },
    ]);
    expect(fixed.costingVersion).toBe(2);
    expect(await waiting(rice)).toMatchObject({ receiptId: posted.id, purchasePrice: '30000' });
  });

  it('counts only the lines that stand in the receipts’ list', async () => {
    const amount = async (id: number) => {
      const page = (
        await http()
          .get('/api/v1/receipts')
          .query({ supplierId: plain, limit: 200 })
          .set(bearer(admin))
          .expect(200)
      ).body as { data: { id: number; netAmount: string | null }[] };
      return page.data.find((row) => row.id === id)?.netAmount;
    };
    const tea = await product('RRP цай');
    const coffee = await product('RRP кофе');
    const posted = await receive(plain, [
      { item: tea, qty: '100', price: '3000' },
      { item: coffee, qty: '10', price: '500' },
    ]);
    expect(await amount(posted.id)).toBe('305000.00');
    // The tea was typed per piece (the same money), then the coffee is taken out.
    const fixed = await revise(posted.id, [
      {
        lineId: lineOf(posted, tea).id,
        productUnitId: pcs(tea),
        enteredQty: '10',
        unitPrice: '30000',
      },
      { lineId: lineOf(posted, coffee).id, productUnitId: pcs(coffee), enteredQty: '10' },
    ]);
    expect(await amount(posted.id)).toBe('305000.00');
    await revise(posted.id, [
      { lineId: lineOf(fixed, tea).id, productUnitId: pcs(tea), enteredQty: '10' },
    ]);
    expect(await amount(posted.id)).toBe('300000.00');
  });

  it('drops a removed product from the review and brings in an added one', async () => {
    const kept = await product('RRP үлдэх');
    const gone = await product('RRP хасагдах');
    const added = await product('RRP нэмэгдэх');
    const posted = await receive(plain, [
      { item: kept, qty: '5', price: '1000' },
      { item: gone, qty: '5', price: '2000' },
    ]);
    const keptReview = await waiting(kept);
    expect(await waiting(gone)).toMatchObject({ purchasePrice: '2000' });

    const fixed = await revise(posted.id, [
      { lineId: lineOf(posted, kept).id, productUnitId: pcs(kept), enteredQty: '5' },
      { productUnitId: pcs(added), enteredQty: '4', unitPrice: '700' },
    ]);
    expect(await waiting(gone)).toBeUndefined();
    expect(await waiting(added)).toMatchObject({
      reason: 'RULE_NOT_CONFIGURED',
      receiptId: posted.id,
      purchasePrice: '700',
    });
    // The untouched line's product keeps its own waiting event.
    expect((await waiting(kept))?.eventId).toBe(keptReview?.eventId);

    // Brought back at another price: it waits again, with that price.
    await revise(posted.id, [
      { lineId: lineOf(fixed, kept).id, productUnitId: pcs(kept), enteredQty: '5' },
      { lineId: lineOf(fixed, added).id, productUnitId: pcs(added), enteredQty: '4' },
      { productUnitId: pcs(gone), enteredQty: '5', unitPrice: '2100' },
    ]);
    expect(await waiting(gone)).toMatchObject({ receiptId: posted.id, purchasePrice: '2100' });
  });

  it('leaves the price to a later receipt of the product', async () => {
    const sugar = await product('RRP элсэн чихэр');
    const older = await receive(plain, [{ item: sugar, qty: '10', price: '100' }]);
    const newer = await receive(plain, [{ item: sugar, qty: '10', price: '120' }]);
    const review = await waiting(sugar);
    expect(review).toMatchObject({ receiptId: newer.id, purchasePrice: '120' });
    await revise(older.id, [
      {
        lineId: lineOf(older, sugar).id,
        productUnitId: pcs(sugar),
        enteredQty: '10',
        unitPrice: '110',
      },
    ]);
    expect((await waiting(sugar))?.eventId).toBe(review?.eventId);
    // The change is only written down: the later receipt's price stands.
    expect(await phases(older.id, sugar)).toEqual([
      { phase: 'FIRST_PRICED', reason: 'RULE_NOT_CONFIGURED' },
      { phase: 'REVISED', reason: 'LATER_RECEIPT' },
    ]);
  });
});
