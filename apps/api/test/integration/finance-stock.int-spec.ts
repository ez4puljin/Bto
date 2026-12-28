import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { addDays, businessDate } from '@tugeel/shared/time';
import type { Client } from 'pg';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { inTransaction } from '../../src/common/db/transaction';
import { STORE_SEED_TABLES } from '../../src/db/store-seed/manifest';
import { FIN_DB, type FinDb, reconcileBooks } from '../../src/finance-core';
import { FinBooks } from '../../src/modules/finance/services/fin-books';
import { FinPosting } from '../../src/modules/finance/services/fin-posting';
import { ReceiptsService } from '../../src/modules/inventory/services/receipts.service';
import { connectAs, createHttpApp } from '../harness/apps';
import { idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { financeApi, type InvoiceJson, salesFlow } from '../harness/finance';
import { bearer, login, seedUser } from '../harness/identity';
import {
  costReceiptAsTyped,
  expectReconciled,
  inventoryApi,
  postIssue,
  postReceipt,
} from '../harness/inventory';
import { partnersApi } from '../harness/partners';

/**
 * The stock's value in the books (F4, ADR-0097): every stock posting books its value — a surplus,
 * a sale's cost, a sales return, a goods issue by its expense type. An unpriced receipt books
 * nothing; its pricing is one entry, the supplier's bill, from the stock (what had already left
 * goes to the cost of goods sold) to the payable, and nothing goes through goods received
 * (ADR-0233) — so the inventory account follows the stock's value once the receipts are priced. A
 * goods issue to a supplier is the supplier's credit (F3), never a stock entry. Synthetic data only.
 */
describe('finance stock and cost', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let accountant: string;
  let flow: Awaited<ReturnType<typeof salesFlow>>;
  let flour: ProductJson;
  let shop: number;
  let supplier: number;
  const today = businessDate();
  const http = () => request(app.getHttpServer());

  /** The journal lines of the stock documents of one Bto document: account code → Dr − Cr. */
  const stockLines = async (docType: string, docId: number) =>
    Object.fromEntries(
      (
        await sql.query<{ code: string; amount: string }>(
          `SELECT a.code, (sum(l.debit) - sum(l.credit))::text AS amount
             FROM fin.documents d
             JOIN fin.journal_entries e ON e.company_id = d.company_id AND e.document_id = d.id
             JOIN fin.journal_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
             JOIN fin.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
            WHERE d.source_doc_type = $1 AND d.source_doc_id LIKE $2
            GROUP BY a.code ORDER BY a.code`,
          ['STOCK', `${docType}:${docId}:%`],
        )
      ).rows.map((row) => [row.code, row.amount]),
    );
  /** The Bto branches the lines of a source's documents carry (null: none). */
  const branchesOf = async (docType: string, docId: string) =>
    (
      await sql.query<{ branch: string | null }>(
        `SELECT DISTINCT r.external_id AS branch
           FROM fin.documents d
           JOIN fin.journal_entries e ON e.company_id = d.company_id AND e.document_id = d.id
           JOIN fin.journal_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
           LEFT JOIN fin.branch_refs r ON r.company_id = l.company_id AND r.branch_id = l.branch_id
          WHERE d.source_doc_type = $1 AND d.source_doc_id LIKE $2`,
        [docType, docId],
      )
    ).rows.map((row) => row.branch);
  /** Dr − Cr of an account over the whole journal. */
  const balance = async (code: string) =>
    (
      await sql.query<{ amount: string }>(
        `SELECT coalesce(sum(l.debit) - sum(l.credit), 0)::text AS amount
           FROM fin.journal_lines l
           JOIN fin.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
          WHERE a.code = $1`,
        [code],
      )
    ).rows[0]?.amount;
  const stockValue = async () =>
    (
      await sql.query<{ value: string }>(
        `SELECT coalesce(sum(round(on_hand * avg_cost, 2)), 0)::text AS value FROM warehouse_stock`,
      )
    ).rows[0]?.value;
  const issueTypes = async () =>
    (await http().get('/api/v1/issues/expense-types').set(bearer(admin)).expect(200)).body as {
      id: number;
      code: string | null;
    }[];
  const issue = async (code: string, recipient: Record<string, unknown>, qty: string) => {
    const type = (await issueTypes()).find((entry) => entry.code === code);
    const draft = (
      await http()
        .post('/api/v1/issues')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          warehouseId: flow.wh.id,
          expenseTypeId: type?.id,
          recipient,
          lines: [{ productUnitId: unitOf(flour, 'PCS').id, enteredQty: qty }],
        })
        .expect(201)
    ).body as { id: number };
    await postIssue(app, admin, draft.id);
    return draft.id;
  };

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    accountant = (await login(app, await seedUser(app, { roles: ['ACCOUNTANT'] }))).accessToken;
    flow = await salesFlow(app, admin, 'FS');
    // 50 pieces found at a cost of 700 (a SURPLUS adjustment): 35,000 into the stock.
    flour = await flow.product('8951', 'Гурил ФС', '1000', '50');
    const partners = partnersApi(app, admin);
    shop = (await partners.customer({ name: 'Өртгийн дэлгүүр ФС' })).id;
    supplier = (await partners.supplier({ name: 'Өртгийн нийлүүлэгч ФС' })).id;
  });
  afterAll(async () => {
    expect(
      (await reconcileBooks(app.get<FinDb>(FIN_DB), 'MANUAL')).every((run) => run.status === 'OK'),
    ).toBe(true);
    await expectReconciled(app);
    await sql.end();
    await app.close();
  });

  it('books a surplus as a gain and a sale at its cost', async () => {
    const [adjustment] = (
      await sql.query<{ id: number }>(`SELECT id FROM adjustments ORDER BY id DESC LIMIT 1`)
    ).rows;
    expect(await stockLines('ADJ', adjustment?.id ?? 0)).toEqual({
      '140101': '35000.00',
      '511030': '-35000.00',
    });
    const draft = await flow.draft(shop, [{ productUnitId: flow.pcs(flour), qty: '5' }]);
    await flow.sell(draft.id);
    expect(await stockLines('SO', draft.id)).toEqual({
      '140101': '-3500.00',
      '610101': '3500.00',
    });
    // The sales return takes the goods back at the average into the stock.
    const finance = financeApi(app, accountant);
    const invoice = (await finance.invoiceOfOrder(draft.id)) as InvoiceJson;
    const line = invoice.lines?.[0];
    const note = (
      await finance
        .creditNote({
          invoiceId: invoice.id,
          reason: 'Буцаалт ФС',
          warehouseId: flow.wh.id,
          lines: [{ invoiceLineId: line?.id, qty: '2' }],
        })
        .expect(201)
    ).body as { id: number };
    expect(await stockLines('CN', note.id)).toEqual({
      '140101': '1400.00',
      '610101': '-1400.00',
    });
  });

  it('books a goods issue on its expense type, and none for a supplier return', async () => {
    const internal = await issue('INTERNAL_USE', { kind: 'OTHER', name: 'Оффис ФС' }, '1');
    expect(await stockLines('GI', internal)).toEqual({ '140101': '-700.00', '730201': '700.00' });
    const returned = await issue(
      'SUPPLIER_RETURN',
      { kind: 'SUPPLIER', supplierId: supplier },
      '1',
    );
    expect(await stockLines('GI', returned)).toEqual({});
    // The supplier's credit takes it out instead (F3): Cr 140101 at the cost.
    const credit = await sql.query<{ amount: string }>(
      `SELECT (sum(l.debit) - sum(l.credit))::text AS amount
         FROM fin.documents d
         JOIN fin.journal_entries e ON e.company_id = d.company_id AND e.document_id = d.id
         JOIN fin.journal_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
         JOIN fin.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
        WHERE d.source_doc_type = 'SUPPLIER_RETURN' AND d.source_doc_id LIKE $1 AND a.code = '140101'`,
      [`${returned}:%`],
    );
    expect(credit.rows[0]?.amount).toBe('-700.00');
  });

  it('books nothing for an unpriced receipt, and its pricing as one entry from the stock to the payable (ADR-0233)', async () => {
    // The receipt brings the flour onto its fixed shelf in its home (ADR-0099 #1).
    await inventoryApi(app, admin).homeShelf(flour.id, flow.wh.id, flow.shelf.id);
    const draft = (
      await http()
        .post('/api/v1/receipts')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          supplierId: supplier,
          supplierDocDate: today,
          lines: [{ productUnitId: unitOf(flour, 'PCS').id, enteredQty: '10' }],
        })
        .expect(201)
    ).body as { id: number; lines: { id: number }[] };
    // The note's amount is the price the accountant checks below (ADR-0115).
    await postReceipt(app, admin, draft.id, { amount: '9000' });
    // In at the provisional cost (the average, 700), in quantities only: the books wait for the
    // prices, and nothing goes through goods received.
    expect(await stockLines('GR', draft.id)).toEqual({});
    // 50 of the 55 pieces leave before the price arrives: half the receipt is sold already.
    const sale = await flow.draft(shop, [{ productUnitId: flow.pcs(flour), qty: '50' }]);
    await flow.sell(sale.id);
    await http()
      .put(`/api/v1/receipts/${draft.id}/costs`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ costingVersion: 0, lines: [{ lineId: draft.lines[0]?.id, amount: '9000' }] })
      .expect(200);
    const entries = (
      await sql.query<{ type: string; date: string; code: string; amount: string }>(
        `SELECT d.source_doc_type AS type, e.entry_date::text AS date, a.code,
                (sum(l.debit) - sum(l.credit))::text AS amount
           FROM fin.documents d
           JOIN fin.journal_entries e ON e.company_id = d.company_id AND e.document_id = d.id
           JOIN fin.journal_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
           JOIN fin.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
          WHERE (d.source_doc_type = 'GOODS_RECEIPT' AND d.source_doc_id = $1)
             OR (d.source_doc_type = 'STOCK_REVALUE' AND d.source_doc_id = $2)
          GROUP BY d.source_doc_type, e.id, e.entry_date, a.code`,
        [String(draft.id), `${draft.id}:1`],
      )
    ).rows;
    // One entry, the supplier's bill, on the receipt's date.
    expect(new Set(entries.map((row) => `${row.type} ${row.date}`))).toEqual(
      new Set([`GOODS_RECEIPT ${today}`]),
    );
    const costing = Object.fromEntries(entries.map((row) => [row.code, row.amount]));
    // 9,000 owed: the 5 pieces still on hand carry their share into the stock with the 7,000 the
    // receipt went in at, the part already sold is a cost of goods sold.
    expect(Object.keys(costing).sort()).toEqual(['140101', '310101', '610101']);
    expect(costing['310101']).toBe('-9000.00');
    expect(Number.parseFloat(costing['610101'] ?? '0')).toBeGreaterThan(0);
    expect(
      Number.parseFloat(costing['140101'] ?? '0') + Number.parseFloat(costing['610101'] ?? '0'),
    ).toBeCloseTo(9000, 2);
    // No line at all on goods received.
    expect(await balance('310201')).toBe('0');
  });

  it('clears what a receipt confirmed before ADR-0233 left on goods received', async () => {
    const draft = (
      await http()
        .post('/api/v1/receipts')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          supplierId: supplier,
          supplierDocDate: today,
          lines: [{ productUnitId: unitOf(flour, 'PCS').id, enteredQty: '2' }],
        })
        .expect(201)
    ).body as { id: number; lines: { id: number }[] };
    await postReceipt(app, admin, draft.id, { amount: '2000' });
    const [entry] = (
      await sql.query<{ first: string; value: string }>(
        `SELECT min(id)::text AS first, sum(round(qty_base * unit_cost, 2))::text AS value
           FROM stock_ledger WHERE doc_type = 'GR' AND doc_id = $1`,
        [draft.id],
      )
    ).rows;
    const value = entry?.value ?? '0';
    expect(Number.parseFloat(value)).toBeGreaterThan(0);
    // As the confirmation booked it until ADR-0233: the stock at its provisional cost against
    // goods received.
    await inTransaction(app.get<Db>(DB), (tx) =>
      app.get(FinPosting).submitInTx(tx, app.get(FinBooks).source(), {
        source: { system: 'BTO', docType: 'STOCK', docId: `GR:${draft.id}:${entry?.first}` },
        body: {
          action: 'POST',
          documentType: 'BTO.STOCK_VALUE',
          documentDate: today,
          currency: 'MNT',
          description: 'GR before ADR-0233',
          controlTotal: value,
          lines: [
            { lineNo: 1, key: 'INVENTORY', side: 'DEBIT', amount: value },
            { lineNo: 2, key: 'GOODS_RECEIVED', side: 'CREDIT', amount: value },
          ],
        },
      }),
    );
    expect(await balance('310201')).toBe(`-${value}`);
    await http()
      .put(`/api/v1/receipts/${draft.id}/costs`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ costingVersion: 0, lines: [{ lineId: draft.lines[0]?.id, amount: '2000' }] })
      .expect(200);
    // The bill clears it and debits the stock with the rest only; the last test of this suite
    // finds the inventory account at the stock's value.
    const bill = Object.fromEntries(
      (
        await sql.query<{ code: string; amount: string }>(
          `SELECT a.code, (sum(l.debit) - sum(l.credit))::text AS amount
             FROM fin.documents d
             JOIN fin.journal_entries e ON e.company_id = d.company_id AND e.document_id = d.id
             JOIN fin.journal_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
             JOIN fin.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
            WHERE d.source_doc_type = 'GOODS_RECEIPT' AND d.source_doc_id = $1
            GROUP BY a.code`,
          [String(draft.id)],
        )
      ).rows.map((row) => [row.code, row.amount]),
    );
    expect(bill['310201']).toBe(value);
    expect(bill['310101']).toBe('-2000.00');
    expect(await balance('310201')).toBe('0.00');
  });

  it('tags each document with its warehouse’s branch (ADR-0106 #4)', async () => {
    const branch = String(flow.wh.branchId);
    const sale = await flow.draft(shop, [{ productUnitId: flow.pcs(flour), qty: '1' }]);
    await flow.sell(sale.id);
    expect(await branchesOf('STOCK', `SO:${sale.id}:%`)).toEqual([branch]);
    const invoice = (await financeApi(app, accountant).invoiceOfOrder(sale.id)) as InvoiceJson;
    expect(await branchesOf('SALES_INVOICE', String(invoice.id))).toEqual([branch]);
    const internal = await issue('INTERNAL_USE', { kind: 'OTHER', name: 'Салбар ФС' }, '1');
    expect(await branchesOf('STOCK', `GI:${internal}:%`)).toEqual([branch]);
    const returned = await issue(
      'SUPPLIER_RETURN',
      { kind: 'SUPPLIER', supplierId: supplier },
      '1',
    );
    expect(await branchesOf('SUPPLIER_RETURN', `${returned}:%`)).toEqual([branch]);
    // A voucher of the core's screens (source FIN) carries its cash box's branch.
    const finance = financeApi(app, admin);
    const box = (
      await finance
        .createMoneyAccount({
          code: 'FS-BOX',
          name: 'Касс ФС',
          kind: 'CASH',
          glAccountId: (await finance.account('100101')).id,
          branchId: flow.wh.branchId,
        })
        .expect(201)
    ).body as { id: number };
    const voucher = (
      await financeApi(app, accountant)
        .payment({
          kind: 'OTHER_IN',
          moneyAccountId: box.id,
          glAccountId: (await finance.account('511020')).id,
          amount: '100',
          paidOn: today,
        })
        .expect(201)
    ).body as { id: number };
    const [document] = (
      await sql.query<{ source_doc_id: string }>(
        `SELECT source_doc_id FROM fin.documents WHERE id = $1`,
        [voucher.id],
      )
    ).rows;
    expect(await branchesOf('RECEIPT', document?.source_doc_id ?? '')).toEqual([branch]);
  });

  it('books an admin-added expense type on «бусад» until it gets its own account (ADR-0106 #3)', async () => {
    const type = (
      await http()
        .post('/api/v1/issues/expense-types')
        .set(bearer(admin))
        .send({ name: 'Дээж ФС' })
        .expect(201)
    ).body as { id: number };
    const sample = await flow.product('8952', 'Дээжийн бараа ФС', '1000', '10');
    const issueOf = async () => {
      const draft = (
        await http()
          .post('/api/v1/issues')
          .set(bearer(admin))
          .set(idempotency())
          .send({
            warehouseId: flow.wh.id,
            expenseTypeId: type.id,
            recipient: { kind: 'OTHER', name: 'Дээж' },
            lines: [{ productUnitId: unitOf(sample, 'PCS').id, enteredQty: '1' }],
          })
          .expect(201)
      ).body as { id: number };
      await postIssue(app, admin, draft.id);
      return draft.id;
    };
    const first = await issueOf();
    expect(Object.keys(await stockLines('GI', first))).toEqual(['140101', '730209']);

    const list = async () =>
      (
        await http()
          .get('/api/v1/finance/issue-expense-accounts')
          .set(bearer(accountant))
          .expect(200)
      ).body as { typeId: number; seeded: boolean; own: boolean; accountCode: string | null }[];
    expect((await list()).find((row) => row.typeId === type.id)).toMatchObject({
      seeded: false,
      own: false,
      accountCode: '730209',
    });
    const marketing = await financeApi(app, admin).account('730203');
    await http()
      .put(`/api/v1/finance/issue-expense-accounts/${type.id}`)
      .set(bearer(accountant))
      .send({ accountId: marketing.id })
      .expect(403);
    await http()
      .put(`/api/v1/finance/issue-expense-accounts/${type.id}`)
      .set(bearer(admin))
      .send({ accountId: marketing.id })
      .expect(200);
    expect((await list()).find((row) => row.typeId === type.id)).toMatchObject({
      own: true,
      accountCode: '730203',
    });
    const second = await issueOf();
    expect(Object.keys(await stockLines('GI', second))).toEqual(['140101', '730203']);
    // A seeded type keeps F4's account, changed with its role on «Данс».
    const seeded = (await issueTypes()).find((entry) => entry.code === 'INTERNAL_USE');
    await http()
      .put(`/api/v1/finance/issue-expense-accounts/${seeded?.id}`)
      .set(bearer(admin))
      .send({ accountId: marketing.id })
      .expect(422);
  });

  it('takes a discounted receipt into the stock before its discount, sold goods and all (ADR-0236)', async () => {
    const draft = (
      await http()
        .post('/api/v1/receipts')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          supplierId: supplier,
          supplierDocDate: today,
          lines: [{ productUnitId: unitOf(flour, 'PCS').id, enteredQty: '20', docAmount: '30000' }],
        })
        .expect(201)
    ).body as { id: number };
    await http()
      .put(`/api/v1/receipts/${draft.id}/discounts`)
      .set(bearer(admin))
      .send({ discounts: [{ kind: 'NOTE', pct: '15' }] })
      .expect(200);
    await postReceipt(app, admin, draft.id);
    const [before] = (
      await sql.query<{ on_hand: string }>(
        'SELECT on_hand::text FROM warehouse_stock WHERE product_id = $1',
        [flour.id],
      )
    ).rows;
    // All but five pieces leave before the prices come, at the provisional cost.
    await issue(
      'INTERNAL_USE',
      { kind: 'OTHER', name: 'Оффис ФС' },
      String(Number.parseFloat(before?.on_hand ?? '0') - 5),
    );
    await costReceiptAsTyped(app, admin, draft.id);
    const lines = Object.fromEntries(
      (
        await sql.query<{ code: string; amount: string }>(
          `SELECT a.code, (sum(l.debit) - sum(l.credit))::text AS amount
             FROM fin.documents d
             JOIN fin.journal_entries e ON e.company_id = d.company_id AND e.document_id = d.id
             JOIN fin.journal_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
             JOIN fin.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
            WHERE d.source_doc_type = 'GOODS_RECEIPT' AND d.source_doc_id = $1
            GROUP BY a.code`,
          [String(draft.id)],
        )
      ).rows.map((row) => [row.code, row.amount]),
    );
    // 30,000 on the note, 4,500 off: 25,500 owed, the discount income, and the 30,000 split
    // between the stock and the cost of what had left.
    expect(lines['310101']).toBe('-25500.00');
    expect(lines['520202']).toBe('-4500.00');
    const stock = Number.parseFloat(lines['140101'] ?? '0');
    const sold = Number.parseFloat(lines['610101'] ?? '0');
    expect(sold).not.toBe(0);
    expect(stock + sold).toBeCloseTo(30000, 2);
  });

  it('edits a posted receipt in place, priced or not, and keeps the books at the stock (ADR-0336)', async () => {
    const pcs = unitOf(flour, 'PCS').id;
    const receive = async (qty: string, amount: string, bonus?: string) => {
      const draft = (
        await http()
          .post('/api/v1/receipts')
          .set(bearer(admin))
          .set(idempotency())
          .send({
            supplierId: supplier,
            supplierDocDate: today,
            lines: [
              { productUnitId: pcs, enteredQty: qty, docAmount: amount },
              ...(bonus ? [{ productUnitId: pcs, enteredQty: bonus, freeGoods: true }] : []),
            ],
          })
          .expect(201)
      ).body as { id: number };
      await postReceipt(app, admin, draft.id);
      return draft.id;
    };
    type Detail = {
      number: string;
      costingVersion: number;
      noteTotalQty: string;
      noteTotalAmount: string;
      lines: { id: number; enteredQty: string; docAmount: string | null }[];
      revisions: {
        revision: number;
        createdByName: string | null;
        reason: string | null;
        changes: { kind: string; qtyBefore: string | null; qtyAfter: string | null }[];
      }[];
    };
    const revise = (id: number, body: Record<string, unknown>, token = admin, status = 200) =>
      http()
        .post(`/api/v1/receipts/${id}/revise`)
        .set(bearer(token))
        .set(idempotency())
        .send({ reason: 'Засвар', ...body })
        .expect(status);
    /** What a receipt owes in the books: its bill and every re-costing's difference. */
    const owed = async (id: number) =>
      (
        await sql.query<{ amount: string }>(
          `SELECT coalesce(sum(l.credit) - sum(l.debit), 0)::text AS amount
             FROM fin.documents d
             JOIN fin.journal_entries e ON e.company_id = d.company_id AND e.document_id = d.id
             JOIN fin.journal_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
             JOIN fin.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
            WHERE a.code = '310101' AND ((d.source_doc_type = 'GOODS_RECEIPT' AND d.source_doc_id = $1)
               OR (d.source_doc_type = 'RECEIPT_RECOST' AND d.source_doc_id LIKE $2))`,
          [String(id), `${id}:%`],
        )
      ).rows[0]?.amount;
    const inventoryMatches = async () => {
      const books = Number.parseFloat((await balance('140101')) ?? '0');
      const stock = Number.parseFloat((await stockValue()) ?? '0');
      expect(Math.abs(books - stock)).toBeLessThan(0.1);
    };

    // A priced receipt: 10 pieces for 10,000, priced as typed.
    const priced = await receive('10', '10000');
    await costReceiptAsTyped(app, admin, priced);
    const [first] = (await app.get(ReceiptsService).get(priced)).lines;
    const before = (
      await sql.query<{ on_hand: string }>(
        'SELECT on_hand::text FROM warehouse_stock WHERE product_id = $1',
        [flour.id],
      )
    ).rows[0]?.on_hand;
    // Most of the flour leaves before the count is corrected: only a few pieces are still there.
    await issue(
      'INTERNAL_USE',
      { kind: 'OTHER', name: 'Оффис ФС засвар' },
      String(Number.parseFloat(before ?? '0') - 4),
    );
    // A draft is changed by hand, not edited: 409.
    const draft = (
      await http()
        .post('/api/v1/receipts')
        .set(bearer(admin))
        .set(idempotency())
        .send({ supplierId: supplier, lines: [{ productUnitId: pcs, enteredQty: '1' }] })
        .expect(201)
    ).body as { id: number };
    await revise(draft.id, { lines: [{ productUnitId: pcs, enteredQty: '2' }] }, admin, 409);
    // The count was 6, at 1,100 a piece: the same number, the payable and the note follow.
    const edited = (
      await revise(priced, {
        reason: 'Тоо буруу',
        lines: [{ lineId: first?.id, productUnitId: pcs, enteredQty: '6', unitPrice: '1100' }],
      })
    ).body as Detail;
    expect(edited.costingVersion).toBe(2);
    expect(edited.lines).toHaveLength(1);
    expect(edited.lines[0]?.enteredQty).toBe('6');
    expect(edited.lines[0]?.id).not.toBe(first?.id);
    expect(edited.noteTotalQty).toBe('6');
    expect(edited.noteTotalAmount).toBe('6600.00');
    expect(edited.revisions).toHaveLength(1);
    expect(edited.revisions[0]?.reason).toBe('Тоо буруу');
    expect(edited.revisions[0]?.changes).toEqual([
      expect.objectContaining({ kind: 'CHANGED', qtyBefore: expect.stringContaining('10') }),
    ]);
    expect(edited.revisions[0]?.changes[0]?.qtyAfter).toContain('6');
    expect(await owed(priced)).toBe('6600.00');
    const moves = (
      await sql.query<{ type: string; qty: string }>(
        `SELECT movement_type AS type, sum(qty_base)::text AS qty FROM stock_ledger
          WHERE doc_type = 'GR' AND doc_id = $1 GROUP BY movement_type ORDER BY movement_type`,
        [priced],
      )
    ).rows;
    expect(moves).toEqual([
      { type: 'RECEIPT', qty: '16.000' },
      { type: 'RECEIPT_REVERSAL', qty: '-10.000' },
    ]);
    await inventoryMatches();
    // Saving the same content again changes nothing.
    const again = (
      await revise(priced, {
        lines: [{ lineId: edited.lines[0]?.id, productUnitId: pcs, enteredQty: '6' }],
      })
    ).body as Detail;
    expect(again.revisions).toHaveLength(1);
    // «Гүйлгээний утга» alone (owner 2026-12-14): the text changes in place, the stock and the
    // payable stay, and the history says from what to what.
    const noted = (
      await revise(priced, {
        note: 'Шинэ утга',
        lines: [{ lineId: edited.lines[0]?.id, productUnitId: pcs, enteredQty: '6' }],
      })
    ).body as Detail & { note: string | null };
    expect(noted.note).toBe('Шинэ утга');
    expect(noted.lines[0]?.id).toBe(edited.lines[0]?.id);
    expect(noted.costingVersion).toBe(2);
    expect(noted.revisions).toHaveLength(2);
    expect(noted.revisions[1]?.changes).toEqual([
      expect.objectContaining({ kind: 'NOTE', noteBefore: null, noteAfter: 'Шинэ утга' }),
    ]);
    expect(await owed(priced)).toBe('6600.00');
    // The delivery note's date of a priced receipt (ADR-0419): its bill and its re-costing move to
    // the new day, the payable with them; the lines, the stock and the prices stay.
    const datesOf = async (id: number) =>
      (
        await sql.query<{ document: string; accounting: string; entry: string }>(
          `SELECT DISTINCT d.document_date::text AS document, d.accounting_date::text AS accounting,
                  e.entry_date::text AS entry
             FROM fin.documents d
             JOIN fin.journal_entries e ON e.company_id = d.company_id AND e.document_id = d.id
            WHERE (d.source_doc_type = 'GOODS_RECEIPT' AND d.source_doc_id = $1)
               OR (d.source_doc_type = 'RECEIPT_RECOST' AND d.source_doc_id LIKE $2)`,
          [String(id), `${id}:%`],
        )
      ).rows;
    const earlier = addDays(today, -1);
    const sameLines = [{ lineId: edited.lines[0]?.id, productUnitId: pcs, enteredQty: '6' }];
    const dated = (await revise(priced, { supplierDocDate: earlier, lines: sameLines }))
      .body as Detail & { supplierDocDate: string | null };
    expect(dated.supplierDocDate).toBe(earlier);
    expect(dated.costingVersion).toBe(2);
    expect(dated.lines[0]?.id).toBe(edited.lines[0]?.id);
    expect(dated.revisions.at(-1)?.changes).toEqual([
      expect.objectContaining({ kind: 'DOC_DATE', noteBefore: today, noteAfter: earlier }),
    ]);
    expect(await datesOf(priced)).toEqual([
      { document: earlier, accounting: earlier, entry: earlier },
    ]);
    expect(await owed(priced)).toBe('6600.00');
    // The books take no date after today.
    await revise(
      priced,
      {
        supplierDocDate: addDays(today, 1),
        lines: sameLines,
      },
      admin,
      422,
    );
    // A note dated before the chart's accounts (a typo on live, 2026-04-02 against rules from
    // 2026-11-05): the date is corrected in the history, and a note left that early still books,
    // on the receipt's own day, the delivery note's date kept on the document.
    const early = await receive('3', '3000');
    const earlyLine = (await app.get(ReceiptsService).get(early)).lines[0];
    const redated = (
      await revise(early, {
        supplierDocDate: '1999-12-20',
        lines: [{ lineId: earlyLine?.id, productUnitId: pcs, enteredQty: '3' }],
      })
    ).body as Detail & { supplierDocDate: string | null };
    expect(redated.supplierDocDate).toBe('1999-12-20');
    expect(redated.revisions.at(-1)?.changes).toEqual([
      expect.objectContaining({ kind: 'DOC_DATE', noteBefore: today, noteAfter: '1999-12-20' }),
    ]);
    await costReceiptAsTyped(app, admin, early);
    expect(await owed(early)).toBe('3000.00');
    const [bill] = (
      await sql.query<{ document_date: string; accounting_date: string }>(
        `SELECT document_date::text, accounting_date::text FROM fin.documents
          WHERE source_doc_type = 'GOODS_RECEIPT' AND source_doc_id = $1`,
        [String(early)],
      )
    ).rows;
    expect(bill).toEqual({ document_date: '1999-12-20', accounting_date: today });
    // The same when the account of that day was retired since (live 2026-12-28: a note of
    // 2021-12-27, the stock account until 2026-11-05 no longer active).
    const migrator = await connectAs('migrator');
    await migrator.query(
      `WITH retired AS (
         INSERT INTO fin.accounts (company_id, code, name, kind, normal_side, status)
         SELECT company_id, '140199', 'Хуучин бараа материал', kind, normal_side, 'INACTIVE'
           FROM fin.accounts WHERE code = '140101'
         RETURNING id, company_id)
       INSERT INTO fin.posting_rules (company_id, posting_key, account_id, effective_from)
       SELECT company_id, 'INVENTORY', id, DATE '2001-01-01' FROM retired
       UNION ALL
       SELECT company_id, 'INVENTORY', id, DATE '2002-01-01' FROM fin.accounts WHERE code = '140101'`,
    );
    await migrator.end();
    const retired = await receive('3', '3000');
    const retiredLine = (await app.get(ReceiptsService).get(retired)).lines[0];
    await revise(retired, {
      supplierDocDate: '2001-12-27',
      lines: [{ lineId: retiredLine?.id, productUnitId: pcs, enteredQty: '3' }],
    });
    await costReceiptAsTyped(app, admin, retired);
    expect(await owed(retired)).toBe('3000.00');
    const [late] = (
      await sql.query<{ document_date: string; accounting_date: string }>(
        `SELECT document_date::text, accounting_date::text FROM fin.documents
          WHERE source_doc_type = 'GOODS_RECEIPT' AND source_doc_id = $1`,
        [String(retired)],
      )
    ).rows;
    expect(late).toEqual({ document_date: '2001-12-27', accounting_date: today });
    // Prices are cost data: a keeper without the cost right cannot send one.
    const keeper = (await login(app, await seedUser(app, { roles: ['WAREHOUSE'] }))).accessToken;
    await revise(
      priced,
      {
        lines: [
          { lineId: edited.lines[0]?.id, productUnitId: pcs, enteredQty: '5', unitPrice: '1' },
        ],
      },
      keeper,
      403,
    );

    // A receipt not priced yet: 8 paid and 2 free become 5 paid. The price check takes the new count.
    const pending = await receive('8', '8000', '2');
    const line = (await app.get(ReceiptsService).get(pending)).lines.find((row) => !row.freeGoods);
    const changed = (
      await revise(pending, { lines: [{ lineId: line?.id, productUnitId: pcs, enteredQty: '5' }] })
    ).body as Detail;
    expect(changed.costingVersion).toBe(0);
    expect(changed.lines[0]?.docAmount).toBe('5000.00');
    expect(changed.noteTotalAmount).toBe('5000.00');
    await costReceiptAsTyped(app, admin, pending);
    expect(await owed(pending)).toBe('5000.00');
    // The header keeps both directions. The signed product line nets the reversed bonus too.
    const documents = await http()
      .get('/api/v1/reports/stock-documents')
      .query({ from: today, to: today, productId: flour.id })
      .set(bearer(admin))
      .expect(200);
    expect(documents.body).toMatchObject({
      rows: expect.arrayContaining([
        expect.objectContaining({
          docType: 'GR',
          docId: pending,
          inQty: '15',
          freeInQty: '2',
          outQty: '10',
        }),
      ]),
    });
    const products = await http()
      .get('/api/v1/reports/stock-documents/lines')
      .query({ docType: 'GR', docId: pending })
      .set(bearer(admin))
      .expect(200);
    expect(products.body).toMatchObject({
      data: [{ productId: flour.id, qty: '5', freeInQty: '0' }],
    });
    await inventoryMatches();

    // ADR-0362 (owner 2026-12-15): a posted receipt is deleted for good. Nothing is reversed: the
    // receipt, its stock rows and its entries in the books are gone, and the audit log keeps a line.
    const remove = (id: number, body: Record<string, unknown>, token = admin, status = 200) =>
      http().post(`/api/v1/receipts/${id}/delete`).set(bearer(token)).send(body).expect(status);
    const count = async (query: string, params: unknown[]) =>
      Number.parseInt((await sql.query<{ n: string }>(query, params)).rows[0]?.n ?? '-1', 10);
    const traces = async (id: number) => ({
      ledger: await count(
        `SELECT count(*)::text AS n FROM stock_ledger WHERE doc_type = 'GR' AND doc_id = $1`,
        [id],
      ),
      layers: await count(
        `SELECT count(*)::text AS n FROM stock_cost_layers WHERE source_doc_type = 'GR' AND source_doc_id = $1`,
        [id],
      ),
      costings: await count(
        `SELECT count(*)::text AS n FROM stock_valuation_adjustments WHERE doc_type = 'GR' AND doc_id = $1`,
        [id],
      ),
      documents: await count(
        `SELECT count(*)::text AS n FROM fin.documents
          WHERE (source_doc_type = 'GOODS_RECEIPT' AND source_doc_id = $1::text)
             OR (source_doc_type = 'RECEIPT_RECOST' AND source_doc_id LIKE $1::text || ':%')`,
        [id],
      ),
      receipt: await count(`SELECT count(*)::text AS n FROM goods_receipts WHERE id = $1`, [id]),
    });
    const onHand = async () =>
      (
        await sql.query<{ on_hand: string }>(
          'SELECT on_hand::text FROM warehouse_stock WHERE product_id = $1',
          [flour.id],
        )
      ).rows[0]?.on_hand;
    const reversalsBefore = await count(
      `SELECT count(*)::text AS n FROM stock_ledger WHERE movement_type = 'RECEIPT_REVERSAL'`,
      [],
    );
    const entriesBefore = await count(`SELECT count(*)::text AS n FROM fin.journal_entries`, []);
    const booksBefore = await balance('140101');
    const stockBefore = await stockValue();
    const onHandBefore = await onHand();
    // A priced receipt and one edited once: both leave no trace.
    const doomed = await receive('10', '10000');
    await costReceiptAsTyped(app, admin, doomed);
    const [doomedLine] = (await app.get(ReceiptsService).get(doomed)).lines;
    await revise(doomed, {
      reason: 'Тоо буруу',
      lines: [{ lineId: doomedLine?.id, productUnitId: pcs, enteredQty: '8' }],
    });
    expect((await traces(doomed)).documents).toBeGreaterThan(0);
    await remove(doomed, {}, admin, 422);
    const gone = (await remove(doomed, { reason: 'Давхар орсон' })).body as {
      number: string;
      archiveId: number;
    };
    expect(gone.number).toMatch(/^R-/);
    expect(await traces(doomed)).toEqual({
      ledger: 0,
      layers: 0,
      costings: 0,
      documents: 0,
      receipt: 0,
    });
    await http().get(`/api/v1/receipts/${doomed}`).set(bearer(admin)).expect(404);
    expect(await onHand()).toBe(onHandBefore);
    expect(Number.parseFloat((await balance('140101')) ?? '0')).toBeCloseTo(
      Number.parseFloat(booksBefore ?? '0'),
      1,
    );
    expect(Number.parseFloat((await stockValue()) ?? '0')).toBeCloseTo(
      Number.parseFloat(stockBefore ?? '0'),
      1,
    );
    // No entry and no stock row was added to undo it: the only rows that stay are the edit's own
    // reversal legs of other receipts.
    expect(await count(`SELECT count(*)::text AS n FROM fin.journal_entries`, [])).toBe(
      entriesBefore,
    );
    expect(
      await count(
        `SELECT count(*)::text AS n FROM stock_ledger WHERE movement_type = 'RECEIPT_REVERSAL'`,
        [],
      ),
    ).toBe(reversalsBefore);
    expect(
      await count(
        `SELECT count(*)::text AS n FROM audit_log
          WHERE entity = 'goods_receipts' AND entity_id = $1::text AND action = 'DELETE'`,
        [doomed],
      ),
    ).toBe(1);
    // A second delete finds nothing.
    await remove(doomed, { reason: 'Дахин' }, admin, 404);
    // «Архив» holds a whole copy of what left: the receipt, its lines, stock rows and book entries.
    type Archived = { id: number; kind: string; number: string; reason: string; lines: number };
    const archive = async () =>
      (await http().get('/api/v1/archive').set(bearer(admin)).expect(200)).body as Archived[];
    expect((await archive()).find((row) => row.id === gone.archiveId)).toEqual(
      expect.objectContaining({
        kind: 'GOODS_RECEIPT',
        number: gone.number,
        reason: 'Давхар орсон',
        lines: 2,
      }),
    );
    const kept = (
      await sql.query<{ ledger: number; documents: number; entries: number }>(
        `SELECT jsonb_array_length(payload->'stock'->'stockLedger') AS ledger,
                jsonb_array_length(payload->'books'->0->'documents') AS documents,
                jsonb_array_length(payload->'books'->0->'entries') AS entries
           FROM archived_documents WHERE id = $1`,
        [gone.archiveId],
      )
    ).rows[0];
    expect(kept?.ledger).toBeGreaterThan(0);
    expect(kept?.documents).toBeGreaterThan(0);
    expect(kept?.entries).toBe(kept?.documents);
    // Deleting it there removes the copy for good; the audit log keeps the line.
    await http().delete(`/api/v1/archive/${gone.archiveId}`).set(bearer(admin)).expect(204);
    expect((await archive()).some((row) => row.id === gone.archiveId)).toBe(false);
    await http().delete(`/api/v1/archive/${gone.archiveId}`).set(bearer(admin)).expect(404);
    expect(
      await count(
        `SELECT count(*)::text AS n FROM audit_log
          WHERE entity = 'archived_documents' AND entity_id = $1::text AND action = 'DELETE'`,
        [gone.archiveId],
      ),
    ).toBe(1);
    // A receipt not priced yet never made a bill: it is deleted the same way.
    const loose = await receive('10', '10000');
    await remove(loose, { reason: 'Буруу нийлүүлэгч' });
    expect((await traces(loose)).receipt).toBe(0);
    expect(await onHand()).toBe(onHandBefore);
    await inventoryMatches();
    // The right to edit a receipt is the right to delete it: a cashier has neither.
    const cashier = (await login(app, await seedUser(app, { roles: ['POS_CASHIER'] }))).accessToken;
    await remove(pending, { reason: 'Үгүй' }, cashier, 403);
    await http().get('/api/v1/archive').set(bearer(cashier)).expect(403);
    // Goods that have moved on stay with their receipt: most of the flour leaves, the last receipt's
    // layer is drawn on, and the receipt is no longer deleted.
    const drawn = await receive('10', '10000');
    await costReceiptAsTyped(app, admin, drawn);
    await issue(
      'INTERNAL_USE',
      { kind: 'OTHER', name: 'Оффис ФС устгал' },
      String(Number.parseFloat((await onHand()) ?? '0') - 4),
    );
    const refused = (await remove(drawn, { reason: 'Оройтсон' }, admin, 409)).body as {
      code: string;
    };
    expect(refused.code).toBe('RECEIPT_GOODS_USED');
    expect((await traces(drawn)).receipt).toBe(1);
  });

  it('sells beyond the stock at the average and books the difference when the goods arrive (ADR-0341)', async () => {
    // 1 on the shelf at 700; 4 sold: 1 from its layer, 3 from the hole at the average.
    const tea = await flow.product('8979', 'Цай ФС', '1000', '1');
    const draft = await flow.draft(shop, [{ productUnitId: flow.pcs(tea), qty: '4' }]);
    await flow.sell(draft.id, { 0: '4' });
    expect(await stockLines('SO', draft.id)).toEqual({
      '140101': '-2800.00',
      '610101': '2800.00',
    });
    const { rows: hole } = await sql.query<{ on_hand: string }>(
      `SELECT on_hand::text FROM warehouse_stock WHERE product_id = $1`,
      [tea.id],
    );
    expect(hole[0]?.on_hand).toBe('-3.000');
    // 5 found at 900: 3 fill the hole (left at 700, arrived at 900: 600 more cost of sales), 2 stay.
    const created = await http()
      .post('/api/v1/adjustments')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        warehouseId: flow.wh.id,
        reason: 'SURPLUS',
        lines: [
          {
            productUnitId: flow.pcs(tea),
            enteredQty: '5',
            binId: flow.shelf.id,
            unitCost: '900',
          },
        ],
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
    expect(await stockLines('ADJ', id)).toEqual({
      '140101': '3900.00',
      '511030': '-4500.00',
      '610101': '600.00',
    });
    const { rows: after } = await sql.query<{ on_hand: string; avg_cost: string }>(
      `SELECT on_hand::text, avg_cost::text FROM warehouse_stock WHERE product_id = $1`,
      [tea.id],
    );
    expect(after[0]).toEqual({ on_hand: '2.000', avg_cost: '900.0000' });
  });

  it('keeps the inventory account at the stock’s value', async () => {
    const books = Number.parseFloat((await balance('140101')) ?? '0');
    const stock = Number.parseFloat((await stockValue()) ?? '0');
    // The averages are rounded to 4 decimals: at most a few cents apart.
    expect(Math.abs(books - stock)).toBeLessThan(0.1);
  });

  it('clears every transaction and keeps the master data (deploy/store/reset-transactions.sql)', async () => {
    const script = readFileSync(
      join(__dirname, '../../../../deploy/store/reset-transactions.sql'),
      'utf8',
    );
    // Every document table of the store seed is cleared, except HR's attendance and requests.
    const kept = new Set(['public.hr_attendance_events', 'public.hr_requests']);
    const documents = Object.entries(STORE_SEED_TABLES)
      .filter(([name, rule]) => rule.note === 'documents' && !kept.has(name))
      .map(([name]) => name);
    expect(documents.filter((name) => !script.includes(`'${name}'`))).toEqual([]);

    const count = async (table: string) => {
      const { rows } = await sql.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`);
      return Number.parseInt(rows[0]?.n ?? '0', 10);
    };
    expect(await count('stock_ledger')).toBeGreaterThan(0);
    expect(await count('fin.journal_lines')).toBeGreaterThan(0);
    const products = await count('products');
    const customers = await count('customers');

    const superuser = await connectAs('admin');
    try {
      const body = script
        .split('\n')
        .filter((line) => !line.startsWith('\\'))
        .join('\n');
      await superuser.query(`BEGIN;\n${body}\nCOMMIT;`);
    } finally {
      await superuser.end();
    }

    for (const table of [
      'stock_ledger',
      'warehouse_stock',
      'stock_cost_layers',
      'goods_receipts',
      'sales_orders',
      'number_sequences',
      'fin.journal_lines',
      'fin.open_items',
      'fin.party_balances',
    ]) {
      expect([table, await count(table)]).toEqual([table, 0]);
    }
    expect(await count('products')).toBe(products);
    expect(await count('customers')).toBe(customers);
  });
});
