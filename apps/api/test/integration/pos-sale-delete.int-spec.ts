import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import { businessDate } from '@tugeel/shared/time';
import { ArLedgerService } from '../../src/modules/finance';
import { CustomerNotifier } from '../../src/modules/notifications';
import { connectAs, createHttpApp } from '../harness/apps';
import { idempotency, type ProductJson } from '../harness/catalog';
import { appStore } from '../harness/customer-app';
import { financeApi } from '../harness/finance';
import { expectReconciled } from '../harness/inventory';
import { type CustomerJson, partnersApi } from '../harness/partners';
import {
  posActors,
  posApi,
  posStore,
  saleDoc,
  saleEvent,
  type ShiftJson,
  shiftCloseEvent,
} from '../harness/pos';

/**
 * «Кассын баримт устгах» (ADR-0367, owner 2026-12-15): a till's sale deleted at the office with a
 * reason leaves the stock, the books and the lists for «Архив», nothing reversed; a closed shift's
 * close is booked again without it (a hand-over already made stays); a replay of it from the edge
 * never brings it back. The till party is named as on the owner's chart (ADR-0300).
 * A sale on credit takes its invoice and the customer's debt along (ADR-0382).
 * Synthetic data only; the roles go back at the end for the other tests of this worker's database.
 */
describe('pos sale delete (ADR-0367)', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let actors: Awaited<ReturnType<typeof posActors>>;
  let store: Awaited<ReturnType<typeof posStore>>;
  let cola: ProductJson; // 1300 at the till
  let restore: () => Promise<void>;
  let shiftClientId: string;
  let shiftId: number;

  const count = async (query: string, params: unknown[]): Promise<number> =>
    Number.parseInt((await sql.query<{ n: string }>(query, params)).rows[0]?.n ?? '-1', 10);
  const onHand = async (): Promise<string | undefined> =>
    (
      await sql.query<{ on_hand: string }>(
        'SELECT on_hand::text FROM warehouse_stock WHERE product_id = $1 AND warehouse_id = $2',
        [cola.id, store.store.id],
      )
    ).rows[0]?.on_hand;
  const traces = async (saleId: number) => ({
    sale: await count('SELECT count(*)::text AS n FROM pos_sales WHERE id = $1', [saleId]),
    ledger: await count(
      `SELECT count(*)::text AS n FROM stock_ledger WHERE doc_type = 'POS' AND doc_id = $1`,
      [saleId],
    ),
    books: await count(
      `SELECT count(*)::text AS n FROM fin.documents
        WHERE source_doc_type = 'STOCK' AND source_doc_id LIKE 'POS:' || $1::text || ':%'`,
      [saleId],
    ),
  });
  const sell = async (qty: string): Promise<{ id: number; event: Record<string, unknown> }> => {
    const number = store.nextNumber();
    const event = saleEvent(
      saleDoc(
        [{ product: cola, qty }],
        {
          tillCode: store.till.code,
          shiftClientId,
          cashierUserId: store.cashierId,
          number,
        },
        store.retailPrice,
      ),
    );
    const [outcome] = await store.replay([event]);
    if (outcome?.status !== 'APPLIED' || outcome.id === null) {
      throw new Error(`sale: ${JSON.stringify(outcome)}`);
    }
    return { id: outcome.id, event };
  };
  const remove = (id: number, reason: unknown, token = actors.admin) =>
    posApi(app, token)
      .http()
      .post(`/api/v1/pos/sales/${id}/delete`)
      .set(posApi(app, token).auth)
      .send({ reason });

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('migrator');
    actors = await posActors(app);
    store = await posStore(app, actors.admin, 'SD');
    cola = await store.product('9801', 'Кола', '1000', '20');
    const finance = financeApi(app, actors.admin);
    const posCash = await finance.account('100102');
    const card = await finance.account('120301');
    const account = async (code: string, name: string) =>
      (
        await finance
          .createAccount({ code, name, kind: 'ASSET', journal: 'RECEIVABLE_PAYABLE' })
          .expect(201)
      ).body as { id: number; code: string };
    const cashier = await account('120196', 'Кассир бэлэн борлуулалт (устгал)');
    const pos = await account('120197', 'Кассир посын борлуулалт (устгал)');
    await finance.setRole(posCash.id, null).expect(200);
    await finance.setRole(cashier.id, 'POS_CASH').expect(200);
    await finance.setRole(card.id, null).expect(200);
    await finance.setRole(pos.id, 'CARD_CLEARING').expect(200);
    const party = await partnersApi(app, actors.admin).customer({ name: 'Касс SD (тест)' });
    await store.pos.setSettings({ tillPartyCustomerId: party.id }).expect(200);
    restore = async () => {
      await finance.setRole(cashier.id, null).expect(200);
      await finance.setRole(posCash.id, 'POS_CASH').expect(200);
      await finance.setRole(pos.id, null).expect(200);
      await finance.setRole(card.id, 'CARD_CLEARING').expect(200);
      await store.pos.setSettings({ tillPartyCustomerId: null }).expect(200);
    };
    const opened = await store.openShift('50000');
    shiftClientId = opened.clientId;
    shiftId = opened.shift.id;
  });
  afterAll(async () => {
    await restore();
    await expectReconciled(app);
    await sql.end();
    await app.close();
  });

  it('takes a sale of an open shift out of stock, books and lists, and keeps it out', async () => {
    const doomed = await sell('3');
    await sell('1');
    expect(await onHand()).toBe('16.000');
    expect(await traces(doomed.id)).toMatchObject({ sale: 1, ledger: 1, books: 1 });
    const entriesBefore = await count('SELECT count(*)::text AS n FROM fin.journal_entries', []);

    // Only the right's holder (the admin), and only with a reason.
    await remove(doomed.id, 'Давхар', actors.office).expect(403);
    await remove(doomed.id, '   ').expect(422);
    const gone = (await remove(doomed.id, 'Давхар цохисон').expect(200)).body as {
      id: number;
      number: string;
      archiveId: number;
    };
    expect(gone.id).toBe(doomed.id);

    // Nothing reversed: the rows are gone and the stock is as if it was never sold.
    expect(await traces(doomed.id)).toEqual({ sale: 0, ledger: 0, books: 0 });
    expect(await onHand()).toBe('19.000');
    expect(await count('SELECT count(*)::text AS n FROM fin.journal_entries', [])).toBe(
      entriesBefore - 1,
    );
    await store.pos.http().get(`/api/v1/pos/sales/${doomed.id}`).set(store.pos.auth).expect(404);
    const listed = await store.pos.sales({ tillId: store.till.id });
    expect(listed.data.map((sale) => sale.id)).not.toContain(doomed.id);
    expect((await store.pos.shift(shiftId)).salesTotal).toBe('1300.00');

    // «Архив» holds the copy, the audit log a line.
    type Archived = { id: number; kind: string; number: string; reason: string; lines: number };
    const archive = (await store.pos.http().get('/api/v1/archive').set(store.pos.auth).expect(200))
      .body as Archived[];
    expect(archive.find((row) => row.id === gone.archiveId)).toEqual(
      expect.objectContaining({
        kind: 'POS_SALE',
        number: gone.number,
        reason: 'Давхар цохисон',
        lines: 1,
      }),
    );
    expect(
      await count(
        `SELECT count(*)::text AS n FROM audit_log
          WHERE entity = 'pos_sales' AND entity_id = $1::text AND action = 'DELETE'`,
        [doomed.id],
      ),
    ).toBe(1);

    // The edge sends it again: answered as taken, never back.
    const [again] = await store.replay([doomed.event]);
    expect(again?.status).not.toBe('REJECTED');
    expect(await traces(doomed.id)).toEqual({ sale: 0, ledger: 0, books: 0 });
    expect(await onHand()).toBe('19.000');
    await remove(doomed.id, 'Дахин').expect(404);
  });

  it('books a closed shift again without the deleted sale', async () => {
    const doomed = await sell('2');
    const [closed] = await store.replay([
      shiftCloseEvent({ shiftClientId, countedCash: '53900', floatKept: '50000' }),
    ]);
    expect(closed?.status).toBe('APPLIED');
    const before = await store.pos.shift(shiftId);
    expect(before).toMatchObject({ status: 'CLOSED', salesTotal: '3900.00', variance: '0.00' });

    await remove(doomed.id, 'Туршилтын баримт').expect(200);
    expect(await onHand()).toBe('19.000');
    const after = await store.pos.shift(shiftId);
    // The drawer's count stays; what the sales say it should hold is lower, so it is over.
    expect(after).toMatchObject({
      status: 'CLOSED',
      salesTotal: '1300.00',
      expectedCash: '51300.00',
      countedCash: '53900.00',
      variance: '2600.00',
    });
    expect(after.journalNumber).toMatch(/^Ж-/);
    expect(
      await count(
        `SELECT count(*)::text AS n FROM fin.documents
          WHERE source_doc_type = 'POS_SHIFT' AND source_doc_id = $1::text`,
        [shiftId],
      ),
    ).toBe(1);
  });

  it('deletes a sale of a handed-over shift: the cash handed in stays, the count is over', async () => {
    const kept = (await store.pos.sales({ tillId: store.till.id })).data[0];
    expect(kept).toBeDefined();
    const cashBox = await financeApi(app, actors.admin).cashBox('SD-CASH');
    const handed = (
      await posApi(app, actors.accountant)
        .handover(shiftId, { moneyAccountId: cashBox.id })
        .expect(200)
    ).body as ShiftJson;
    expect(handed.status).toBe('HANDED_OVER');
    await remove(kept?.id ?? 0, 'Хожуу').expect(200);
    expect(await traces(kept?.id ?? 0)).toEqual({ sale: 0, ledger: 0, books: 0 });
    expect(await onHand()).toBe('20.000');
    expect(await store.pos.shift(shiftId)).toMatchObject({
      status: 'HANDED_OVER',
      salesTotal: '0.00',
      expectedCash: '50000.00',
      countedCash: '53900.00',
      variance: '3900.00',
    });
  });

  describe('a sale on credit (ADR-0382)', () => {
    let finance: ReturnType<typeof financeApi>;
    let cashBoxId: number;
    let shop: CustomerJson;

    interface CreditSale {
      id: number;
      number: string;
      invoiceId: number;
      event: Record<string, unknown>;
    }

    /** Sells on the customer's credit: wholly, or with `cash` of it paid at the till. */
    const sellOnCredit = async (qty: string, cash = 0, buyer = shop): Promise<CreditSale> => {
      const doc = saleDoc(
        [{ product: cola, qty }],
        {
          tillCode: store.till.code,
          shiftClientId,
          cashierUserId: store.cashierId,
          number: store.nextNumber(),
        },
        store.retailPrice,
      );
      const total = Number.parseFloat(String(doc.total));
      const event = saleEvent({
        ...doc,
        tenders: [
          ...(cash > 0 ? [{ kind: 'CASH', amount: cash.toFixed(2), tendered: null }] : []),
          { kind: 'CREDIT', amount: (total - cash).toFixed(2), tendered: null },
        ],
        customerId: buyer.id,
      });
      const [outcome] = await store.replay([event]);
      if (outcome?.status !== 'APPLIED' || outcome.id === null) {
        throw new Error(`credit sale: ${JSON.stringify(outcome)}`);
      }
      const sale = (await store.pos.sale(outcome.id)) as unknown as { invoiceId: number };
      return { id: outcome.id, number: String(doc.number), invoiceId: sale.invoiceId, event };
    };
    /** Everything a credit sale moves: the same before it and after its deletion. */
    const state = async () => {
      const { rows } = await sql.query<Record<string, string>>(
        `SELECT w.on_hand::text, w.sellable_on_hand::text, w.avg_cost::text,
                (SELECT sum(c.qty_left * c.unit_cost)::numeric(18,2)::text FROM stock_cost_layers c
                  WHERE c.product_id = w.product_id AND c.warehouse_id = w.warehouse_id) AS value,
                (SELECT count(*)::text FROM invoices) AS invoices,
                (SELECT count(*)::text FROM invoice_lines) AS invoice_lines,
                (SELECT count(*)::text FROM fin.documents) AS documents,
                (SELECT count(*)::text FROM fin.journal_entries) AS entries,
                (SELECT count(*)::text FROM fin.journal_lines) AS lines,
                (SELECT count(*)::text FROM fin.open_items) AS items,
                (SELECT count(*)::text FROM fin.intake_requests) AS requests,
                (SELECT coalesce(sum(debit - credit), 0)::text FROM fin.journal_lines) AS books
           FROM warehouse_stock w WHERE w.product_id = $1 AND w.warehouse_id = $2`,
        [cola.id, store.store.id],
      );
      const feed = (
        await store.pos
          .http()
          .get('/api/v1/pos/sync/customers')
          .set('Authorization', `Bearer ${store.edgeToken}`)
          .expect(200)
      ).body as { feed: { customers: { id: number }[] } };
      return {
        rows,
        balance: (await finance.balance(shop.id)).balance,
        statement: (await finance.ledger(shop.id)).data,
        // What the tills are told of the customer: the exposure follows by itself.
        feed: feed.feed.customers.find((row) => row.id === shop.id),
      };
    };
    const reconciled = async () =>
      expect((await app.get(ArLedgerService).reconcile('MANUAL')).status).toBe('OK');
    const refused = async (sale: CreditSale, code: string) => {
      const res = await remove(sale.id, 'Буруу').expect(409);
      const body = res.body as { code: string; params?: Record<string, string> };
      expect(body.code).toBe(code);
      expect(await finance.invoice(sale.invoiceId)).toMatchObject({ id: sale.invoiceId });
      expect(await traces(sale.id)).toMatchObject({ sale: 1, books: 1 });
      return body;
    };
    const pay = async (sale: CreditSale, amount: string) =>
      (
        await finance
          .payment({
            kind: 'CUSTOMER_PAYMENT',
            moneyAccountId: cashBoxId,
            customerId: shop.id,
            amount,
            paidOn: businessDate(),
            allocations: [{ invoiceId: sale.invoiceId, amount }],
          })
          .expect(201)
      ).body as { id: number; number: string };
    const post = (path: string, body: Record<string, unknown>) =>
      store.pos.http().post(`/api/v1${path}`).set(store.pos.auth).set(idempotency()).send(body);

    beforeAll(async () => {
      finance = financeApi(app, actors.admin);
      cashBoxId = (await finance.cashBox('SDC-CASH')).id;
      shop = await partnersApi(app, actors.admin).customer({ name: 'Зээлийн дэлгүүр SD' });
      await store.restock(cola, '60');
      const opened = await store.openShift('50000', 2);
      shiftClientId = opened.clientId;
      shiftId = opened.shift.id;
    });
    afterEach(reconciled);

    it('leaves an open shift with its invoice, its debt and its books, and stays out', async () => {
      const before = await state();
      const doomed = await sellOnCredit('3');
      expect((await finance.balance(shop.id)).balance).toBe('3900.00');
      expect(await state()).not.toEqual(before);
      const gone = (await remove(doomed.id, 'Буруу харилцагч').expect(200)).body as {
        archiveId: number;
      };
      expect(await state()).toEqual(before);
      expect(await traces(doomed.id)).toEqual({ sale: 0, ledger: 0, books: 0 });
      await finance
        .http()
        .get(`/api/v1/invoices/${doomed.invoiceId}`)
        .set(finance.auth)
        .expect(404);

      const archive = (await store.pos.http().get('/api/v1/archive').set(store.pos.auth)).body as {
        id: number;
      }[];
      expect(archive.find((row) => row.id === gone.archiveId)).toMatchObject({
        kind: 'POS_SALE',
        number: doomed.number,
        docDate: businessDate(),
        party: 'Зээлийн дэлгүүр SD',
        amount: '3900.00',
        reason: 'Буруу харилцагч',
        archivedBy: expect.any(String),
      });
      const { rows } = await sql.query<{ invoice: string; lines: number; docs: string[] }>(
        `SELECT payload->'sale'->'invoice'->>'id' AS invoice,
                jsonb_array_length(payload->'sale'->'invoiceLines') AS lines,
                (SELECT array_agg(d->>'source_doc_type' ORDER BY 1)
                   FROM jsonb_array_elements(payload->'books') b,
                        jsonb_array_elements(b->'documents') d) AS docs
           FROM archived_documents WHERE id = $1`,
        [gone.archiveId],
      );
      expect(rows[0]).toEqual({
        invoice: String(doomed.invoiceId),
        lines: 1,
        docs: expect.arrayContaining(['SALES_INVOICE', 'STOCK']),
      });
      expect(
        await count(
          `SELECT count(*)::text AS n FROM audit_log WHERE action = 'DELETE'
            AND ((entity = 'pos_sales' AND entity_id = $1::text)
              OR (entity = 'invoices' AND entity_id = $2::text))`,
          [doomed.id, doomed.invoiceId],
        ),
      ).toBe(1);

      // The edge sends it again: neither the sale nor its invoice comes back.
      const [again] = await store.replay([doomed.event]);
      expect(again?.status).not.toBe('REJECTED');
      expect(await state()).toEqual(before);
    });

    it('leaves a sale partly on credit, its cash part out of the drawer too', async () => {
      const before = await state();
      const drawer = (await store.pos.shift(shiftId)).expectedCash;
      const doomed = await sellOnCredit('2', 1000);
      expect((await finance.balance(shop.id)).balance).toBe('1600.00');
      // The nightly reconcile counts the till party's item into the invoice's open amount too
      // (ADR-0300); the sale can still be deleted after it.
      await app.get(ArLedgerService).reconcile('NIGHTLY');
      await remove(doomed.id, 'Давхар').expect(200);
      expect(await state()).toEqual(before);
      expect((await store.pos.shift(shiftId)).expectedCash).toBe(drawer);
    });

    it('takes the customer app’s reminders of the invoice along', async () => {
      const app1 = await appStore(app, actors.admin, { name: 'Апптай дэлгүүр SD' });
      const doomed = await sellOnCredit('1', 0, {
        id: app1.customerId,
      } as CustomerJson);
      const due = await sql.query<{ due: string }>(
        'SELECT due_date::text AS due FROM invoices WHERE id = $1',
        [doomed.invoiceId],
      );
      await app.get(CustomerNotifier).remindInvoices(due.rows[0]?.due);
      const told = async () =>
        (
          (await app1.api.get('/notifications').expect(200)).body as {
            data: { invoiceId: number | null }[];
          }
        ).data.filter((row) => row.invoiceId === doomed.invoiceId).length;
      expect(await told()).toBe(1);
      await remove(doomed.id, 'Буруу').expect(200);
      expect(await told()).toBe(0);
      expect((await app1.api.get('/invoices').expect(200)).body).toEqual([]);
      await app1.api.get('/account').expect(200);
    });

    it('refuses a paid debt until the payment is deleted, and for good once one is voided', async () => {
      const before = await state();
      const sale = await sellOnCredit('2');
      for (const amount of ['1000', '2600']) {
        const payment = await pay(sale, amount);
        const body = await refused(sale, 'POS_SALE_DELETE_CREDIT_PAID');
        expect(body.params?.documents).toBe(payment.number);
        await store.pos
          .http()
          .post(`/api/v1/payments/${payment.id}/delete`)
          .set(store.pos.auth)
          .send({ reason: 'Буруу төлбөр' })
          .expect(200);
      }
      await remove(sale.id, 'Буруу').expect(200);
      expect(await state()).toEqual(before);

      const kept = await sellOnCredit('1');
      const voided = await pay(kept, '1300');
      await finance.voidPayment(voided.id, 'Цуцлав').expect(200);
      await refused(kept, 'POS_SALE_DELETE_CREDIT');
    });

    it('refuses goods returned at the till, at the office and by the accountant', async () => {
      const atTill = await sellOnCredit('2');
      const [back] = await store.replay([
        saleEvent({
          ...saleDoc(
            [{ product: cola, qty: '1', refundsLineNo: 1 }],
            {
              kind: 'RETURN',
              tillCode: store.till.code,
              shiftClientId,
              cashierUserId: store.cashierId,
              approvedByUserId: store.supervisorId,
              number: store.nextNumber(),
              refundsSaleClientId: atTill.event.clientId as string,
            },
            store.retailPrice,
          ),
          tenders: [{ kind: 'CREDIT', amount: '1300.00', tendered: null }],
          customerId: shop.id,
        }),
      ]);
      expect(back?.status).toBe('APPLIED');
      await refused(atTill, 'POS_SALE_DELETE_RETURNED');

      const atOffice = await sellOnCredit('2');
      const line = (
        (await store.pos.sale(atOffice.id)) as unknown as {
          lines: { id: number }[];
        }
      ).lines[0];
      await post('/pos/office-returns', {
        saleId: atOffice.id,
        mode: 'CREDIT',
        lines: [{ saleLineId: line?.id, qty: '1' }],
      }).expect(201);
      await refused(atOffice, 'POS_SALE_DELETE_RETURNED');

      const recorded = await sellOnCredit('2');
      const invoiceLine = (await finance.invoice(recorded.invoiceId)).lines?.[0];
      const waiting = (
        await post('/customer-returns', {
          invoiceId: recorded.invoiceId,
          reason: 'Гэмтэлтэй',
          lines: [{ invoiceLineId: invoiceLine?.id, qty: '1' }],
        }).expect(201)
      ).body as { id: number };
      await refused(recorded, 'POS_SALE_DELETE_RETURNED');
      await post(`/customer-returns/${waiting.id}/cancel`, {}).expect(200);
      await refused(recorded, 'POS_SALE_DELETE_CREDIT');
    });

    it('refuses a voided invoice, a VAT waiver and an e-Barimt of the invoice’s own', async () => {
      const voided = await sellOnCredit('1');
      await finance.voidInvoice(voided.invoiceId, 'Цуцлав').expect(200);
      await refused(voided, 'POS_SALE_DELETE_CREDIT');

      const waived = await sellOnCredit('1');
      const waive = await post(`/invoices/${waived.invoiceId}/vat-waiver`, {});
      expect([200, 201]).toContain(waive.status);
      await refused(waived, 'POS_SALE_DELETE_CREDIT');

      // No path gives a credit sale's invoice a receipt today: the row is written by hand.
      const receipted = await sellOnCredit('1');
      await sql.query(
        `INSERT INTO ebarimt_receipts (company_code, source_system, source_doc_type, source_doc_id,
                                       doc_number, buyer_name, receipt_type, status, lines, payments,
                                       total, vat_total, city_tax_total, ddtd, posapi_date, issued_at)
         SELECT c.code, 'BTO', 'SALES_INVOICE', $1::text, 'T', 'T', 'B2C', 'CONFIRMED', '[]', '[]',
                1300, 118.18, 0, $2, '2026-12-16 10:00:00', now()
           FROM fin.companies c WHERE c.code = 'BO'`,
        [receipted.invoiceId, '1'.repeat(33)],
      );
      await refused(receipted, 'POS_SALE_DELETE_INVOICE_RECEIPT');
      await sql.query(
        `UPDATE ebarimt_receipts SET status = 'CANCELLED', cancel_status = 'DONE',
                cancel_requested_at = now(), cancelled_at = now(), cancel_reason = 'T'
          WHERE source_doc_type = 'SALES_INVOICE' AND source_doc_id = $1::text`,
        [receipted.invoiceId],
      );
      await remove(receipted.id, 'Буруу').expect(200);
    });

    it('leaves a closed shift, whose close is booked again without it', async () => {
      await sell('1');
      const before = await state();
      const credit = await sellOnCredit('2');
      const mixed = await sellOnCredit('2', 1000);
      const [closed] = await store.replay([
        shiftCloseEvent({ shiftClientId, countedCash: '52300', floatKept: '50000' }),
      ]);
      expect(closed?.status).toBe('APPLIED');
      const creditSales = async () =>
        Number(
          ((await store.pos.shift(shiftId)) as unknown as { creditSales: string }).creditSales,
        );
      const shift = await store.pos.shift(shiftId);
      const credited = await creditSales();
      const reversals = () =>
        count(
          'SELECT count(*)::text AS n FROM fin.documents WHERE reverses_document_id IS NOT NULL',
          [],
        );
      const reversed = await reversals();
      const entries = await count('SELECT count(*)::text AS n FROM fin.journal_entries', []);

      await remove(credit.id, 'Буруу').expect(200);
      // Its stock value and its invoice leave; the close is replaced by one entry.
      expect(await count('SELECT count(*)::text AS n FROM fin.journal_entries', [])).toBe(
        entries - 2,
      );
      expect(await store.pos.shift(shiftId)).toMatchObject({
        status: 'CLOSED',
        expectedCash: shift.expectedCash,
        variance: shift.variance,
      });
      expect(await creditSales()).toBe(credited - 2600);
      await remove(mixed.id, 'Буруу').expect(200);
      const after = await store.pos.shift(shiftId);
      expect(after).toMatchObject({
        status: 'CLOSED',
        countedCash: '52300.00',
        expectedCash: (Number.parseFloat(String(shift.expectedCash)) - 1000).toFixed(2),
        variance: (Number.parseFloat(String(shift.variance)) + 1000).toFixed(2),
      });
      expect(await reversals()).toBe(reversed);
      const now = await state();
      expect(now.balance).toBe(before.balance);
      expect(now.statement).toEqual(before.statement);
      expect(now.feed).toEqual(before.feed);
      expect(now.rows[0]).toMatchObject({
        on_hand: before.rows[0]?.on_hand,
        value: before.rows[0]?.value,
        invoices: before.rows[0]?.invoices,
        // Only the shift's close is new since.
        entries: String(Number.parseInt(before.rows[0]?.entries ?? '0', 10) + 1),
      });
      expect(
        await count(
          `SELECT count(*)::text AS n FROM fin.documents
            WHERE source_doc_type = 'POS_SHIFT' AND source_doc_id = $1::text`,
          [shiftId],
        ),
      ).toBe(1);
    });
  });
});
