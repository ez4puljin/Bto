import type { NestExpressApplication } from '@nestjs/platform-express';
import { addDays, addMonths, businessDate } from '@tugeel/shared/time';
import type { Client } from 'pg';
import request from 'supertest';
import { FIN_DB, type FinDb, reconcileBooks } from '../../src/finance-core';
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

interface ReceiptJson {
  id: number;
  supplierDocDate: string | null;
  costingVersion: number;
  totals: { docTotal: string; netTotal: string } | null;
  lines: {
    id: number;
    unitName: string;
    units: { id: number; name: string; factor: string }[];
    enteredQty: string;
    qtyBase: string;
    docUnitPrice: string | null;
    docAmount: string | null;
  }[];
  revisions: { reason: string | null; changes: Record<string, unknown>[] }[];
}

/**
 * ADR-0419 (owner 2026-12-28): a posted receipt taken in by the box is written in pieces, its line's
 * whole amount can be typed, its date changes after its prices are confirmed too, and every edit
 * says why.
 */
describe('a posted receipt’s unit, amount and date are corrected', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let keeper: string;
  let supplierId: number;
  let warehouseId: number;
  let item: ProductJson;
  const today = businessDate();
  const http = () => request(app.getHttpServer());
  const pcs = () => unitOf(item, 'PCS').id;
  const box = () => unitOf(item, 'BOX').id;

  const receipt = async (id: number): Promise<ReceiptJson> =>
    (await http().get(`/api/v1/receipts/${id}`).set(bearer(admin)).expect(200)).body as ReceiptJson;
  /** A receipt of boxes at a price a box, its prices confirmed unless `priced` is false. */
  const receive = async (qty: string, price: string, priced = true): Promise<ReceiptJson> => {
    const draft = await http()
      .post('/api/v1/receipts')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        supplierId,
        supplierDocDate: today,
        lines: [{ productUnitId: box(), enteredQty: qty, docUnitPrice: price }],
      })
      .expect(201);
    const { id } = draft.body as { id: number };
    await postReceipt(app, admin, id);
    if (priced) await costReceiptAsTyped(app, admin, id);
    return receipt(id);
  };
  const revise = async (
    id: number,
    body: Record<string, unknown>,
    status = 200,
    token = admin,
  ): Promise<ReceiptJson & { code?: string }> =>
    (
      await http()
        .post(`/api/v1/receipts/${id}/revise`)
        .set(bearer(token))
        .set(idempotency())
        .send({ reason: 'Засвар', ...body })
        .expect(status)
    ).body as ReceiptJson;
  const ledgerOf = async (id: number) =>
    (
      await sql.query<{ n: string; qty: string }>(
        `SELECT count(*)::text AS n, sum(qty_base)::text AS qty FROM stock_ledger
          WHERE doc_type = 'GR' AND doc_id = $1`,
        [id],
      )
    ).rows[0];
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
  const billOf = async (id: number) =>
    (
      await sql.query<Record<string, string | null>>(
        `SELECT d.document_date::text AS document, e.entry_date::text AS entry,
                p.code AS period, i.item_date::text AS item
           FROM fin.documents d
           JOIN fin.journal_entries e ON e.company_id = d.company_id AND e.document_id = d.id
           JOIN fin.fiscal_periods p ON p.company_id = e.company_id AND p.id = e.period_id
           LEFT JOIN fin.open_items i ON i.company_id = d.company_id AND i.document_id = d.id
          WHERE d.source_doc_type = 'GOODS_RECEIPT' AND d.source_doc_id = $1`,
        [String(id)],
      )
    ).rows;

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    warehouseId = (await inventory.warehouse('RRU1')).id;
    keeper = (
      await login(app, await seedUser(app, { roles: ['WAREHOUSE'], warehouseIds: [warehouseId] }))
    ).accessToken;
    supplierId = (await partnersApi(app, admin).supplier({ name: 'RRU нийлүүлэгч' })).id;
    const catalog = catalogApi(app, admin);
    item = await catalog.product({
      sku: '9974401',
      name: 'RRU ундаа',
      categoryId: await catalog.category('RRU ундаа'),
      baseUomId: await catalog.uomId('PCS'),
      units: [{ uomId: await catalog.uomId('BOX'), factorToBase: '30' }],
    });
    await inventory.setHome(item.id, warehouseId);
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

  it('writes 20 boxes as 600 pieces: no stock, cost or debt moves', async () => {
    const before = await receive('20', '45000');
    expect(before.lines[0]?.units.map((unit) => unit.factor)).toEqual(['1', '30']);
    const ledger = await ledgerOf(before.id);
    const after = await revise(before.id, {
      reason: 'Нэгж солив',
      lines: [{ lineId: before.lines[0]?.id, productUnitId: pcs(), enteredQty: '600' }],
    });
    expect(after.lines[0]).toMatchObject({
      id: before.lines[0]?.id,
      enteredQty: '600',
      qtyBase: '600',
      docUnitPrice: '1500.00',
      docAmount: '900000.00',
    });
    expect(after.costingVersion).toBe(before.costingVersion);
    expect(await ledgerOf(before.id)).toEqual(ledger);
    expect(await owed(before.id)).toBe('900000.00');
    expect(after.revisions).toEqual([
      expect.objectContaining({
        reason: 'Нэгж солив',
        changes: [
          expect.objectContaining({
            kind: 'UNIT',
            qtyBefore: expect.stringMatching(/^20 /),
            qtyAfter: expect.stringMatching(/^600 /),
          }),
        ],
      }),
    ]);
  });

  it('keeps the amount when the price a piece does not divide it', async () => {
    const before = await receive('1', '1000');
    const after = await revise(before.id, {
      lines: [{ lineId: before.lines[0]?.id, productUnitId: pcs(), enteredQty: '30' }],
    });
    expect(after.lines[0]).toMatchObject({ enteredQty: '30', docAmount: '1000.00' });
    expect(after.totals).toMatchObject({ docTotal: '1000.00', netTotal: '1000.00' });
    expect(await owed(before.id)).toBe('1000.00');
  });

  it('takes the number as pieces when only the unit was wrong: stock falls, the amount stays', async () => {
    const before = await receive('40', '100');
    expect(await ledgerOf(before.id)).toEqual({ n: '1', qty: '1200.000' });
    const after = await revise(before.id, {
      lines: [{ lineId: before.lines[0]?.id, productUnitId: pcs(), enteredQty: '40' }],
    });
    expect(after.lines[0]).toMatchObject({ enteredQty: '40', qtyBase: '40', docAmount: '4000.00' });
    expect((await ledgerOf(before.id))?.qty).toBe('40.000');
    expect(await owed(before.id)).toBe('4000.00');
  });

  it('keeps a typed amount to the tugrik, the unit price its rounded share', async () => {
    const before = await receive('20', '45000');
    const after = await revise(before.id, {
      lines: [
        { lineId: before.lines[0]?.id, productUnitId: box(), enteredQty: '7', amount: '100000' },
      ],
    });
    expect(after.lines[0]).toMatchObject({ enteredQty: '7', docAmount: '100000.00' });
    expect(after.totals?.netTotal).toBe('100000.00');
    expect(await owed(before.id)).toBe('100000.00');
    expect(after.revisions.at(-1)?.changes).toEqual([
      expect.objectContaining({
        kind: 'CHANGED',
        amountBefore: '900000.00',
        amountAfter: '100000.00',
      }),
    ]);
    // A price and an amount together say two things.
    await revise(
      before.id,
      {
        lines: [
          {
            lineId: after.lines[0]?.id,
            productUnitId: box(),
            enteredQty: '7',
            amount: '100000',
            unitPrice: '5',
          },
        ],
      },
      422,
    );
  });

  it('corrects a receipt whose prices are still to come', async () => {
    const before = await receive('2', '3000', false);
    const after = await revise(before.id, {
      lines: [{ lineId: before.lines[0]?.id, productUnitId: pcs(), enteredQty: '60' }],
    });
    expect(after.lines[0]).toMatchObject({ enteredQty: '60', docUnitPrice: '100.00' });
    await costReceiptAsTyped(app, admin, before.id);
    expect(await owed(before.id)).toBe('6000.00');
  });

  it('moves a priced receipt to another day, its bill with it', async () => {
    const before = await receive('1', '30000');
    const lines = [{ lineId: before.lines[0]?.id, productUnitId: box(), enteredQty: '1' }];
    const day = `${addMonths(`${today.slice(0, 7)}-01`, -1).slice(0, 7)}-15`;
    const after = await revise(before.id, { supplierDocDate: day, lines });
    expect(after.supplierDocDate).toBe(day);
    expect(after.costingVersion).toBe(before.costingVersion);
    expect(await billOf(before.id)).toEqual([
      { document: day, entry: day, period: day.slice(0, 7), item: day },
    ]);
    expect(await owed(before.id)).toBe('30000.00');

    // The day and the lines in one edit: the re-costing goes to the new day too.
    const both = await revise(before.id, {
      supplierDocDate: today,
      lines: [{ ...lines[0], enteredQty: '2' }],
    });
    expect(both.costingVersion).toBeGreaterThan(before.costingVersion);
    expect(await owed(before.id)).toBe('60000.00');
    expect((await billOf(before.id)).map((row) => row.entry)).toEqual([today]);

    // No day after today; and nothing moves out of a closed month.
    const line = { lineId: both.lines[0]?.id, productUnitId: box(), enteredQty: '2' };
    await revise(before.id, { supplierDocDate: addDays(today, 1), lines: [line] }, 422);
    await revise(before.id, { supplierDocDate: day, lines: [line] });
    const period = (action: string, body?: Record<string, unknown>) =>
      http()
        .post(`/api/v1/finance/periods/${day.slice(0, 7)}/${action}`)
        .set(bearer(admin))
        .set(idempotency())
        .send(body);
    await period('close').expect(200);
    try {
      const refused = await revise(before.id, { supplierDocDate: today, lines: [line] }, 409);
      expect(refused.code).toBe('RECEIPT_DATE_PERIOD_CLOSED');
      expect((await receipt(before.id)).supplierDocDate).toBe(day);
    } finally {
      await period('reopen', { reason: 'Шалгалтын дараа' }).expect(200);
    }
  });

  it('asks why on every edit, and for the cost right to type an amount', async () => {
    const before = await receive('1', '30000');
    const line = { lineId: before.lines[0]?.id, productUnitId: box(), enteredQty: '2' };
    await revise(before.id, { reason: undefined, lines: [line] }, 422);
    await revise(before.id, { reason: '   ', lines: [line] }, 422);
    await revise(before.id, { lines: [{ ...line, amount: '5' }] }, 403, keeper);
    // A keeper corrects the unit without seeing a price; the amount stays.
    const units = await revise(
      before.id,
      { lines: [{ lineId: line.lineId, productUnitId: pcs(), enteredQty: '30' }] },
      200,
      keeper,
    );
    expect(units.lines[0]?.docAmount ?? null).toBeNull();
    expect((await receipt(before.id)).lines[0]).toMatchObject({
      enteredQty: '30',
      docAmount: '30000.00',
    });
  });
});
