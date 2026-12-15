import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import request from 'supertest';
import { FIN_DB, type FinDb, reconcileBooks } from '../../src/finance-core';
import { addDays, businessDate } from '@tugeel/shared/time';
import { idempotency, type ProductJson } from '../harness/catalog';
import { connectAs, createHttpApp } from '../harness/apps';
import {
  financeApi,
  type InvoiceJson,
  type PaymentJson,
  type ProblemJson,
  salesFlow,
} from '../harness/finance';
import { bearer, login, seedUser } from '../harness/identity';
import { type CustomerJson, partnersApi } from '../harness/partners';

/**
 * The vouchers (ADR-0060 #5): a customer's payment settles the open invoices oldest due first or as
 * the accountant allocates it, the rest is an advance; refunds, other income and expenses hit
 * their accounts; a voided voucher gives the invoices their open amounts back; the cash book runs
 * a balance; a deleted voucher leaves the books whole (ADR-0362 #10). Synthetic data only.
 */
describe('finance payments', () => {
  let app: NestExpressApplication;
  let admin: string;
  let accountant: string;
  let office: string;
  let flow: Awaited<ReturnType<typeof salesFlow>>;
  let water: ProductJson;
  let shop: CustomerJson;
  let cash: { id: number };
  let first: InvoiceJson;
  let second: InvoiceJson;
  let advance: PaymentJson;
  const today = businessDate();

  const sellFor = async (qty: string): Promise<InvoiceJson> => {
    const draft = await flow.draft(shop.id, [{ productUnitId: flow.pcs(water), qty }]);
    await flow.sell(draft.id);
    const invoice = await financeApi(app, accountant).invoiceOfOrder(draft.id);
    if (!invoice) throw new Error('no invoice');
    return invoice;
  };

  beforeAll(async () => {
    app = await createHttpApp();
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    accountant = (await login(app, await seedUser(app, { roles: ['ACCOUNTANT'] }))).accessToken;
    office = (await login(app, await seedUser(app, { roles: ['OFFICE'] }))).accessToken;
    flow = await salesFlow(app, admin, 'FP');
    water = await flow.product('8201', 'Ус', '1000', '500');
    shop = await partnersApi(app, admin).customer({ name: 'Төлбөрийн дэлгүүр' });
    cash = await financeApi(app, admin).cashBox('FP-CASH');
    first = await sellFor('5');
    second = await sellFor('7');
  });
  afterAll(async () => {
    await app.close();
  });

  it('settles the open invoices oldest due first and keeps the rest as an advance', async () => {
    const finance = financeApi(app, accountant);
    // The office may not record money.
    await financeApi(app, office)
      .payment({
        kind: 'CUSTOMER_PAYMENT',
        moneyAccountId: cash.id,
        customerId: shop.id,
        amount: '8000',
        paidOn: today,
      })
      .expect(403);
    const payment = (
      await finance
        .payment({
          kind: 'CUSTOMER_PAYMENT',
          moneyAccountId: cash.id,
          customerId: shop.id,
          amount: '8000',
          paidOn: today,
          description: 'Жолооч тушаасан',
        })
        .expect(201)
    ).body as PaymentJson;
    expect(payment).toMatchObject({
      number: expect.stringMatching(/^Т-\d{8}-\d{4}$/),
      status: 'POSTED',
      kind: 'CUSTOMER_PAYMENT',
      direction: 'IN',
      amount: '8000.00',
      allocatedAmount: '8000.00',
    });
    expect(payment.allocations).toEqual([
      expect.objectContaining({ invoiceId: first.id, amount: '5000.00', voidedAt: null }),
      expect.objectContaining({ invoiceId: second.id, amount: '3000.00', voidedAt: null }),
    ]);
    expect(await finance.invoice(first.id)).toMatchObject({
      settlement: 'PAID',
      openAmount: '0.00',
    });
    expect(await finance.invoice(second.id)).toMatchObject({
      settlement: 'PARTIAL',
      openAmount: '4000.00',
      allocations: [
        expect.objectContaining({
          sourceType: 'PAYMENT',
          sourceNumber: payment.number,
          amount: '3000.00',
        }),
      ],
    });
    // Dr cash / Cr receivables, the cash line naming the money account.
    const entry = await finance.journalGet(payment.journalEntryId ?? 0);
    expect(entry).toMatchObject({ source: 'AUTO_PAYMENT', sourceNumber: payment.number });
    expect(
      entry.lines?.map((line) => [line.accountCode, line.debit, line.credit, line.moneyAccountId]),
    ).toEqual([
      ['100101', '8000.00', '0.00', cash.id],
      ['120101', '0.00', '8000.00', null],
    ]);
    expect(await finance.balance(shop.id)).toMatchObject({ balance: '4000.00', openInvoices: 1 });

    // 6,000 more: 4,000 settle the second invoice, 2,000 stay as an advance.
    advance = (
      await finance
        .payment({
          kind: 'CUSTOMER_PAYMENT',
          moneyAccountId: cash.id,
          customerId: shop.id,
          amount: '6000',
          paidOn: today,
        })
        .expect(201)
    ).body as PaymentJson;
    expect(advance.allocatedAmount).toBe('4000.00');
    expect(await finance.invoice(second.id)).toMatchObject({ settlement: 'PAID' });
    expect(await finance.balance(shop.id)).toMatchObject({ balance: '-2000.00', openInvoices: 0 });
    const ledger = await finance.ledger(shop.id);
    expect(ledger.data.map((row) => [row.kind, row.debit, row.credit, row.balanceAfter])).toEqual([
      ['PAYMENT', '0.00', '6000.00', '-2000.00'],
      ['PAYMENT', '0.00', '8000.00', '4000.00'],
      ['INVOICE', '7000.00', '0.00', '12000.00'],
      ['INVOICE', '5000.00', '0.00', '5000.00'],
    ]);
    // The cash book and the money account's balance.
    const book = await finance.book(cash.id);
    expect(book.data.map((row) => [row.number, row.balanceAfter])).toEqual([
      [advance.number, '14000.00'],
      [payment.number, '8000.00'],
    ]);
    expect((await finance.moneyAccounts()).find((account) => account.id === cash.id)).toMatchObject(
      { balance: '14000.00' },
    );
  });

  it('checks the allocations the accountant chooses', async () => {
    const finance = financeApi(app, accountant);
    const third = await sellFor('3');
    const base = {
      kind: 'CUSTOMER_PAYMENT',
      moneyAccountId: cash.id,
      customerId: shop.id,
      paidOn: today,
    };
    // A settled invoice is not open; more than the open amount; more than the payment.
    expect(
      (
        (
          await finance
            .payment({
              ...base,
              amount: '1000',
              allocations: [{ invoiceId: first.id, amount: '1000' }],
            })
            .expect(422)
        ).body as ProblemJson
      ).errors,
    ).toEqual([expect.objectContaining({ path: 'allocations[0].invoiceId' })]);
    expect(
      (
        (
          await finance
            .payment({
              ...base,
              amount: '5000',
              allocations: [{ invoiceId: third.id, amount: '5000' }],
            })
            .expect(422)
        ).body as ProblemJson
      ).code,
    ).toBe('ALLOCATION_EXCEEDS');
    expect(
      (
        (
          await finance
            .payment({
              ...base,
              amount: '1000',
              allocations: [{ invoiceId: third.id, amount: '2000' }],
            })
            .expect(422)
        ).body as ProblemJson
      ).code,
    ).toBe('ALLOCATION_EXCEEDS');
    // A chosen partial allocation; the rest is an advance.
    const chosen = (
      await finance
        .payment({
          ...base,
          amount: '2500',
          allocations: [{ invoiceId: third.id, amount: '2000' }],
        })
        .expect(201)
    ).body as PaymentJson;
    expect(chosen.allocatedAmount).toBe('2000.00');
    expect(await finance.invoice(third.id)).toMatchObject({
      settlement: 'PARTIAL',
      openAmount: '1000.00',
    });
    // Shape errors: a customer payment names its customer, another expense its account, no future dates.
    await finance
      .payment({ kind: 'CUSTOMER_PAYMENT', moneyAccountId: cash.id, amount: '1', paidOn: today })
      .expect(422);
    await finance
      .payment({ kind: 'OTHER_OUT', moneyAccountId: cash.id, amount: '1', paidOn: today })
      .expect(422);
    await finance.payment({ ...base, amount: '1', paidOn: addDays(today, 1) }).expect(422);
  });

  it('voids a voucher: the invoices open again, the entry is reversed, the book forgets it', async () => {
    const finance = financeApi(app, accountant);
    const before = await finance.balance(shop.id);
    const voided = (await finance.voidPayment(advance.id, 'Буруу дүн').expect(200))
      .body as PaymentJson & {
      voidJournalEntryId: number | null;
    };
    expect(voided).toMatchObject({
      status: 'VOID',
      voidReason: 'Буруу дүн',
      allocatedAmount: '0.00',
    });
    expect(voided.allocations?.every((allocation) => allocation.voidedAt !== null)).toBe(true);
    expect(await finance.invoice(second.id)).toMatchObject({
      settlement: 'PARTIAL',
      openAmount: '4000.00',
    });
    expect((await finance.balance(shop.id)).balance).toBe(
      (Number.parseFloat(before.balance) + 6000).toFixed(2),
    );
    const reversal = await finance.journalGet(voided.voidJournalEntryId ?? 0);
    expect(reversal).toMatchObject({ source: 'AUTO_VOID', reversesId: advance.journalEntryId });
    expect(reversal.lines?.map((line) => [line.accountCode, line.debit, line.credit])).toEqual([
      ['100101', '0.00', '6000.00'],
      ['120101', '6000.00', '0.00'],
    ]);
    expect((await finance.book(cash.id)).data.map((row) => row.number)).not.toContain(
      advance.number,
    );
    expect(
      ((await finance.voidPayment(advance.id, 'Дахин').expect(409)).body as ProblemJson).code,
    ).toBe('PAYMENT_STATE_INVALID');
    expect(
      (await finance.payments({ status: 'VOID', customerId: shop.id })).data.map((row) => row.id),
    ).toEqual([advance.id]);
  });

  it('records refunds, other income and expenses against their accounts', async () => {
    const finance = financeApi(app, accountant);
    const expense = await finance.account('730101');
    const other = (
      await finance
        .payment({
          kind: 'OTHER_OUT',
          moneyAccountId: cash.id,
          glAccountId: expense.id,
          amount: '1500',
          paidOn: today,
          counterpartyName: 'Цахилгаан',
          description: 'Сарын цахилгаан',
        })
        .expect(201)
    ).body as PaymentJson;
    expect(other).toMatchObject({ direction: 'OUT', glAccountId: expense.id, customerId: null });
    const entry = await finance.journalGet(other.journalEntryId ?? 0);
    expect(entry.lines?.map((line) => [line.accountCode, line.debit, line.credit])).toEqual([
      ['730101', '1500.00', '0.00'],
      ['100101', '0.00', '1500.00'],
    ]);
    const before = await finance.balance(shop.id);
    const refund = (
      await finance
        .payment({
          kind: 'CUSTOMER_REFUND',
          moneyAccountId: cash.id,
          customerId: shop.id,
          amount: '500',
          paidOn: today,
        })
        .expect(201)
    ).body as PaymentJson;
    expect(refund).toMatchObject({ direction: 'OUT', allocatedAmount: '0.00' });
    expect((await finance.balance(shop.id)).balance).toBe(
      (Number.parseFloat(before.balance) + 500).toFixed(2),
    );
    expect((await finance.ledger(shop.id)).data[0]).toMatchObject({
      kind: 'REFUND',
      debit: '500.00',
      docNumber: refund.number,
    });
    const accounts = await finance.accounts();
    expect(accounts.find((account) => account.code === '730101')).toMatchObject({
      debit: '1500.00',
    });
    expect((await finance.payments({ kind: 'OTHER_OUT', moneyAccountId: cash.id })).data).toEqual([
      expect.objectContaining({ id: other.id }),
    ]);
  });

  describe('a voucher deleted for good (ADR-0362 #10)', () => {
    let sql: Client;
    const http = () => request(app.getHttpServer());
    const count = async (text: string, values: unknown[] = []): Promise<number> =>
      Number.parseInt((await sql.query<{ n: string }>(text, values)).rows[0]?.n ?? '0', 10);
    const remove = (id: number, body: Record<string, unknown>, token = accountant) =>
      http().post(`/api/v1/payments/${id}/delete`).set(bearer(token)).send(body);
    const cashBalance = async (): Promise<string> =>
      String(
        (await financeApi(app, accountant).moneyAccounts()).find(
          (account) => account.id === cash.id,
        )?.balance,
      );
    /** A new customer with one invoice of `qty` pieces at 1,000. */
    const buyerWithInvoice = async (name: string, qty: string) => {
      const buyer = await partnersApi(app, admin).customer({ name });
      const draft = await flow.draft(buyer.id, [{ productUnitId: flow.pcs(water), qty }]);
      await flow.sell(draft.id);
      const invoice = await financeApi(app, accountant).invoiceOfOrder(draft.id);
      if (!invoice) throw new Error('no invoice');
      return { buyer, invoice };
    };
    const pay = async (body: Record<string, unknown>): Promise<PaymentJson> =>
      (
        await financeApi(app, accountant)
          .payment({ moneyAccountId: cash.id, paidOn: today, ...body })
          .expect(201)
      ).body as PaymentJson;
    const booksOf = (id: number) =>
      Promise.all([
        count(`SELECT count(*)::text AS n FROM fin.documents WHERE id = $1`, [id]),
        count(`SELECT count(*)::text AS n FROM fin.journal_entries WHERE document_id = $1`, [id]),
        count(`SELECT count(*)::text AS n FROM fin.open_items WHERE document_id = $1`, [id]),
        count(`SELECT count(*)::text AS n FROM fin.allocations WHERE document_id = $1`, [id]),
        count(`SELECT count(*)::text AS n FROM fin.documents WHERE reverses_document_id = $1`, [
          id,
        ]),
      ]);

    beforeAll(async () => {
      sql = await connectAs('app');
    });
    afterAll(async () => {
      expect(
        (await reconcileBooks(app.get<FinDb>(FIN_DB), 'MANUAL')).every(
          (run) => run.status === 'OK',
        ),
      ).toBe(true);
      await sql.end();
    });

    it('gives the invoice its debt back, reverses nothing and keeps a copy in «Архив»', async () => {
      const finance = financeApi(app, accountant);
      const { buyer, invoice } = await buyerWithInvoice('Устгах гүйлгээний дэлгүүр', '3');
      const balanceBefore = await finance.balance(buyer.id);
      const cashBefore = await cashBalance();
      const entriesBefore = await count(`SELECT count(*)::text AS n FROM fin.journal_entries`);
      const documentsBefore = await count(`SELECT count(*)::text AS n FROM fin.documents`);
      const payment = await pay({
        kind: 'CUSTOMER_PAYMENT',
        customerId: buyer.id,
        amount: '2000',
        description: 'Давхар бичсэн',
      });
      expect(payment.allocations).toEqual([
        expect.objectContaining({ invoiceId: invoice.id, amount: '2000.00' }),
      ]);
      expect(await finance.invoice(invoice.id)).toMatchObject({ openAmount: '1000.00' });
      expect(await count(`SELECT count(*)::text AS n FROM fin.journal_entries`)).toBe(
        entriesBefore + 1,
      );
      expect(await booksOf(payment.id)).toEqual([1, 1, 1, 1, 0]);

      // A reason is required, and only the right that records payments deletes one.
      await remove(payment.id, {}).expect(422);
      await remove(payment.id, { reason: '   ' }).expect(422);
      await remove(payment.id, { reason: 'Давхар' }, office).expect(403);
      const gone = (await remove(payment.id, { reason: 'Давхар бичсэн' }).expect(200)).body as {
        id: number;
        number: string;
        archiveId: number;
      };
      expect(gone).toMatchObject({ id: payment.id, number: payment.number });

      // The invoice, the customer and the cash box are exactly where they were before the payment.
      expect(await finance.invoice(invoice.id)).toMatchObject({
        openAmount: invoice.openAmount,
        settlement: invoice.settlement,
        allocations: [],
      });
      expect(await finance.balance(buyer.id)).toEqual({
        ...balanceBefore,
        updatedAt: expect.any(String),
      });
      expect(await cashBalance()).toBe(cashBefore);
      expect(
        await count(`SELECT count(*)::text AS n FROM invoices WHERE id = $1 AND open_amount = $2`, [
          invoice.id,
          invoice.openAmount,
        ]),
      ).toBe(1);
      // Nothing of it stays in the books, and nothing was booked to undo it.
      expect(await booksOf(payment.id)).toEqual([0, 0, 0, 0, 0]);
      expect(
        await count(`SELECT count(*)::text AS n FROM fin.journal_lines WHERE entry_id = $1`, [
          payment.journalEntryId,
        ]),
      ).toBe(0);
      expect(await count(`SELECT count(*)::text AS n FROM fin.journal_entries`)).toBe(
        entriesBefore,
      );
      expect(await count(`SELECT count(*)::text AS n FROM fin.documents`)).toBe(documentsBefore);
      await http().get(`/api/v1/payments/${payment.id}`).set(bearer(accountant)).expect(404);
      await remove(payment.id, { reason: 'Дахин' }).expect(404);
      expect((await finance.ledger(buyer.id)).data.map((row) => row.docNumber)).not.toContain(
        payment.number,
      );
      expect((await finance.book(cash.id)).data.map((row) => row.number)).not.toContain(
        payment.number,
      );
      expect(
        await count(
          `SELECT count(*)::text AS n FROM audit_log
            WHERE entity = 'payments' AND entity_id = $1::text AND action = 'DELETE'`,
          [payment.id],
        ),
      ).toBe(1);

      // «Архив» holds the whole copy; each right sees its own kinds.
      const { rows: kept } = await sql.query<Record<string, unknown>>(
        `SELECT kind, doc_id::int AS doc_id, number, reason,
                jsonb_array_length(payload->'books'->'documents') AS documents,
                jsonb_array_length(payload->'books'->'entries') AS entries,
                jsonb_array_length(payload->'books'->'lines') AS lines,
                jsonb_array_length(payload->'books'->'openItems') AS items,
                jsonb_array_length(payload->'books'->'allocations') AS allocations,
                (payload->'books'->'released'->0->>'amount')::numeric(14, 2)::text AS released
           FROM archived_documents WHERE id = $1`,
        [gone.archiveId],
      );
      expect(kept).toEqual([
        {
          kind: 'MONEY_TRANSACTION',
          doc_id: payment.id,
          number: payment.number,
          reason: 'Давхар бичсэн',
          documents: 1,
          entries: 1,
          lines: 2,
          items: 1,
          allocations: 1,
          released: '2000.00',
        },
      ]);
      const { rows: receipt } = await sql.query<{ id: string }>(
        `INSERT INTO archived_documents (kind, doc_id, reason, payload)
         VALUES ('GOODS_RECEIPT', 0, 'тест', '{}') RETURNING id::text`,
      );
      const receiptCopy = Number.parseInt(receipt[0]?.id ?? '0', 10);
      type Archived = { id: number; kind: string; number: string | null; amount: string | null };
      const archive = async (token: string) =>
        (await http().get('/api/v1/archive').set(bearer(token)).expect(200)).body as (Archived &
          Record<string, unknown>)[];
      const mine = await archive(accountant);
      expect(mine.find((row) => row.id === gone.archiveId)).toMatchObject({
        kind: 'MONEY_TRANSACTION',
        number: payment.number,
        party: buyer.name,
        amount: '2000.00',
        reason: 'Давхар бичсэн',
      });
      expect(mine.every((row) => row.kind === 'MONEY_TRANSACTION')).toBe(true);
      expect((await archive(admin)).map((row) => row.id)).toEqual(
        expect.arrayContaining([gone.archiveId, receiptCopy]),
      );
      await http().get('/api/v1/archive').set(bearer(office)).expect(403);
      await http().delete(`/api/v1/archive/${receiptCopy}`).set(bearer(accountant)).expect(404);
      await http().delete(`/api/v1/archive/${gone.archiveId}`).set(bearer(office)).expect(403);
      await http().delete(`/api/v1/archive/${gone.archiveId}`).set(bearer(accountant)).expect(204);
      await http().delete(`/api/v1/archive/${receiptCopy}`).set(bearer(admin)).expect(204);
      expect((await archive(admin)).map((row) => row.id)).not.toContain(gone.archiveId);
    });

    it('takes a later pairing of its advance with it, live or already undone', async () => {
      const finance = financeApi(app, accountant);
      const buyer = await partnersApi(app, admin).customer({ name: 'Урьдчилгааны дэлгүүр' });
      const advancePaid = await pay({
        kind: 'CUSTOMER_PAYMENT',
        customerId: buyer.id,
        amount: '5000',
      });
      expect(advancePaid.allocatedAmount).toBe('0.00');
      const draft = await flow.draft(buyer.id, [{ productUnitId: flow.pcs(water), qty: '4' }]);
      await flow.sell(draft.id);
      const invoice = (await finance.invoiceOfOrder(draft.id)) as InvoiceJson;
      const items = (
        await http()
          .get(`/api/v1/customer-balances/${buyer.id}/open-items`)
          .set(bearer(accountant))
          .expect(200)
      ).body as { data: { id: number; side: string }[] };
      const pairs = (amount: string) => ({
        customerId: buyer.id,
        pairs: [
          {
            debitItemId: items.data.find((item) => item.side === 'DEBIT')?.id,
            creditItemId: items.data.find((item) => item.side === 'CREDIT')?.id,
            amount,
          },
        ],
      });
      const allocate = async (amount: string) =>
        (
          await http()
            .post('/api/v1/finance/allocations')
            .set(bearer(accountant))
            .set(idempotency())
            .send(pairs(amount))
            .expect(201)
        ).body as { id: number };
      // One pairing made and taken back, one that stays: 1,500 of the invoice are settled.
      const undone = await allocate('1000');
      await http()
        .post(`/api/v1/finance/allocations/${undone.id}/reverse`)
        .set(bearer(accountant))
        .set(idempotency())
        .send({ reason: 'Буруу дүн' })
        .expect(200);
      const live = await allocate('1500');
      expect(await finance.invoice(invoice.id)).toMatchObject({ openAmount: '2500.00' });
      const documentsBefore = await count(`SELECT count(*)::text AS n FROM fin.documents`);

      await remove(advancePaid.id, { reason: 'Буруу харилцагч' }).expect(200);
      // The voucher, both pairings and the reversal of the first are gone; the invoice is whole.
      expect(await count(`SELECT count(*)::text AS n FROM fin.documents`)).toBe(
        documentsBefore - 4,
      );
      expect(
        await count(
          `SELECT count(*)::text AS n FROM fin.allocations WHERE document_id = ANY ($1::bigint[])`,
          [[advancePaid.id, undone.id, live.id]],
        ),
      ).toBe(0);
      expect(await finance.invoice(invoice.id)).toMatchObject({
        openAmount: '4000.00',
        allocations: [],
      });
      expect(await finance.balance(buyer.id)).toMatchObject({
        balance: '4000.00',
        openInvoices: 1,
      });
    });

    it('deletes another income and another expense: the cash box and the accounts return', async () => {
      const finance = financeApi(app, accountant);
      const expense = await finance.account('730101');
      const cashBefore = await cashBalance();
      const expenseBefore = expense.balance;
      const entriesBefore = await count(`SELECT count(*)::text AS n FROM fin.journal_entries`);
      const out = await pay({
        kind: 'OTHER_OUT',
        glAccountId: expense.id,
        amount: '700',
        counterpartyName: 'Цэвэрлэгээ',
      });
      const income = await pay({
        kind: 'OTHER_IN',
        glAccountId: expense.id,
        amount: '250',
        counterpartyName: 'Буцаан олголт',
      });
      expect(await cashBalance()).not.toBe(cashBefore);
      const first = (await remove(out.id, { reason: 'Давхар' }).expect(200)).body as {
        archiveId: number;
      };
      await remove(income.id, { reason: 'Давхар' }).expect(200);
      expect(await cashBalance()).toBe(cashBefore);
      expect((await finance.account('730101')).balance).toBe(expenseBefore);
      expect(await count(`SELECT count(*)::text AS n FROM fin.journal_entries`)).toBe(
        entriesBefore,
      );
      expect(await booksOf(out.id)).toEqual([0, 0, 0, 0, 0]);
      expect(await booksOf(income.id)).toEqual([0, 0, 0, 0, 0]);
      const { rows } = await sql.query<{ kind: string; party: string; amount: string }>(
        `SELECT kind, party, amount::text FROM archived_documents WHERE id = $1`,
        [first.archiveId],
      );
      expect(rows).toEqual([{ kind: 'MONEY_TRANSACTION', party: 'Цэвэрлэгээ', amount: '700.00' }]);
    });

    it('refuses a voided voucher and one matched to a bank statement line', async () => {
      const finance = financeApi(app, accountant);
      const expense = await finance.account('730101');
      const code = async (id: number): Promise<string> =>
        ((await remove(id, { reason: 'Устгах' }).expect(409)).body as ProblemJson).code;
      // Already voided: the reversal pair stays as history.
      expect(await code(advance.id)).toBe('PAYMENT_STATE_INVALID');
      const voucher = await pay({ kind: 'OTHER_OUT', glAccountId: expense.id, amount: '300' });
      await finance.voidPayment(voucher.id, 'Буруу').expect(200);
      expect(await code(voucher.id)).toBe('PAYMENT_STATE_INVALID');

      // Matched to a statement line (the row written straight into the table, as the statement's
      // posting leaves it): the match is taken apart first.
      const matched = await pay({ kind: 'OTHER_OUT', glAccountId: expense.id, amount: '400' });
      const { rows: statement } = await sql.query<{ id: string }>(
        `INSERT INTO bank_statements (account_number, currency, statement_date, date_to, file_name, uploaded_by)
         VALUES ('FP-DELETE', 'MNT', $1, $1, 'fp.xlsx', (SELECT min(id) FROM users)) RETURNING id::text`,
        [today],
      );
      const { rows: line } = await sql.query<{ id: string }>(
        `INSERT INTO bank_statement_lines (statement_id, line_no, txn_at, business_date, debit, credit,
                                           bank_description, bank_counterpart, kind, dedupe_key, description,
                                           payment_id, posted_at, posted_by)
         VALUES ($1, 1, now(), $2, 400, 0, 'тест', 'тест', 'NORMAL', 'fp-delete-1', 'тест', $3, now(),
                 (SELECT min(id) FROM users)) RETURNING id::text`,
        [statement[0]?.id, today, matched.id],
      );
      expect(await code(matched.id)).toBe('PAYMENT_BANK_MATCHED');
      await sql.query(
        `UPDATE bank_statement_lines SET payment_id = NULL, posted_at = NULL, posted_by = NULL WHERE id = $1`,
        [line[0]?.id],
      );
      await sql.query(`DELETE FROM bank_statements WHERE id = $1`, [statement[0]?.id]);
      // Free again, it goes.
      await remove(matched.id, { reason: 'Устгах' }).expect(200);
    });
  });
});
