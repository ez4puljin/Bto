import type { NestExpressApplication } from '@nestjs/platform-express';
import { addMonths, businessDate } from '@tugeel/shared/time';
import type { Client } from 'pg';
import request from 'supertest';
import { FIN_DB, type FinDb, reconcileBooks } from '../../src/finance-core';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { financeApi, setSetting } from '../harness/finance';
import { bearer, login, seedUser } from '../harness/identity';
import {
  costReceiptAsTyped,
  expectReconciled,
  inventoryApi,
  postReceipt,
} from '../harness/inventory';
import { partnersApi } from '../harness/partners';

interface ReceiptJson {
  id: number;
  number: string;
  supplierId: number;
  supplierName: string;
  costingVersion: number;
  costedBy: string | null;
  vatRatePct: string;
  totals: { netTotal: string } | null;
  lines: { id: number; productUnitId: number; enteredQty: string }[];
  revisions: { reason: string | null; changes: Record<string, unknown>[] }[];
  code?: string;
}

/**
 * ADR-0430 (owner 2026-12-31 «баталсан орлого нийлүүлэгч солих боломжтой болго»): a posted receipt
 * entered under a wrong supplier is moved to the right one in place, its bill with it.
 */
describe('a posted receipt’s supplier is corrected', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let accountant: string;
  let item: ProductJson;
  let cashBox: { id: number };
  let count = 0;
  const today = businessDate();
  const http = () => request(app.getHttpServer());

  const supplier = async (vatPayer = false) => {
    count += 1;
    return (await partnersApi(app, admin).supplier({ name: `RRS нийлүүлэгч ${count}`, vatPayer }))
      .id;
  };
  const contract = (supplierId: number, rate: string) =>
    http()
      .put(`/api/v1/supplier-balances/${supplierId}/contract`)
      .set(bearer(admin))
      .send({ revision: 0, enabled: true, start: today, end: '', rate, groups: [], products: [] })
      .expect(200);
  const receipt = async (id: number): Promise<ReceiptJson> =>
    (await http().get(`/api/v1/receipts/${id}`).set(bearer(admin)).expect(200)).body as ReceiptJson;
  /** Two boxes at 13,200, VAT inside: 26,400. */
  const receive = async (
    supplierId: number,
    { priced = true, day = today }: { priced?: boolean; day?: string } = {},
  ): Promise<ReceiptJson> => {
    const draft = (
      await http()
        .post('/api/v1/receipts')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          supplierId,
          supplierDocDate: day,
          lines: [
            { productUnitId: unitOf(item, 'BOX').id, enteredQty: '2', docUnitPrice: '13200' },
          ],
        })
        .expect(201)
    ).body as { id: number };
    await postReceipt(app, admin, draft.id);
    if (priced) await costReceiptAsTyped(app, accountant, draft.id);
    return receipt(draft.id);
  };
  const revise = async (
    before: ReceiptJson,
    body: Record<string, unknown>,
    status = 200,
  ): Promise<ReceiptJson> =>
    (
      await http()
        .post(`/api/v1/receipts/${before.id}/revise`)
        .set(bearer(admin))
        .set(idempotency())
        .send({
          reason: 'Нийлүүлэгч буруу',
          lines: before.lines.map((line) => ({
            lineId: line.id,
            productUnitId: line.productUnitId,
            enteredQty: line.enteredQty,
          })),
          ...body,
        })
        .expect(status)
    ).body as ReceiptJson;
  const balance = async (supplierId: number) =>
    (
      (
        await http()
          .get(`/api/v1/supplier-balances/${supplierId}`)
          .set(bearer(accountant))
          .expect(200)
      ).body as { balance: string }
    ).balance;
  /** The receipt's whole books: account → signed amount, with the parties its documents name. */
  const books = async (id: number) => {
    const { rows } = await sql.query<{ code: string; amount: string }>(
      `SELECT a.code, (sum(l.debit) - sum(l.credit))::text AS amount
         FROM fin.documents d
         JOIN fin.journal_entries e ON e.company_id = d.company_id AND e.document_id = d.id
         JOIN fin.journal_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
         JOIN fin.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
        WHERE (d.source_doc_type = 'GOODS_RECEIPT' AND d.source_doc_id = $1)
           OR (d.source_doc_type = 'RECEIPT_RECOST' AND d.source_doc_id LIKE $2)
        GROUP BY a.code HAVING sum(l.debit) <> sum(l.credit) ORDER BY a.code`,
      [String(id), `${id}:%`],
    );
    return Object.fromEntries(rows.map((row) => [row.code, row.amount]));
  };
  const texts = async (id: number) =>
    (
      await sql.query<{ party: string; document: string; entry: string }>(
        `SELECT DISTINCT p.name AS party, d.description AS document, e.description AS entry
           FROM fin.documents d
           JOIN fin.parties p ON p.id = d.party_id
           JOIN fin.journal_entries e ON e.company_id = d.company_id AND e.document_id = d.id
          WHERE d.source_doc_type = 'GOODS_RECEIPT' AND d.source_doc_id = $1`,
        [String(id)],
      )
    ).rows;
  const stockOf = async (id: number) =>
    (
      await sql.query(
        `SELECT count(*)::text AS n, sum(qty_base)::text AS qty FROM stock_ledger
          WHERE doc_type = 'GR' AND doc_id = $1`,
        [id],
      )
    ).rows[0] as unknown;

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    accountant = (await login(app, await seedUser(app, { roles: ['ACCOUNTANT'] }))).accessToken;
    await setSetting(app, admin, 'company.vat_payer', true, today);
    await setSetting(app, admin, 'tax.vat_rate_pct', '10', today);
    const inventory = inventoryApi(app, admin);
    const warehouse = await inventory.warehouse('RRS1');
    const catalog = catalogApi(app, admin);
    item = await catalog.product({
      sku: '9974501',
      name: 'RRS ундаа',
      categoryId: await catalog.category('RRS ундаа'),
      baseUomId: await catalog.uomId('PCS'),
      units: [{ uomId: await catalog.uomId('BOX'), factorToBase: '12' }],
    });
    await inventory.setHome(item.id, warehouse.id);
    cashBox = await financeApi(app, admin).cashBox('RRS-CASH');
  });
  afterAll(async () => {
    if (app) {
      await expectReconciled(app);
      const runs = await reconcileBooks(app.get<FinDb>(FIN_DB), 'MANUAL');
      expect(runs.every((run) => run.status === 'OK')).toBe(true);
    }
    await sql?.end();
    await app?.close();
  });

  it('moves a priced receipt’s bill to the other supplier, its VAT and contract with it', async () => {
    const wrong = await supplier(true);
    const right = await supplier();
    await contract(wrong, '10');
    const before = await receive(wrong);
    const stock = await stockOf(before.id);
    expect(await books(before.id)).toEqual({
      '130301': '2160.00',
      '140101': '24000.00',
      '310101': '-23760.00',
      '520202': '-2400.00',
    });

    const after = await revise(before, { supplierId: right });
    expect(after).toMatchObject({
      supplierId: right,
      number: before.number,
      vatRatePct: '0',
      costedBy: before.costedBy,
      totals: { netTotal: '26400.00' },
    });
    // The other supplier pays no VAT and has no contract: the whole note is stock and debt.
    expect(await books(before.id)).toEqual({ '140101': '26400.00', '310101': '-26400.00' });
    expect(await balance(wrong)).toBe('0.00');
    expect(await balance(right)).toBe('26400.00');
    expect(await stockOf(before.id)).toEqual(stock);
    expect(await texts(before.id)).toEqual([
      {
        party: after.supplierName,
        document: `${before.number} — ${after.supplierName}`,
        entry: `${before.number} — ${after.supplierName}`,
      },
    ]);
    expect(after.revisions).toEqual([
      expect.objectContaining({
        reason: 'Нийлүүлэгч буруу',
        changes: [
          expect.objectContaining({
            kind: 'SUPPLIER',
            noteBefore: expect.stringContaining(before.supplierName),
            noteAfter: expect.stringContaining(after.supplierName),
          }),
        ],
      }),
    ]);

    // And back: the first supplier's agreement and VAT apply again.
    await revise(after, { supplierId: wrong });
    expect(await books(before.id)).toEqual({
      '130301': '2160.00',
      '140101': '24000.00',
      '310101': '-23760.00',
      '520202': '-2400.00',
    });
    expect(await balance(wrong)).toBe('23760.00');
    expect(await balance(right)).toBe('0.00');
    // A later price check keeps to the agreement chosen now.
    const { costingVersion } = await receipt(before.id);
    await http()
      .put(`/api/v1/receipts/${before.id}/costs`)
      .set(bearer(admin))
      .set(idempotency())
      .send({
        costingVersion,
        lines: [{ lineId: before.lines[0]?.id, amount: '33000' }],
      })
      .expect(200);
    expect(await balance(wrong)).toBe('29700.00');
  });

  it('changes the supplier, the date and a count in one edit', async () => {
    const wrong = await supplier();
    const right = await supplier();
    const before = await receive(wrong);
    const day = `${addMonths(`${today.slice(0, 7)}-01`, -1).slice(0, 7)}-15`;
    const line = before.lines[0];
    const after = await revise(before, {
      supplierId: right,
      supplierDocDate: day,
      lines: [{ lineId: line?.id, productUnitId: line?.productUnitId, enteredQty: '3' }],
    });
    expect(after.supplierId).toBe(right);
    expect(await balance(wrong)).toBe('0.00');
    expect(await balance(right)).toBe('39600.00');
    expect(after.revisions.at(-1)?.changes.map((change) => change.kind)).toEqual([
      'CHANGED',
      'SUPPLIER',
      'DOC_DATE',
    ]);
  });

  it('changes a receipt whose prices are still to come: the bill is the other supplier’s', async () => {
    const wrong = await supplier();
    const right = await supplier(true);
    const before = await receive(wrong, { priced: false });
    const after = await revise(before, { supplierId: right });
    expect(after).toMatchObject({ supplierId: right, vatRatePct: '10', costingVersion: 0 });
    await costReceiptAsTyped(app, accountant, before.id);
    expect(await balance(wrong)).toBe('0.00');
    expect(await balance(right)).toBe('26400.00');
    expect(await books(before.id)).toMatchObject({ '130301': '2400.00' });
    // The product is the other supplier's too from now on.
    const { rows } = await sql.query(
      'SELECT 1 FROM product_suppliers WHERE product_id = $1 AND supplier_id = $2',
      [item.id, right],
    );
    expect(rows).toHaveLength(1);
  });

  it('refuses once its debt was paired with a payment, and in a closed month', async () => {
    const wrong = await supplier();
    const right = await supplier();
    const before = await receive(wrong);
    const finance = financeApi(app, accountant);
    await finance
      .journal({
        entryDate: today,
        description: 'RRS төлбөр',
        lines: [
          { accountId: (await finance.account('310101')).id, debit: '1000', supplierId: wrong },
          {
            accountId: (await finance.account('100101')).id,
            credit: '1000',
            moneyAccountId: cashBox.id,
          },
        ],
      })
      .expect(201);
    const { data } = (
      await http()
        .get(`/api/v1/supplier-balances/${wrong}/open-items`)
        .set(bearer(accountant))
        .expect(200)
    ).body as { data: { id: number; side: string }[] };
    await http()
      .post('/api/v1/finance/allocations')
      .set(bearer(accountant))
      .set(idempotency())
      .send({
        supplierId: wrong,
        pairs: [
          {
            debitItemId: data.find((row) => row.side === 'DEBIT')?.id,
            creditItemId: data.find((row) => row.side === 'CREDIT')?.id,
            amount: '1000',
          },
        ],
      })
      .expect(201);
    expect((await revise(before, { supplierId: right }, 409)).code).toBe(
      'RECEIPT_SUPPLIER_SETTLED',
    );
    expect((await receipt(before.id)).supplierId).toBe(wrong);
    expect(await balance(wrong)).toBe('25400.00');

    const day = `${addMonths(`${today.slice(0, 7)}-01`, -2).slice(0, 7)}-15`;
    const old = await receive(wrong, { day });
    const period = (action: string, body?: Record<string, unknown>) =>
      http()
        .post(`/api/v1/finance/periods/${day.slice(0, 7)}/${action}`)
        .set(bearer(admin))
        .set(idempotency())
        .send(body);
    await period('close').expect(200);
    try {
      expect((await revise(old, { supplierId: right }, 409)).code).toBe(
        'RECEIPT_SUPPLIER_PERIOD_CLOSED',
      );
    } finally {
      await period('reopen', { reason: 'Шалгалтын дараа' }).expect(200);
    }
    // A supplier that does not exist changes nothing.
    await revise(old, { supplierId: 999999 }, 404);
  });
});
