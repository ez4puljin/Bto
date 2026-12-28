import type { NestExpressApplication } from '@nestjs/platform-express';
import { Decimal } from '@tugeel/shared/money';
import type { Client } from 'pg';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { inTransaction } from '../../src/common/db/transaction';
import { systemActor } from '../../src/modules/identity';
import { RevisedReceiptRepairService } from '../../src/modules/pricing/services/revised-receipt-repair.service';
import { SupplierPricingService } from '../../src/modules/pricing/services/supplier-pricing.service';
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
  receiptId: number | null;
  purchasePrice: string | null;
}
interface ReceiptJson {
  id: number;
  number: string;
  postedAt: string | null;
  lines: { id: number; productId: number; printedUnitPrice?: string | null }[];
}

/**
 * The one-time repair of receipts edited before ADR-0363. The state such an edit left is made by
 * hand: an edit of the count (which keeps the printed reference and writes no event), then the
 * corrected price put on the new line directly, as the old edit did.
 */
describe('the repair of receipts edited before ADR-0363', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let supplierId: number;
  let categoryId: number;
  let pcsUom: number;
  let warehouseId: number;
  let sequence = 0;
  const actor = systemActor('cli:revised-receipt-prices');
  const http = () => request(app.getHttpServer());
  const pcs = (product: ProductJson) => unitOf(product, 'PCS').id;
  const repair = () => app.get(RevisedReceiptRepairService);
  const product = async (name: string): Promise<ProductJson> => {
    const made = await catalogApi(app, admin).product({
      sku: String(9975100 + ++sequence),
      name,
      categoryId,
      baseUomId: pcsUom,
    });
    await inventoryApi(app, admin).setHome(made.id, warehouseId);
    return made;
  };
  const receipt = async (id: number): Promise<ReceiptJson> =>
    (await http().get(`/api/v1/receipts/${id}`).set(bearer(admin)).expect(200)).body as ReceiptJson;
  const receive = async (item: ProductJson, qty: string, price?: string): Promise<ReceiptJson> => {
    const draft = await http()
      .post('/api/v1/receipts')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        supplierId,
        lines: [
          {
            productUnitId: pcs(item),
            enteredQty: qty,
            ...(price === undefined ? {} : { docUnitPrice: price }),
          },
        ],
      })
      .expect(201);
    const id = (draft.body as { id: number }).id;
    await postReceipt(app, admin, id);
    // Before ADR-0384 the posting itself priced the products; the receipts repaired are of then.
    const doc = await receipt(id);
    await inTransaction(app.get<Db>(DB), (tx) =>
      app.get(SupplierPricingService).applyInTx(tx, actor, {
        receiptId: id,
        receiptNumber: doc.number,
        supplierId,
        postedAt: new Date(doc.postedAt ?? ''),
        phase: 'POST',
        lines: doc.lines.map((line) => ({
          receiptLineId: line.id,
          productId: item.id,
          qtyBase: new Decimal(qty),
          printedUnitPriceBase: price === undefined ? null : new Decimal(price),
          printedPriceAmount: price === undefined ? null : new Decimal(price),
          printedPriceQtyBase: price === undefined ? null : new Decimal(1),
        })),
      }),
    );
    return doc;
  };
  /** An edit as it was before ADR-0363: the new count and price, the old printed reference. */
  const oldEdit = async (
    doc: ReceiptJson,
    item: ProductJson,
    qty: string,
    price: string | null,
  ): Promise<ReceiptJson> => {
    const edited = (
      await http()
        .post(`/api/v1/receipts/${doc.id}/revise`)
        .set(bearer(admin))
        .set(idempotency())
        .send({
          reason: 'Тоо буруу',
          lines: [{ lineId: doc.lines[0]?.id, productUnitId: pcs(item), enteredQty: qty }],
        })
        .expect(200)
    ).body as ReceiptJson;
    if (price !== null) {
      await sql.query(
        `UPDATE goods_receipt_lines
            SET doc_unit_price = $2::numeric, doc_amount = round($2::numeric * entered_qty, 2)
          WHERE id = $1`,
        [edited.lines[0]?.id, price],
      );
    }
    return receipt(doc.id);
  };
  /** The product's newest price event, read directly: the review hides unchecked receipts. */
  const waiting = async (item: ProductJson): Promise<ReviewJson | undefined> => {
    const { rows } = await sql.query<{
      id: number;
      receipt_id: number;
      printed: string | null;
    }>(
      `SELECT e.id::int, e.receipt_id::int, e.printed_unit_price_base::text AS printed
         FROM base_price_states s JOIN base_price_events e ON e.id = s.last_event_id
        WHERE s.product_id = $1`,
      [item.id],
    );
    const row = rows[0];
    if (!row) return undefined;
    return {
      eventId: row.id,
      productId: item.id,
      receiptId: row.receipt_id,
      purchasePrice: row.printed === null ? null : new Decimal(row.printed).toFixed(),
    };
  };

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('admin');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    warehouseId = (await inventoryApi(app, admin).warehouse('RRR')).id;
    supplierId = (await partnersApi(app, admin).supplier({ name: 'RRR дүрэмгүй' })).id;
    const catalog = catalogApi(app, admin);
    categoryId = await catalog.category('RRR засвар');
    pcsUom = await catalog.uomId('PCS');
  });
  afterAll(async () => {
    if (app) await expectReconciled(app);
    await sql?.end();
    await app?.close();
  });

  it('shows the corrected price after the repair, writes nothing in a dry run, and runs once', async () => {
    // Eggs typed per piece, corrected by an old edit: the line says 16,500, the review 550.
    const eggs = await product('RRR өндөг 30ш');
    const stale = await oldEdit(await receive(eggs, '3600', '550'), eggs, '120', '16500');
    expect(stale.lines[0]?.printedUnitPrice).toBe('550.00');
    const wrong = await waiting(eggs);
    expect(wrong).toMatchObject({ receiptId: stale.id, purchasePrice: '550' });
    // A later receipt holds this product's price: its older receipt's line is corrected only.
    const sugar = await product('RRR элсэн чихэр');
    const older = await oldEdit(await receive(sugar, '100', '10'), sugar, '10', '100');
    const newer = await receive(sugar, '10', '120');
    // A line without a price is left alone.
    const plain = await product('RRR үнэгүй мөр');
    const unpriced = await oldEdit(await receive(plain, '5'), plain, '4', null);
    const receiptNumbers = [stale.number, older.number, newer.number, unpriced.number];

    const dry = await repair().run(actor, { dryRun: true, receiptNumbers });
    expect(dry.applied).toBe(false);
    expect(dry.rows).toEqual([
      expect.objectContaining({
        receiptNumber: stale.number,
        productId: eggs.id,
        outcome: 'REPRICED',
        priceBefore: '550',
        priceAfter: '16500',
        eventKind: 'SKIPPED',
        linesFixed: 1,
      }),
      expect.objectContaining({
        receiptNumber: older.number,
        productId: sugar.id,
        outcome: 'REPRICED',
        priceAfter: '100',
        linesFixed: 1,
      }),
      expect.objectContaining({
        receiptNumber: unpriced.number,
        productId: plain.id,
        outcome: 'LEFT',
        linesFixed: 0,
      }),
    ]);
    // Nothing was written.
    expect((await receipt(stale.id)).lines[0]?.printedUnitPrice).toBe('550.00');
    expect((await waiting(eggs))?.eventId).toBe(wrong?.eventId);

    const done = await repair().run(actor, { dryRun: false, receiptNumbers });
    expect(done.applied).toBe(true);
    expect(done.rows).toEqual(dry.rows);
    expect((await receipt(stale.id)).lines[0]?.printedUnitPrice).toBe('16500.00');
    const right = await waiting(eggs);
    expect(right).toMatchObject({ receiptId: stale.id, purchasePrice: '16500' });
    expect(right?.eventId).not.toBe(wrong?.eventId);
    expect((await receipt(older.id)).lines[0]?.printedUnitPrice).toBe('100.00');
    expect(await waiting(sugar)).toMatchObject({ receiptId: newer.id, purchasePrice: '120' });
    expect(await waiting(plain)).toMatchObject({ receiptId: unpriced.id, purchasePrice: null });
    const audit = await sql.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_log
        WHERE actor_label = 'cli:revised-receipt-prices' AND action = 'REPAIR'
          AND entity = 'goods_receipts' AND entity_id = ANY($1)`,
      [[String(stale.id), String(older.id)]],
    );
    expect(audit.rows[0]?.n).toBe(2);

    // A second run finds only the line it leaves alone.
    const again = await repair().run(actor, { dryRun: false, receiptNumbers });
    expect(again.rows.map((row) => row.outcome)).toEqual(['LEFT']);
    expect((await waiting(eggs))?.eventId).toBe(right?.eventId);
  });

  it('prices a costed receipt by its own price only when asked, and leaves its line frozen', async () => {
    const eggs = await product('RRR баталсан өндөг 30ш');
    const doc = await oldEdit(await receive(eggs, '3600', '550'), eggs, '120', '16500');
    await costReceiptAsTyped(app, admin, doc.id);
    expect((await waiting(eggs))?.purchasePrice).toBe('550');
    const named = { receiptNumbers: [doc.number] };

    const plain = await repair().run(actor, { dryRun: false, ...named });
    expect(plain.rows).toEqual([
      expect.objectContaining({ outcome: 'LINE_ONLY', priceAfter: null, linesFrozen: 1 }),
    ]);
    expect((await waiting(eggs))?.purchasePrice).toBe('550');

    await expect(repair().run(actor, { dryRun: true, costedByOwnPrice: true })).rejects.toThrow(
      'only by number',
    );
    const done = await repair().run(actor, { dryRun: false, costedByOwnPrice: true, ...named });
    expect(done.rows).toEqual([
      expect.objectContaining({
        productId: eggs.id,
        outcome: 'REPRICED',
        priceBefore: '550',
        priceAfter: '16500',
        eventKind: 'SKIPPED',
        linesFixed: 0,
        linesFrozen: 1,
      }),
    ]);
    const right = await waiting(eggs);
    expect(right).toMatchObject({ receiptId: doc.id, purchasePrice: '16500' });
    expect((await receipt(doc.id)).lines[0]?.printedUnitPrice).toBe('550.00');

    const again = await repair().run(actor, { dryRun: false, costedByOwnPrice: true, ...named });
    expect(again.rows.map((row) => row.outcome)).toEqual(['LINE_ONLY']);
    expect((await waiting(eggs))?.eventId).toBe(right?.eventId);
  });
});
