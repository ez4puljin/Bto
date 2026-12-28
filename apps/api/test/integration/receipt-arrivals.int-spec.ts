import type { NestExpressApplication } from '@nestjs/platform-express';
import { addDays, businessDate } from '@tugeel/shared/time';
import type { Client } from 'pg';
import request from 'supertest';
import { FIN_DB, type FinDb, reconcileBooks } from '../../src/finance-core';
import { ReorderControlService } from '../../src/modules/procurement/services/reorder-control.service';
import { ReceivedProductsService } from '../../src/modules/reporting/services/received-products.service';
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
import { pricingApi } from '../harness/pricing';

interface LineJson {
  id: number;
  productId: number;
  warehouseId: number;
  enteredQty: string;
  docAmount: string | null;
  docUnitPrice: string | null;
  awaited: boolean;
  expectedOn: string | null;
  arrivedAt: string | null;
}
interface ReceiptJson {
  id: number;
  number: string;
  code?: string;
  expectedOn: string | null;
  costingVersion: number;
  costedAt: string | null;
  totals: { netTotal: string; docTotal: string };
  warehouses: { id: number }[];
  lines: LineJson[];
  revisions: { reason: string | null; changes: Record<string, unknown>[] }[];
}

/**
 * ADR-0421 (owner 2026-12-28): a receipt is taken in now for goods that come on a later day. Its
 * supplier's bill is made with its prices; the goods wait in TRANSIT until their arrival is
 * confirmed, whole or in part, or they are awaited on another day.
 */
describe('a receipt whose goods arrive later', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let keeper: string;
  let supplierId: number;
  let first: number;
  let second: number;
  let transit: number;
  let tea: ProductJson;
  let salt: ProductJson;
  const today = businessDate();
  const soon = addDays(today, 3);
  const later = addDays(today, 9);
  const http = () => request(app.getHttpServer());
  const pcs = (item: ProductJson) => unitOf(item, 'PCS').id;

  const get = async (id: number): Promise<ReceiptJson> =>
    (await http().get(`/api/v1/receipts/${id}`).set(bearer(admin)).expect(200)).body as ReceiptJson;
  const draft = async (
    lines: Record<string, unknown>[],
    header: Record<string, unknown> = {},
    status = 201,
  ): Promise<ReceiptJson> =>
    (
      await http()
        .post('/api/v1/receipts')
        .set(bearer(admin))
        .set(idempotency())
        .send({ supplierId, supplierDocDate: today, expectedOn: soon, ...header, lines })
        .expect(status)
    ).body as ReceiptJson;
  /** A posted receipt of tea at 1,000 and salt at 500, its goods awaited in three days. */
  const awaiting = async (teaQty = '10', saltQty = '20', priced = true): Promise<ReceiptJson> => {
    const { id } = await draft([
      { productUnitId: pcs(tea), enteredQty: teaQty, docUnitPrice: '1000' },
      { productUnitId: pcs(salt), enteredQty: saltQty, docUnitPrice: '500' },
    ]);
    await postReceipt(app, admin, id);
    if (priced) await costReceiptAsTyped(app, admin, id);
    return get(id);
  };
  const act = async (
    id: number,
    action: 'arrive' | 'postpone' | 'revise',
    body: Record<string, unknown>,
    status = 200,
    token = admin,
  ): Promise<ReceiptJson> =>
    (
      await http()
        .post(`/api/v1/receipts/${id}/${action}`)
        .set(bearer(token))
        .set(idempotency())
        .send(body)
        .expect(status)
    ).body as ReceiptJson;
  const lineOf = (receipt: ReceiptJson, item: ProductJson, pick = (_: LineJson) => true) => {
    const line = receipt.lines.find((one) => one.productId === item.id && pick(one));
    if (!line) throw new Error('line expected');
    return line;
  };
  const stock = async (warehouseId: number, item: ProductJson) => {
    const { rows } = await sql.query<{ on_hand: string; avg_cost: string }>(
      `SELECT on_hand::text, avg_cost::text FROM warehouse_stock
        WHERE warehouse_id = $1 AND product_id = $2`,
      [warehouseId, item.id],
    );
    return { onHand: Number(rows[0]?.on_hand ?? 0), avg: Number(rows[0]?.avg_cost ?? 0) };
  };
  /** The credit the supplier's payable took from a receipt. */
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
  const entries = async () =>
    (await sql.query<{ n: string }>('SELECT count(*)::text AS n FROM fin.journal_entries')).rows[0]
      ?.n;

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    first = (await inventory.warehouse('RAR1')).id;
    second = (await inventory.warehouse('RAR2')).id;
    keeper = (
      await login(app, await seedUser(app, { roles: ['WAREHOUSE'], warehouseIds: [second] }))
    ).accessToken;
    transit = Number(
      (await sql.query<{ id: string }>(`SELECT id FROM warehouses WHERE kind = 'TRANSIT'`)).rows[0]
        ?.id,
    );
    supplierId = (await partnersApi(app, admin).supplier({ name: 'RAR нийлүүлэгч' })).id;
    const catalog = catalogApi(app, admin);
    const categoryId = await catalog.category('RAR бараа');
    const baseUomId = await catalog.uomId('PCS');
    tea = await catalog.product({ sku: '9974501', name: 'RAR цай', categoryId, baseUomId });
    salt = await catalog.product({ sku: '9974502', name: 'RAR давс', categoryId, baseUomId });
    await inventory.setHome(tea.id, first);
    await inventory.setHome(salt.id, first);
    const pricing = pricingApi(app, admin);
    const profile = await pricing.profile('RAR үнэ');
    await pricing.terms(tea.id, '1500', profile, null);
  });
  afterEach(async () => {
    await expectReconciled(app);
    const runs = await reconcileBooks(app.get<FinDb>(FIN_DB), 'MANUAL');
    expect(runs.every((run) => run.status === 'OK')).toBe(true);
  });
  afterAll(async () => {
    await sql?.end();
    await app?.close();
  });

  it('owes the supplier at once, and the goods wait outside every warehouse', async () => {
    await draft([], { expectedOn: addDays(today, -1) }, 422);
    const receipt = await awaiting();
    expect(receipt.expectedOn).toBe(soon);
    expect(receipt.warehouses.map((row) => row.id)).toEqual([first]);
    expect(receipt.lines).toEqual([
      expect.objectContaining({ awaited: true, expectedOn: soon, warehouseId: first }),
      expect.objectContaining({ awaited: true, expectedOn: soon, warehouseId: first }),
    ]);
    expect(await owed(receipt.id)).toBe('20000.00');
    expect((await stock(first, tea)).onHand).toBe(0);
    expect(await stock(transit, tea)).toEqual({ onHand: 10, avg: 1000 });

    // Listed as awaited, counted as coming by the reorder window, not yet among the goods received.
    const list = (await http().get('/api/v1/receipts/awaited').set(bearer(admin)).expect(200))
      .body as { receiptId: number; expectedOn: string; lines: LineJson[] }[];
    const row = list.find((one) => one.receiptId === receipt.id);
    expect(row).toMatchObject({ expectedOn: soon });
    expect(row?.lines).toHaveLength(2);
    expect(row?.lines[0]).not.toHaveProperty('docAmount');
    const page = (
      await http()
        .get(`/api/v1/receipts?awaited=true&warehouseId=${first}`)
        .set(bearer(admin))
        .expect(200)
    ).body as { data: { id: number; awaitedLines: number; expectedOn: string }[] };
    expect(page.data.find((one) => one.id === receipt.id)).toMatchObject({
      awaitedLines: 2,
      expectedOn: soon,
    });
    const coming = await app.get(ReorderControlService).onTheWay([tea.id, salt.id]);
    expect(coming.get(tea.id)?.toFixed()).toBe('10');
    const received = await app
      .get(ReceivedProductsService)
      .report({ from: today, to: today, warehouseIds: [first] });
    expect(received.products.map((one) => one.productId)).not.toContain(tea.id);

    const booked = await entries();
    const arrived = await act(receipt.id, 'arrive', {
      lines: receipt.lines.map((line) => ({ lineId: line.id })),
    });
    expect(arrived.lines.every((line) => !line.awaited && line.arrivedAt !== null)).toBe(true);
    expect(await stock(first, tea)).toEqual({ onHand: 10, avg: 1000 });
    expect(await stock(first, salt)).toEqual({ onHand: 20, avg: 500 });
    expect((await stock(transit, tea)).onHand).toBe(0);
    // Between two places of the stock account: no entry, the same debt.
    expect(await entries()).toBe(booked);
    expect(await owed(receipt.id)).toBe('20000.00');
    expect(arrived.revisions.at(-1)?.changes).toEqual([
      expect.objectContaining({ kind: 'ARRIVED', qtyBefore: null }),
      expect.objectContaining({ kind: 'ARRIVED', qtyBefore: null }),
    ]);
    const again = await act(
      receipt.id,
      'arrive',
      { lines: [{ lineId: receipt.lines[0]?.id }] },
      409,
    );
    expect(again.code).toBe('RECEIPT_LINE_NOT_AWAITED');
    const after = await app
      .get(ReceivedProductsService)
      .report({ from: today, to: today, warehouseIds: [first] });
    expect(after.products.map((one) => one.productId)).toContain(tea.id);
  });

  it('awaits only the goods that did not come on another day', async () => {
    const receipt = await awaiting('5', '6');
    const saltLine = lineOf(receipt, salt);
    await act(receipt.id, 'postpone', { lineIds: [saltLine.id], expectedOn: '2026-02-31' }, 422);
    await act(
      receipt.id,
      'postpone',
      { lineIds: [saltLine.id], expectedOn: addDays(today, -1) },
      422,
    );
    const postponed = await act(receipt.id, 'postpone', {
      lineIds: [saltLine.id],
      expectedOn: later,
      reason: 'Машин эвдэрсэн',
    });
    expect(lineOf(postponed, tea).expectedOn).toBe(soon);
    expect(lineOf(postponed, salt)).toMatchObject({ expectedOn: later, awaited: true });
    expect(postponed.revisions.at(-1)).toMatchObject({
      reason: 'Машин эвдэрсэн',
      changes: [expect.objectContaining({ kind: 'POSTPONED', noteBefore: soon, noteAfter: later })],
    });
    const had = (await stock(first, tea)).onHand;
    const came = await act(receipt.id, 'arrive', {
      lines: [{ lineId: lineOf(postponed, tea).id }],
    });
    expect((await stock(first, tea)).onHand).toBe(had + 5);
    expect(lineOf(came, salt).awaited).toBe(true);
    expect((await stock(transit, salt)).onHand).toBe(6);
    await act(receipt.id, 'arrive', { lines: [{ lineId: saltLine.id }] });
  });

  it('splits a line of which a part came, to the tugrik, with its discounts', async () => {
    const { id } = await draft([
      { productUnitId: pcs(tea), enteredQty: '7', docAmount: '10000' },
      { productUnitId: pcs(salt), enteredQty: '10', docUnitPrice: '500' },
    ]);
    const before = await get(id);
    await http()
      .put(`/api/v1/receipts/${id}/discounts`)
      .set(bearer(admin))
      .send({
        discounts: [
          { kind: 'LINES', pct: '10', lineIds: [lineOf(before, tea).id] },
          { kind: 'NOTE', amount: '333' },
        ],
      })
      .expect(200);
    await postReceipt(app, admin, id);
    await costReceiptAsTyped(app, admin, id);
    const receipt = await get(id);
    const debt = await owed(id);
    expect(debt).toBe('13667.00');
    const teaLine = lineOf(receipt, tea);
    await act(id, 'arrive', { lines: [{ lineId: teaLine.id, enteredQty: '8' }] }, 422);
    const had = (await stock(first, tea)).onHand;
    const came = await act(id, 'arrive', {
      lines: [{ lineId: teaLine.id, enteredQty: '3' }],
      restExpectedOn: later,
    });
    const here = lineOf(came, tea, (line) => !line.awaited);
    const rest = lineOf(came, tea, (line) => line.awaited);
    expect(here).toMatchObject({
      enteredQty: '3',
      docAmount: '4285.71',
      arrivedAt: expect.any(String),
    });
    expect(rest).toMatchObject({ enteredQty: '4', docAmount: '5714.29', expectedOn: later });
    expect((await stock(first, tea)).onHand).toBe(had + 3);
    expect((await stock(transit, tea)).onHand).toBe(4);
    expect(came.totals).toEqual({ ...receipt.totals, pricedLines: 3 });
    expect(await owed(id)).toBe(debt);
    // Splitting is no price check: who confirmed the prices, and when, stays.
    expect(came.costedAt).toBe(receipt.costedAt);
    expect(came.revisions).toHaveLength(1);
    expect(came.revisions[0]?.changes).toEqual([
      expect.objectContaining({
        kind: 'ARRIVED',
        qtyAfter: expect.stringMatching(/^3 /),
        qtyBefore: expect.stringMatching(/^4 /),
        noteAfter: later,
      }),
    ]);
    await act(id, 'arrive', {
      lines: [{ lineId: rest.id }, { lineId: lineOf(came, salt).id }],
    });
    expect(await owed(id)).toBe(debt);
    expect((await stock(transit, tea)).onHand).toBe(0);
  });

  it('takes the prices after a part has arrived', async () => {
    const receipt = await awaiting('4', '8', false);
    const came = await act(receipt.id, 'arrive', {
      lines: [
        { lineId: lineOf(receipt, tea).id, enteredQty: '1' },
        { lineId: lineOf(receipt, salt).id, warehouseId: second },
      ],
    });
    expect(await owed(receipt.id)).toBe('0');
    expect((await stock(second, salt)).onHand).toBe(8);
    expect(came.totals.docTotal).toBe('8000.00');
    await costReceiptAsTyped(app, admin, receipt.id);
    expect(await owed(receipt.id)).toBe('8000.00');
    expect(await stock(second, salt)).toEqual({ onHand: 8, avg: 500 });
    expect(await stock(transit, tea)).toEqual({ onHand: 3, avg: 1000 });
    await act(receipt.id, 'arrive', {
      lines: [{ lineId: lineOf(came, tea, (line) => line.awaited).id }],
    });
  });

  it('lets only the keepers of the place confirm', async () => {
    const receipt = await awaiting('2', '3');
    const line = lineOf(receipt, tea);
    await act(receipt.id, 'arrive', { lines: [{ lineId: line.id }] }, 403, keeper);
    const had = (await stock(second, tea)).onHand;
    // Theirs, once the goods go to their warehouse.
    await act(
      receipt.id,
      'arrive',
      { lines: [{ lineId: line.id, warehouseId: second }] },
      200,
      keeper,
    );
    expect((await stock(second, tea)).onHand).toBe(had + 2);
    await act(receipt.id, 'arrive', { lines: [{ lineId: lineOf(receipt, salt).id }] });
  });

  it('is edited and deleted while its goods are awaited', async () => {
    const receipt = await awaiting('6', '6');
    const had = (await stock(first, tea)).onHand;
    const edited = await act(receipt.id, 'revise', {
      reason: 'Тоо засав',
      lines: [
        {
          lineId: lineOf(receipt, tea).id,
          productUnitId: pcs(tea),
          enteredQty: '9',
          warehouseId: second,
        },
        { productUnitId: pcs(salt), enteredQty: '2', unitPrice: '700' },
      ],
    });
    expect(edited.lines).toHaveLength(2);
    expect(lineOf(edited, tea)).toMatchObject({
      awaited: true,
      warehouseId: second,
      expectedOn: soon,
    });
    // A line added while everything is awaited is awaited too.
    expect(lineOf(edited, salt)).toMatchObject({
      awaited: true,
      expectedOn: soon,
      enteredQty: '2',
    });
    expect(await owed(receipt.id)).toBe('10400.00');
    expect(await stock(transit, tea)).toEqual({ onHand: 9, avg: 1000 });
    expect((await stock(first, tea)).onHand).toBe(had);
    await http()
      .post(`/api/v1/receipts/${receipt.id}/delete`)
      .set(bearer(admin))
      .send({ reason: 'Цуцлав' })
      .expect(200);
    expect((await stock(transit, tea)).onHand).toBe(0);
    expect((await stock(transit, salt)).onHand).toBe(0);
  });

  it('edits and deletes a receipt whose goods have arrived', async () => {
    const receipt = await awaiting('6', '6');
    const all = { lines: receipt.lines.map((line) => ({ lineId: line.id })) };
    const arrived = await act(receipt.id, 'arrive', all);
    const had = (await stock(first, tea)).onHand;
    const edited = await act(receipt.id, 'revise', {
      reason: 'Дутуу байсан',
      lines: arrived.lines.map((line) => ({
        lineId: line.id,
        productUnitId: line.productId === tea.id ? pcs(tea) : pcs(salt),
        enteredQty: line.productId === tea.id ? '5' : line.enteredQty,
      })),
    });
    expect(lineOf(edited, tea)).toMatchObject({ awaited: false, enteredQty: '5' });
    expect((await stock(first, tea)).onHand).toBe(had - 1);
    expect(await owed(receipt.id)).toBe('8000.00');
    await http()
      .post(`/api/v1/receipts/${receipt.id}/delete`)
      .set(bearer(admin))
      .send({ reason: 'Цуцлав' })
      .expect(200);
    expect((await stock(first, tea)).onHand).toBe(had - 6);
  });

  it('puts a typed sale price in force when the goods arrive', async () => {
    const priceOf = async () =>
      (
        await sql.query<{ price: string }>(
          `SELECT warehouse_price::text AS price FROM product_prices
            WHERE product_id = $1 AND valid_from <= $2 AND (valid_to IS NULL OR valid_to > $2)
            ORDER BY valid_from DESC, id DESC LIMIT 1`,
          [tea.id, today],
        )
      ).rows[0]?.price;
    const was = await priceOf();
    const { id } = await draft([
      { productUnitId: pcs(tea), enteredQty: '2', docUnitPrice: '1100', salePrice: '1777' },
    ]);
    await postReceipt(app, admin, id);
    await costReceiptAsTyped(app, admin, id);
    expect(await priceOf()).toBe(was);
    const receipt = await get(id);
    await act(id, 'arrive', { lines: [{ lineId: receipt.lines[0]?.id }] });
    expect(await priceOf()).toBe('1777.00');
  });

  it('prices the supplier’s goods when they arrive, each part once', async () => {
    const supplier = (await partnersApi(app, admin).supplier({ name: 'RAR үнэтэй' })).id;
    await http()
      .put(`/api/v1/pricing/supplier-rules/${supplier}`)
      .set(bearer(admin))
      .set(idempotency())
      .send({
        expectedVersion: 0,
        enabled: true,
        markupPct: '10',
        markupAmount: '0',
        rounding: 'WHOLE',
      })
      .expect(200);
    const events = async (id: number) =>
      (
        await sql.query<{ product_id: number }>(
          'SELECT product_id::int FROM base_price_events WHERE receipt_id = $1 ORDER BY id',
          [id],
        )
      ).rows.map((row) => row.product_id);
    const { id } = await draft(
      [
        { productUnitId: pcs(tea), enteredQty: '4', docUnitPrice: '2000' },
        { productUnitId: pcs(salt), enteredQty: '4', docUnitPrice: '900' },
      ],
      { supplierId: supplier },
    );
    await postReceipt(app, admin, id);
    await costReceiptAsTyped(app, admin, id);
    expect(await events(id)).toEqual([]);
    const receipt = await get(id);
    const part = await act(id, 'arrive', {
      lines: [{ lineId: lineOf(receipt, tea).id, enteredQty: '1' }],
    });
    expect(await events(id)).toEqual([tea.id]);
    await act(id, 'arrive', {
      lines: part.lines.filter((line) => line.awaited).map((line) => ({ lineId: line.id })),
    });
    expect(await events(id)).toEqual([tea.id, salt.id]);
  });

  it('counts the receipts due by today for the people who receive', async () => {
    const due = async () =>
      (
        (await http().get('/api/v1/inventory/attention').set(bearer(admin)).expect(200)).body as {
          receiptsToArrive: number;
        }
      ).receiptsToArrive;
    const before = await due();
    const { id } = await draft(
      [{ productUnitId: pcs(tea), enteredQty: '1', docUnitPrice: '1000' }],
      { expectedOn: today },
    );
    await postReceipt(app, admin, id);
    expect(await due()).toBe(before + 1);
    const receipt = await get(id);
    await act(id, 'postpone', { lineIds: [receipt.lines[0]?.id], expectedOn: soon });
    expect(await due()).toBe(before);
  });
});
