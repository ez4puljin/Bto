import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Decimal } from '@tugeel/shared/money';
import { addDays, businessDate } from '@tugeel/shared/time';
import type { Client } from 'pg';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { inTransaction } from '../../src/common/db/transaction';
import { FIN_DB, type FinDb, reconcileBooks } from '../../src/finance-core';
import { StockPostingService } from '../../src/modules/inventory/services/stock-posting.service';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { financeApi } from '../harness/finance';
import { bearer, login, seedUser } from '../harness/identity';
import {
  costReceiptAsTyped,
  expectReconciled,
  inventoryApi,
  postReceipt,
  type WarehouseJson,
} from '../harness/inventory';
import { partnersApi } from '../harness/partners';
import { pricingApi } from '../harness/pricing';

interface SettlementJson {
  accountCode: string | null;
  party: { kind: string; id: number | null; name: string } | null;
  charged: boolean;
}
interface SessionJson {
  id: number;
  userId: number;
  sentAt: string | null;
  sentByName: string | null;
  entries: number;
  products: number;
}
interface DetailJson {
  id: number;
  status: string;
  number: string | null;
  scopeMode: string;
  showStock: boolean;
  lines: number;
  counted: number;
  different: number;
  uncountedLines: number;
  uncounted: string | null;
  requireVideo: boolean;
  balanceDate: string | null;
  recountAt: string | null;
  recountLeft: number;
  sessions: SessionJson[];
  surplus: SettlementJson;
  shortage: SettlementJson;
}
interface LineJson {
  id: number;
  productId: number;
  listed: boolean;
  expectedQty: string | null;
  countedQty: string | null;
  pendingQty: string;
  differenceQty: string | null;
  counters: { userId: number; qty: string; pendingQty: string }[];
  movedDuring: string;
  movedAfter: string;
  settleOwn: boolean;
  settlement: SettlementJson;
  unitCost: string | null;
  chargeAmount: string | null;
}
interface InfoJson {
  productId: number;
  listed: boolean;
  myQty: string;
  expectedQty: string | null;
  countedQty: string | null;
  entryId: number | null;
  recount: boolean;
}
interface MineJson {
  status: string;
  recount: { productId: number; countedQty: string }[];
  session: { id: number } | null;
  entries: { id: number; enteredQty: string; qtyBase: string; voided: boolean; sent: boolean }[];
}

/**
 * Product counts (ADR-0176): counters add entries from their phones, a sent session lands in the
 * count window, and the approval posts counted less expected with each line's account and party.
 */
describe('stock counts', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let keeper: string;
  let accountant: string;
  let counter1: string;
  let counter2: string;
  let counter1Id: number;
  let staffId: number;
  let supplierId: number;
  let wh: WarehouseJson;
  let cola: ProductJson;
  let rice: ProductJson;
  let water: ProductJson;
  const http = () => request(app.getHttpServer());
  const base = '/api/v1/stock-counts';

  const onHand = async (productId: number) =>
    (
      await sql.query<{ qty: string }>(
        `SELECT coalesce(sum(qty_base), 0)::text AS qty FROM stock_ledger
          WHERE warehouse_id = $1 AND product_id = $2`,
        [wh.id, productId],
      )
    ).rows[0]?.qty;
  /** The journal lines of Bto documents, account → Dr − Cr, by source type and id pattern. */
  const finLines = async (docType: string, docIdLike: string) =>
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
          [docType, docIdLike],
        )
      ).rows.map((row) => [row.code, row.amount]),
    );
  const receive = async (
    product: ProductJson,
    qty: string,
    amount: string,
    supplierDocDate?: string,
  ) => {
    const receipt = await http()
      .post('/api/v1/receipts')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        supplierId,
        ...(supplierDocDate ? { supplierDocDate } : {}),
        lines: [{ productUnitId: unitOf(product, 'PCS').id, enteredQty: qty, docAmount: amount }],
      })
      .expect(201);
    const id = (receipt.body as { id: number }).id;
    await postReceipt(app, admin, id);
    await costReceiptAsTyped(app, admin, id);
    return id;
  };
  const create = async (body: Record<string, unknown>) =>
    (
      await http()
        .post(base)
        .set(bearer(keeper))
        .set(idempotency())
        .send({ warehouseId: wh.id, ...body })
        .expect(201)
    ).body as DetailJson;
  const detail = async (id: number, token = keeper) =>
    (await http().get(`${base}/${id}`).set(bearer(token)).expect(200)).body as DetailJson;
  const lines = async (id: number, filter = 'ALL', token = keeper) =>
    (
      (await http().get(`${base}/${id}/lines`).query({ filter }).set(bearer(token)).expect(200))
        .body as { data: LineJson[] }
    ).data;
  const lineOf = async (id: number, product: ProductJson, token = keeper) => {
    const line = (await lines(id, 'ALL', token)).find((row) => row.productId === product.id);
    if (!line) throw new Error(`no line for ${product.sku}`);
    return line;
  };
  const start = (token: string, id: number) =>
    http().post(`${base}/${id}/session`).set(bearer(token));
  const count = (
    token: string,
    id: number,
    product: ProductJson,
    unit: string,
    qty: string,
    barcode?: string,
  ) =>
    http()
      .post(`${base}/${id}/session/entries`)
      .set(bearer(token))
      .set(idempotency())
      .send({
        productId: product.id,
        productUnitId: unitOf(product, unit).id,
        qty,
        ...(barcode ? { barcode } : {}),
      });
  const send = (token: string, id: number) =>
    http().post(`${base}/${id}/session/send`).set(bearer(token));
  const act = (token: string, id: number, action: string, body: Record<string, unknown> = {}) =>
    http().post(`${base}/${id}/${action}`).set(bearer(token)).send(body);

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    const token = async (role: string, warehouseIds?: number[]) =>
      (await login(app, await seedUser(app, { roles: [role], warehouseIds }))).accessToken;
    admin = await token('ADMIN');
    accountant = await token('ACCOUNTANT');
    const inventory = inventoryApi(app, admin);
    wh = await inventory.warehouse('SC1');
    keeper = await token('WAREHOUSE', [wh.id]);
    const first = await seedUser(app, { roles: ['OFFICE'] });
    counter1Id = first.id;
    counter1 = (await login(app, first)).accessToken;
    counter2 = await token('SALES_REP');
    staffId = (await seedUser(app, { roles: ['OFFICE'], username: 'ajiltan_sc' })).id;
    const shelfA = (await inventory.bin(wh.id, 'C-01-01')).id;
    const shelfB = (await inventory.bin(wh.id, 'C-01-02')).id;
    supplierId = (await partnersApi(app, admin).supplier({ name: 'Тооллого ХХК' })).id;
    const catalog = catalogApi(app, admin);
    const category = await catalog.category('Ундаа ТО');
    const pcs = await catalog.uomId('PCS');
    cola = await catalog.product({
      sku: '8901',
      name: 'Кола ТО',
      categoryId: category,
      baseUomId: pcs,
      units: [{ uomId: await catalog.uomId('BOX'), factorToBase: '24' }],
    });
    rice = await catalog.product({
      sku: '8902',
      name: 'Будаа ТО',
      categoryId: category,
      baseUomId: pcs,
      baseBarcodes: ['TO-RICE-8902'],
    });
    water = await catalog.product({
      sku: '8903',
      name: 'Ус ТО',
      categoryId: category,
      baseUomId: pcs,
    });
    await inventory.homeShelf(cola.id, wh.id, shelfA);
    await inventory.homeShelf(rice.id, wh.id, shelfB);
    await inventory.setHome(water.id, wh.id);
    // 48 colas at 1,000, 10 rice at 500, 5 waters at 200.
    await receive(cola, '48', '48000');
    await receive(rice, '10', '5000');
    await receive(water, '5', '1000');
  });
  afterAll(async () => {
    expect(
      (await reconcileBooks(app.get<FinDb>(FIN_DB), 'MANUAL')).every((run) => run.status === 'OK'),
    ).toBe(true);
    await expectReconciled(app);
    await sql.end();
    await app.close();
  });

  let first: DetailJson;

  it('opens a count of every product of the warehouse, straight into counting', async () => {
    await http()
      .post(base)
      .set(bearer(counter1))
      .set(idempotency())
      .send({ warehouseId: wh.id, scopeMode: 'ALL' })
      .expect(403);
    await http()
      .post(base)
      .set(bearer(keeper))
      .set(idempotency())
      .send({ warehouseId: wh.id, scopeMode: 'ALL', scopeIds: [1] })
      .expect(422);
    first = await create({ scopeMode: 'ALL', note: 'Сарын тооллого' });
    expect(first).toMatchObject({
      status: 'COUNTING',
      number: null,
      scopeMode: 'ALL',
      showStock: false,
      lines: 3,
      counted: 0,
      sessions: [],
    });
    const open = (await http().get(`${base}/open`).set(bearer(counter1)).expect(200)).body as {
      id: number;
      mine: string;
    }[];
    expect(open.find((row) => row.id === first.id)).toMatchObject({ mine: 'NONE' });
    // The old shelf counts do not list it or open it.
    const old = (await http().get('/api/v1/stocktakes').set(bearer(keeper)).expect(200)).body as {
      data: { id: number }[];
    };
    expect(old.data.some((row) => row.id === first.id)).toBe(false);
    await http().get(`/api/v1/stocktakes/${first.id}`).set(bearer(keeper)).expect(404);
  });

  it('keeps each entry apart, adds them up and shows them only once sent', async () => {
    const early = await count(counter1, first.id, cola, 'BOX', '1').expect(409);
    expect((early.body as { code: string }).code).toBe('COUNT_SESSION_REQUIRED');
    const mine = (await start(counter1, first.id).expect(200)).body as MineJson;
    expect(mine).toMatchObject({ status: 'COUNTING', entries: [] });
    expect(mine.session).not.toBeNull();
    const one = (await count(counter1, first.id, cola, 'BOX', '1').expect(201)).body as InfoJson;
    expect(one).toMatchObject({ listed: true, myQty: '24', expectedQty: null, countedQty: null });
    const two = (await count(counter1, first.id, cola, 'PCS', '20').expect(201)).body as InfoJson;
    expect(two).toMatchObject({ myQty: '44', expectedQty: null });
    // A mistyped entry is taken back by its counter.
    const wrong = (await count(counter1, first.id, cola, 'PCS', '7').expect(201)).body as InfoJson;
    expect(wrong.myQty).toBe('51');
    const back = (
      await http()
        .post(`${base}/${first.id}/session/entries/${wrong.entryId}/void`)
        .set(bearer(counter1))
        .expect(200)
    ).body as InfoJson;
    expect(back.myQty).toBe('44');

    // A counter has no way into the count window.
    await http().get(`${base}/${first.id}`).set(bearer(counter1)).expect(403);
    await http().get(`${base}/${first.id}/lines`).set(bearer(counter1)).expect(403);

    const pending = await lineOf(first.id, cola);
    expect(pending).toMatchObject({ countedQty: null, pendingQty: '44', differenceQty: null });
    const waiting = await act(keeper, first.id, 'close').expect(409);
    expect((waiting.body as { code: string }).code).toBe('COUNT_SESSIONS_OPEN');
    expect((await detail(first.id)).sessions).toMatchObject([
      { userId: counter1Id, sentAt: null, entries: 2, products: 1 },
    ]);

    const sent = (await send(counter1, first.id).expect(200)).body as MineJson;
    expect(sent.session).toBeNull();
    expect(await lineOf(first.id, cola)).toMatchObject({
      expectedQty: '48',
      countedQty: '44',
      pendingQty: '0',
      differenceQty: '-4',
    });

    // Everyone has sent: the rice and the water, which nobody counted, go to every counter, and
    // from now on they are counted only by their scanned barcode (ADR-0281).
    const recounting = await detail(first.id);
    expect(recounting.recountAt).not.toBeNull();
    expect(recounting.recountLeft).toBe(2);

    // A second counter's 2 land on top of the 44; the rice is counted as it stands.
    await start(counter2, first.id).expect(200);
    await count(counter2, first.id, cola, 'PCS', '2').expect(201);
    const typed = await count(counter2, first.id, rice, 'PCS', '10').expect(409);
    expect((typed.body as { code: string }).code).toBe('COUNT_BARCODE_REQUIRED');
    const wrongCode = await count(counter2, first.id, rice, 'PCS', '10', 'NO-SUCH-CODE').expect(
      409,
    );
    expect((wrongCode.body as { code: string }).code).toBe('COUNT_BARCODE_MISMATCH');
    const scanned = (await count(counter2, first.id, rice, 'PCS', '6', 'TO-RICE-8902').expect(201))
      .body as InfoJson;
    expect(scanned).toMatchObject({ recount: true, myQty: '6', countedQty: '6' });
    // A third counter's number on the same product adds up, before either is sent.
    await start(counter1, first.id).expect(200);
    const together = (await count(counter1, first.id, rice, 'PCS', '4', 'TO-RICE-8902').expect(201))
      .body as InfoJson;
    expect(together).toMatchObject({ recount: true, myQty: '4', countedQty: '10' });
    const list = (await http().get(`${base}/${first.id}/session`).set(bearer(counter1)).expect(200))
      .body as MineJson;
    expect(list.recount.map((row) => [row.productId, row.countedQty])).toEqual([
      [water.id, '0'],
      [rice.id, '10'],
    ]);
    await send(counter1, first.id).expect(200);
    await send(counter2, first.id).expect(200);
    expect((await detail(first.id)).recountLeft).toBe(1);
    const colaLine = await lineOf(first.id, cola);
    expect(colaLine).toMatchObject({ countedQty: '46', differenceQty: '-2' });
    expect(colaLine.counters.map((counter) => counter.qty).sort()).toEqual(['2', '44']);
    const entries = (
      await http()
        .get(`${base}/${first.id}/lines/${colaLine.id}/entries`)
        .set(bearer(keeper))
        .expect(200)
    ).body as { enteredQty: string; qtyBase: string; voided: boolean }[];
    expect(
      entries
        .filter((entry) => !entry.voided)
        .map((entry) => entry.qtyBase)
        .sort(),
    ).toEqual(['2', '20', '24']);
    expect(entries.filter((entry) => entry.voided).map((entry) => entry.qtyBase)).toEqual(['7']);
    expect(await detail(first.id)).toMatchObject({ counted: 2, different: 1, uncountedLines: 1 });
  });

  it('names what moved a product after it was counted', async () => {
    const receiptId = await receive(rice, '5', '2500');
    const riceLine = await lineOf(first.id, rice);
    expect(riceLine).toMatchObject({
      expectedQty: '10',
      countedQty: '10',
      differenceQty: '0',
      movedDuring: '5',
      movedAfter: '0',
    });
    expect((await lines(first.id, 'MOVED')).map((line) => line.productId)).toEqual([rice.id]);
    const moved = (
      await http()
        .get(`${base}/${first.id}/lines/${riceLine.id}/moved`)
        .set(bearer(keeper))
        .expect(200)
    ).body as { docType: string; docId: number; qty: string; afterApproval: boolean }[];
    expect(moved).toMatchObject([
      { docType: 'GR', docId: receiptId, qty: '5', afterApproval: false },
    ]);
  });

  it('posts counted less expected and leaves the uncounted products', async () => {
    await act(keeper, first.id, 'approve', { uncounted: 'LEAVE' }).expect(403);
    await act(admin, first.id, 'approve', { uncounted: 'LEAVE' }).expect(409);
    expect((await act(keeper, first.id, 'close').expect(200)).body).toMatchObject({
      status: 'REVIEW',
    });
    // A count in review takes no entries.
    await start(counter1, first.id).expect(409);
    const approved = (await act(admin, first.id, 'approve', { uncounted: 'LEAVE' }).expect(200))
      .body as DetailJson;
    expect(approved).toMatchObject({ status: 'APPROVED', uncounted: 'LEAVE' });
    expect(approved.number).not.toBeNull();
    // The cola is what was counted; the rice keeps what arrived during the count; the water is left.
    expect(await onHand(cola.id)).toBe('46.000');
    expect(await onHand(rice.id)).toBe('15.000');
    expect(await onHand(water.id)).toBe('5.000');
    const books = await finLines('STOCK', `ST:${first.id}:%`);
    expect(books['140101']).toBe('-2000.00');
    expect(Object.keys(books)).toHaveLength(2);
    // The unit cost is the accountant's to see.
    expect((await lineOf(first.id, cola, admin)).unitCost).toBe('1000');
    expect((await lineOf(first.id, cola)).unitCost).toBeNull();
    await act(admin, first.id, 'approve', { uncounted: 'LEAVE' }).expect(409);
  });

  it('tells a later movement from one during the count', async () => {
    await receive(cola, '24', '24000');
    expect(await lineOf(first.id, cola)).toMatchObject({ movedDuring: '0', movedAfter: '24' });
    expect(await onHand(cola.id)).toBe('70.000');
  });

  let second: DetailJson;

  it('counts only what is scanned and shows the stock when the count says so', async () => {
    second = await create({ scopeMode: 'SCANNED', showStock: true });
    expect(second).toMatchObject({ lines: 0, showStock: true });
    await start(counter1, second.id).expect(200);
    const info = (await count(counter1, second.id, rice, 'PCS', '12').expect(201)).body as InfoJson;
    expect(info).toMatchObject({ listed: false, myQty: '12', expectedQty: '15' });
    await count(counter1, second.id, water, 'PCS', '7').expect(201);
    await send(counter1, second.id).expect(200);
    expect(await lineOf(second.id, rice)).toMatchObject({ listed: false, differenceQty: '-3' });
    expect(await lineOf(second.id, water)).toMatchObject({ differenceQty: '2' });
    await act(keeper, second.id, 'close').expect(200);
  });

  it('sends each difference to its account and party, a charged shortage at the selling price', async () => {
    const finance = financeApi(app, admin);
    const made = await finance.createAccount({ code: '719901', name: 'Тооллогын зөрүү ТО' });
    expect(made.status).toBe(201);
    const account = made.body as { id: number; code: string };
    // A money account takes no count difference.
    await http()
      .put(`/api/v1/finance/stock-count-accounts/${(await finance.account('100101')).id}`)
      .set(bearer(admin))
      .expect(422);
    // The account is refused until finance lists it for counts.
    const body = { surplus: { accountCode: account.code } };
    await http().put(`${base}/${second.id}/defaults`).set(bearer(admin)).send(body).expect(422);
    await http()
      .put(`/api/v1/finance/stock-count-accounts/${account.id}`)
      .set(bearer(admin))
      .expect(200);
    const choices = (await http().get(`${base}/accounts`).set(bearer(admin)).expect(200)).body as {
      code: string;
    }[];
    expect(choices.map((choice) => choice.code)).toContain(account.code);
    await http().put(`${base}/${second.id}/defaults`).set(bearer(keeper)).send(body).expect(403);
    const withDefault = (
      await http().put(`${base}/${second.id}/defaults`).set(bearer(admin)).send(body).expect(200)
    ).body as DetailJson;
    expect(withDefault.surplus).toMatchObject({ accountCode: account.code, charged: false });

    const riceLine = await lineOf(second.id, rice);
    const settle = (settlement: Record<string, unknown> | null) =>
      http()
        .put(`${base}/${second.id}/lines/${riceLine.id}/settlement`)
        .set(bearer(admin))
        .send({ settlement });
    // A charge names who pays.
    await settle({ charged: true }).expect(422);
    await settle({ charged: true, party: { kind: 'USER', id: staffId } }).expect(200);
    expect(await lineOf(second.id, rice)).toMatchObject({
      settleOwn: true,
      settlement: { charged: true, party: { kind: 'USER', id: staffId } },
    });
    // The rice has no selling price yet: nothing is posted.
    const unpriced = await act(admin, second.id, 'approve', { uncounted: 'LEAVE' }).expect(422);
    expect((unpriced.body as { code: string }).code).toBe('PRICE_MISSING');
    expect((await detail(second.id)).status).toBe('REVIEW');
    const pricing = pricingApi(app, admin);
    await pricing.terms(rice.id, '800', await pricing.profile('Тооллого ТО'), null);

    // The sheet (ADR-0177): each difference at the selling price, the reason on its line.
    const reason = (body: Record<string, unknown>, who = admin) =>
      http().put(`${base}/${second.id}/lines/${riceLine.id}/reason`).set(bearer(who)).send(body);
    await reason({ reason: 'Хагарсан' }, keeper).expect(403);
    await reason({ reason: '  Хагарсан  ' }).expect(204);
    const sheetOf = async (query: Record<string, string>) =>
      (await http().get(`${base}/${second.id}/sheet`).query(query).set(bearer(admin)).expect(200))
        .body as {
        totals: Record<string, unknown>;
        rows: { productId: number; listed: boolean; [key: string]: unknown }[];
      };
    const sheet = await sheetOf({ filter: 'DIFFERENT' });
    expect(sheet.rows.find((row) => row.productId === rice.id)).toMatchObject({
      differenceQty: '-3',
      salePrice: '800.00',
      differenceAmount: '-2400.00',
      reason: 'Хагарсан',
    });
    expect(sheet.totals).toMatchObject({
      different: 2,
      shortageLines: 1,
      shortageQty: '-3',
      surplusLines: 1,
      surplusQty: '2',
      netQty: '-1',
    });
    const searched = await sheetOf({ q: rice.sku });
    expect(searched.rows.map((row) => row.productId)).toEqual([rice.id]);
    // A scanned count lists nothing beforehand: every product of it was added by a scan.
    expect((await sheetOf({ filter: 'UNLISTED' })).rows).toHaveLength(2);
    await http().get(`${base}/${second.id}/sheet`).set(bearer(counter1)).expect(403);

    const approved = (await act(admin, second.id, 'approve', { uncounted: 'ZERO' }).expect(200))
      .body as DetailJson;
    expect(approved.status).toBe('APPROVED');
    expect(await onHand(rice.id)).toBe('12.000');
    expect(await onHand(water.id)).toBe('7.000');
    // A scanned count lists nothing else, so nothing was zeroed.
    expect(await onHand(cola.id)).toBe('70.000');
    expect(await lineOf(second.id, rice)).toMatchObject({
      chargeAmount: '2400.00',
      reason: 'Хагарсан',
    });
    // An approved count's reasons stay as they were.
    await reason({ reason: 'Өөр' }).expect(409);
    // 3 rice left at 500 as a cost of sale; 2 waters came in at 200 against the chosen account.
    expect(await finLines('STOCK', `ST:${second.id}:%`)).toEqual({
      '140101': '-1100.00',
      '610101': '1500.00',
      [account.code]: '-400.00',
    });
    const charge = await finLines('DAMAGE_CHARGE', `count:${second.id}:%`);
    expect(charge['120101']).toBe('2400.00');
    const items = await sql.query<{ open_amount: string; side: string }>(
      `SELECT i.open_amount::text, i.side FROM fin.open_items i
         JOIN fin.documents d ON d.company_id = i.company_id AND d.id = i.document_id
        WHERE d.source_doc_type = 'DAMAGE_CHARGE' AND d.source_doc_id LIKE $1`,
      [`count:${second.id}:%`],
    );
    expect(items.rows).toEqual([{ open_amount: '2400.00', side: 'DEBIT' }]);

    const today = businessDate();
    const report = (
      await http()
        .get(`${base}/variance`)
        .query({ from: today, to: today, warehouseId: wh.id })
        .set(bearer(admin))
        .expect(200)
    ).body as {
      data: {
        stocktakeId: number;
        productId: number;
        differenceQty: string;
        chargeAmount: string | null;
        settlement: SettlementJson;
      }[];
    };
    expect(report.data.map((row) => [row.stocktakeId, row.productId, row.differenceQty])).toEqual([
      [second.id, water.id, '2'],
      [second.id, rice.id, '-3'],
      [first.id, cola.id, '-2'],
    ]);
    expect(report.data[0]?.settlement.accountCode).toBe(account.code);
    expect(report.data[1]).toMatchObject({ chargeAmount: '2400.00' });
    await http()
      .get(`${base}/variance`)
      .query({ from: today, to: today })
      .set(bearer(counter1))
      .expect(403);
  });

  it('makes a starter send, and zeroes the uncounted products when the approver says so', async () => {
    const third = await create({ scopeMode: 'ALL' });
    await start(counter1, third.id).expect(200);
    await count(counter1, third.id, cola, 'PCS', '70').expect(201);
    await send(counter1, third.id).expect(200);
    // The second counter starts and walks away without scanning anything.
    await start(counter2, third.id).expect(200);
    await act(keeper, third.id, 'close').expect(409);
    const idle = (await detail(third.id)).sessions.find((session) => session.sentAt === null);
    if (!idle) throw new Error('no open session');
    await http()
      .post(`${base}/${third.id}/sessions/${idle.id}/send`)
      .set(bearer(counter1))
      .expect(403);
    const forced = (
      await http()
        .post(`${base}/${third.id}/sessions/${idle.id}/send`)
        .set(bearer(keeper))
        .expect(200)
    ).body as DetailJson;
    expect(forced.sessions.every((session) => session.sentAt !== null)).toBe(true);
    await act(keeper, third.id, 'close').expect(200);
    // Back to counting and into review again.
    await act(keeper, third.id, 'reopen').expect(200);
    await act(keeper, third.id, 'close').expect(200);
    expect(await detail(third.id)).toMatchObject({ counted: 1, different: 0, uncountedLines: 2 });
    await act(admin, third.id, 'approve', { uncounted: 'ZERO' }).expect(200);
    expect(await onHand(cola.id)).toBe('70.000');
    expect(await onHand(rice.id)).toBe('0.000');
    expect(await onHand(water.id)).toBe('0.000');
  });

  it('cancels a count without touching the stock', async () => {
    const fourth = await create({ scopeMode: 'SCANNED' });
    await start(counter1, fourth.id).expect(200);
    await count(counter1, fourth.id, cola, 'PCS', '1').expect(201);
    await act(counter1, fourth.id, 'cancel').expect(403);
    expect((await act(keeper, fourth.id, 'cancel').expect(200)).body).toMatchObject({
      status: 'CANCELLED',
    });
    expect(await onHand(cola.id)).toBe('70.000');
    await send(counter1, fourth.id).expect(409);
    void accountant;
  });

  it('takes a counted quantity typed in the window in place of the entries (ADR-0181)', async () => {
    const fifth = await create({ scopeMode: 'SCANNED' });
    await start(counter1, fifth.id).expect(200);
    await count(counter1, fifth.id, cola, 'PCS', '5').expect(201);
    await send(counter1, fifth.id).expect(200);
    const rowOf = async () => {
      const sheet = (await http().get(`${base}/${fifth.id}/sheet`).set(bearer(admin)).expect(200))
        .body as { rows: { lineId: number; productId: number; [key: string]: unknown }[] };
      const row = sheet.rows.find((line) => line.productId === cola.id);
      if (!row) throw new Error('no cola row');
      return row;
    };
    const line = await rowOf();
    expect(line).toMatchObject({ countedQty: '5', corrected: false, differenceQty: '-65' });
    const correct = (who: string, qty: string) =>
      http().put(`${base}/${fifth.id}/lines/${line.lineId}/counted`).set(bearer(who)).send({ qty });
    await correct(keeper, '68').expect(403);
    await correct(admin, '-1').expect(422);
    await correct(admin, '0').expect(204);
    expect(await rowOf()).toMatchObject({ countedQty: '0', corrected: true, differenceQty: '-70' });
    await correct(admin, '68').expect(204);
    expect(await rowOf()).toMatchObject({ countedQty: '68', corrected: true, differenceQty: '-2' });
    // The counter's entry stays, struck out; the correction is an entry of its own.
    const entries = (
      await http()
        .get(`${base}/${fifth.id}/lines/${line.lineId}/entries`)
        .set(bearer(admin))
        .expect(200)
    ).body as { qtyBase: string; voided: boolean; correction: boolean }[];
    expect(entries.map((entry) => [entry.qtyBase, entry.voided, entry.correction])).toEqual([
      ['68', false, true],
      ['0', true, true],
      ['5', true, false],
    ]);
    // What a counter sends afterwards is added to the corrected quantity.
    await start(counter2, fifth.id).expect(200);
    await count(counter2, fifth.id, cola, 'PCS', '1').expect(201);
    await send(counter2, fifth.id).expect(200);
    expect(await rowOf()).toMatchObject({ countedQty: '69', corrected: true });
    await act(keeper, fifth.id, 'close').expect(200);
    await correct(admin, '67').expect(204);
    await act(admin, fifth.id, 'approve', { uncounted: 'LEAVE' }).expect(200);
    expect(await onHand(cola.id)).toBe('67.000');
    await correct(admin, '66').expect(409);
  });

  it('takes a clip of each product when the count asks for videos (ADR-0282)', async () => {
    const filmed = await create({ scopeMode: 'SCANNED', requireVideo: true });
    expect(filmed).toMatchObject({ requireVideo: true });
    await start(counter1, filmed.id).expect(200);
    const bare = await count(counter1, filmed.id, cola, 'PCS', '3').expect(409);
    expect((bare.body as { code: string }).code).toBe('COUNT_VIDEO_REQUIRED');

    // An MP4 starts with its «ftyp» box; anything else is refused as not a video.
    const clip = Buffer.concat([
      Buffer.from([0, 0, 0, 24]),
      Buffer.from('ftypmp42', 'latin1'),
      Buffer.alloc(52, 1),
    ]);
    const upload = async (token: string, bytes: Buffer, status = 204) => {
      const issued = (
        await http()
          .post('/api/v1/files/presign')
          .set(bearer(token))
          .send({
            kind: 'inventory.count_video',
            contentType: 'video/mp4',
            sizeBytes: bytes.length,
          })
          .expect(201)
      ).body as { fileId: number; uploadUrl: string };
      await http()
        .put(issued.uploadUrl)
        .set('Content-Type', 'video/mp4')
        .send(bytes)
        .expect(status);
      return issued.fileId;
    };
    await upload(counter1, Buffer.alloc(64, 7), 415);
    const videoFileId = await upload(counter1, clip);
    const withVideo = (token: string, fileId: number) =>
      http()
        .post(`${base}/${filmed.id}/session/entries`)
        .set(bearer(token))
        .set(idempotency())
        .send({
          productId: cola.id,
          productUnitId: unitOf(cola, 'PCS').id,
          qty: '3',
          videoFileId: fileId,
        });
    // Somebody else's clip does not count.
    await start(counter2, filmed.id).expect(200);
    await withVideo(counter2, videoFileId).expect(403);
    await withVideo(counter1, videoFileId).expect(201);
    // A clip is attached once.
    await withVideo(counter1, videoFileId).expect(409);

    const [line] = await lines(filmed.id);
    if (!line) throw new Error('no line');
    const entries = (
      await http()
        .get(`${base}/${filmed.id}/lines/${line.id}/entries`)
        .set(bearer(keeper))
        .expect(200)
    ).body as { videoUrl: string | null }[];
    expect(entries).toHaveLength(1);
    const url = entries[0]?.videoUrl;
    if (!url) throw new Error('no video url');
    const played = await http().get(url).expect(200);
    expect(played.headers['content-type']).toBe('video/mp4');
    await act(keeper, filmed.id, 'cancel').expect(200);
  });

  it("takes an employee's charged shortage from pay when the approver says so (ADR-0359 #7)", async () => {
    await receive(rice, '5', '2500');
    const counted = await create({ scopeMode: 'SCANNED' });
    await start(counter1, counted.id).expect(200);
    await count(counter1, counted.id, rice, 'PCS', '4').expect(201);
    await send(counter1, counted.id).expect(200);
    await act(keeper, counted.id, 'close').expect(200);
    const riceLine = await lineOf(counted.id, rice);
    await http()
      .put(`${base}/${counted.id}/lines/${riceLine.id}/settlement`)
      .set(bearer(admin))
      .send({ settlement: { charged: true, party: { kind: 'USER', id: staffId } } })
      .expect(200);
    await act(admin, counted.id, 'approve', { uncounted: 'LEAVE', payrollMonth: '2025-7' }).expect(
      422,
    );
    const approved = (
      await act(admin, counted.id, 'approve', {
        uncounted: 'LEAVE',
        payrollMonth: '2025-07',
      }).expect(200)
    ).body as DetailJson;
    expect(approved.status).toBe('APPROVED');
    expect(await onHand(rice.id)).toBe('4.000');
    expect(await lineOf(counted.id, rice)).toMatchObject({ chargeAmount: '800.00' });
    // The shortage is the employee's payroll deduction of that month, never also a receivable.
    const rows = await sql.query<{
      source_kind: string;
      user_id: string;
      amount: string;
      requested_month: string;
      source_reference: string;
    }>(
      `SELECT source_kind, user_id, amount::text, requested_month, source_reference
         FROM payroll_source_deductions WHERE source_key LIKE $1`,
      [`count:${counted.id}:%`],
    );
    expect(rows.rows).toEqual([
      {
        source_kind: 'STOCK_COUNT',
        user_id: String(staffId),
        amount: '800.00',
        requested_month: '2025-07',
        source_reference: approved.number,
      },
    ]);
    expect(await finLines('DAMAGE_CHARGE', `count:${counted.id}:%`)).toEqual({});
    // The rice still leaves the stock as a cost of sale.
    expect(await finLines('STOCK', `ST:${counted.id}:%`)).toMatchObject({
      '140101': '-500.00',
      '610101': '500.00',
    });
  });

  it('splits the shortage less the surplus among employees by percent, from pay (ADR-0369)', async () => {
    const pricing = pricingApi(app, admin);
    await pricing.terms(water.id, '300', await pricing.profile('Тооллого ТО2'), null);
    await receive(rice, '5', '2500');
    const riceNow = new Decimal((await onHand(rice.id)) ?? 0);
    const waterNow = new Decimal((await onHand(water.id)) ?? 0);
    const counted = await create({ scopeMode: 'SCANNED' });
    await start(counter1, counted.id).expect(200);
    // Four rice short (4 × 800) and one water over (300): the employees bear 2,900.
    await count(counter1, counted.id, rice, 'PCS', riceNow.minus(4).toFixed()).expect(201);
    await count(counter1, counted.id, water, 'PCS', waterNow.plus(1).toFixed()).expect(201);
    await send(counter1, counted.id).expect(200);
    await act(keeper, counted.id, 'close').expect(200);

    const preview = await http()
      .get(`${base}/${counted.id}/share-preview`)
      .query({ uncounted: 'LEAVE' })
      .set(bearer(admin))
      .expect(200);
    expect(preview.body).toEqual({
      shortage: '3200.00',
      surplus: '300.00',
      net: '2900.00',
      unpriced: [],
    });

    const shares = [
      { userId: staffId, percent: '33.33' },
      { userId: counter1Id, percent: '66.67' },
    ];
    // The percents make exactly 100, each employee once, and a month is named.
    await act(admin, counted.id, 'approve', {
      uncounted: 'LEAVE',
      payrollMonth: '2025-08',
      shares: [
        { userId: staffId, percent: '60' },
        { userId: counter1Id, percent: '30' },
      ],
    }).expect(422);
    await act(admin, counted.id, 'approve', {
      uncounted: 'LEAVE',
      payrollMonth: '2025-08',
      shares: [
        { userId: staffId, percent: '50' },
        { userId: staffId, percent: '50' },
      ],
    }).expect(422);
    await act(admin, counted.id, 'approve', { uncounted: 'LEAVE', shares }).expect(422);
    expect((await detail(counted.id)).status).toBe('REVIEW');

    const approved = (
      await act(admin, counted.id, 'approve', {
        uncounted: 'LEAVE',
        payrollMonth: '2025-08',
        shares,
      }).expect(200)
    ).body as DetailJson & { shares: unknown };
    expect(approved.status).toBe('APPROVED');
    expect(await onHand(rice.id)).toBe(riceNow.minus(4).toFixed(3));
    // 966.57 and 1,933.43: the tögrög left goes to the larger remainder.
    expect(approved.shares).toEqual({
      month: '2025-08',
      shortage: '3200.00',
      surplus: '300.00',
      net: '2900.00',
      people: [
        {
          userId: staffId,
          name: expect.any(String),
          percent: '33.33',
          amount: '967.00',
          deducted: null,
        },
        {
          userId: counter1Id,
          name: expect.any(String),
          percent: '66.67',
          amount: '1933.00',
          deducted: null,
        },
      ],
    });
    const rows = await sql.query<{ user_id: string; amount: string; requested_month: string }>(
      `SELECT user_id, amount::text, requested_month FROM payroll_source_deductions
        WHERE source_kind = 'STOCK_COUNT' AND source_key = $1 ORDER BY user_id`,
      [`count:${counted.id}:shares`],
    );
    expect(rows.rows).toEqual(
      [
        { user_id: String(staffId), amount: '967.00', requested_month: '2025-08' },
        { user_id: String(counter1Id), amount: '1933.00', requested_month: '2025-08' },
      ].sort((a, b) => Number(a.user_id) - Number(b.user_id)),
    );
    // No party and no receivable: the difference books to the default loss and gain accounts.
    expect(await finLines('DAMAGE_CHARGE', `count:${counted.id}:%`)).toEqual({});
    expect(await lineOf(counted.id, rice)).toMatchObject({
      settleOwn: false,
      settlement: { accountCode: null, party: null, charged: false },
    });
  });

  it('posts in full what sold below zero after it was counted (ADR-0341)', async () => {
    const counted = await create({ scopeMode: 'ALL' });
    const riceNow = new Decimal((await onHand(rice.id)) ?? 0);
    const waterNow = new Decimal((await onHand(water.id)) ?? 0);
    const colaNow = new Decimal((await onHand(cola.id)) ?? 0);
    await start(counter1, counted.id).expect(200);
    // Two rice short, one water over; the cola nobody counts.
    await count(counter1, counted.id, rice, 'PCS', riceNow.minus(2).toFixed()).expect(201);
    await count(counter1, counted.id, water, 'PCS', waterNow.plus(1).toFixed()).expect(201);
    await send(counter1, counted.id).expect(200);
    // The products go on selling: each ends three below zero before the approval.
    const posting = app.get(StockPostingService);
    const bins = await sql.query<{ product_id: string; bin_id: string }>(
      `SELECT DISTINCT ON (product_id) product_id, bin_id FROM bin_stock
        WHERE warehouse_id = $1 AND product_id = ANY($2) ORDER BY product_id, on_hand DESC`,
      [wh.id, [rice.id, water.id, cola.id]],
    );
    const db = app.get<Db>(DB);
    const actor = { kind: 'SYSTEM', label: 'stock-counts.int-spec' } as const;
    const sold = [
      { product: rice, now: riceNow },
      { product: water, now: waterNow },
      { product: cola, now: colaNow },
    ];
    await inTransaction(db, (tx) =>
      posting.post(tx, actor, {
        docs: [{ docType: 'POS', docId: 990_001, external: true }],
        movements: sold.map(({ product, now }, index) => ({
          docType: 'POS',
          docId: 990_001,
          docLineId: 990_001 + index,
          movementType: 'POS_SALE',
          leg: 1,
          warehouseId: wh.id,
          binId: Number(bins.rows.find((row) => Number(row.product_id) === product.id)?.bin_id),
          productId: product.id,
          lotId: null,
          qtyBase: now.plus(3).negated(),
          enteredQty: now.plus(3),
          productUnitId: unitOf(product, 'PCS').id,
          factorSnapshot: new Decimal(1),
        })),
      }),
    );
    expect(await onHand(rice.id)).toBe('-3.000');
    if ((await detail(counted.id)).status === 'COUNTING') {
      await act(keeper, counted.id, 'close').expect(200);
    }

    // The rice stays a shortage of two (2 × 800), it does not turn into a surplus.
    const share = await http()
      .get(`${base}/${counted.id}/share-preview`)
      .query({ uncounted: 'LEAVE' })
      .set(bearer(admin))
      .expect(200);
    expect(share.body).toMatchObject({ shortage: '1600.00', surplus: '300.00', net: '1300.00' });

    await act(admin, counted.id, 'approve', {
      uncounted: 'ZERO',
      payrollMonth: null,
      shares: null,
    }).expect(200);
    expect(await onHand(rice.id)).toBe('-5.000');
    expect(await onHand(water.id)).toBe('-2.000');
    expect(await onHand(cola.id)).toBe('0.000');
    expect(await lineOf(counted.id, rice)).toMatchObject({ differenceQty: '-2' });
    // Stock again for the tests that follow.
    await receive(rice, '20', '10000');
    await receive(water, '20', '4000');
    await receive(cola, '48', '48000');
  });

  interface RefreshDocJson {
    docType: string;
    docId: number;
    throughLedgerId: number;
    qty: string;
    day: string;
    takenByDefault: boolean;
    products: { productId: number; qty: string }[];
  }
  const preview = async (id: number) =>
    (await http().get(`${base}/${id}/refresh`).set(bearer(admin)).expect(200)).body as {
      approved: boolean;
      docs: RefreshDocJson[];
      products: { productId: number; expectedQty: string; differenceQty: string | null }[];
    };
  const refresh = (id: number, docs: RefreshDocJson[]) =>
    http()
      .post(`${base}/${id}/refresh`)
      .set(bearer(admin))
      .set(idempotency())
      .send({
        docs: docs.map((doc) => ({
          docType: doc.docType,
          docId: doc.docId,
          throughLedgerId: doc.throughLedgerId,
        })),
      });
  const corrections = async (id: number, productId: number) =>
    (
      await sql.query<{ n: string; qty: string }>(
        `SELECT count(*)::text AS n, coalesce(sum(qty_base), 0)::text AS qty FROM stock_ledger
          WHERE doc_type = 'ST' AND doc_id = $1 AND product_id = $2`,
        [id, productId],
      )
    ).rows[0];

  it('takes a late receipt into the expected quantity before approval (ADR-0372)', async () => {
    const colaNow = new Decimal((await onHand(cola.id)) ?? 0);
    const counted = await create({ scopeMode: 'SCANNED' });
    await start(counter1, counted.id).expect(200);
    await count(counter1, counted.id, cola, 'PCS', colaNow.minus(4).toFixed()).expect(201);
    await send(counter1, counted.id).expect(200);
    expect(await lineOf(counted.id, cola)).toMatchObject({ differenceQty: '-4' });

    // Three colas that were on the shelf all along, entered after the count with an earlier note.
    const late = await receive(cola, '3', '3000', businessDate());
    // A delivery dated after the count's day is offered but not taken by default.
    const view = await preview(counted.id);
    expect(view.approved).toBe(false);
    expect(view.docs).toMatchObject([
      { docType: 'GR', docId: late, qty: '3', takenByDefault: true },
    ]);
    await act(keeper, counted.id, 'refresh').expect(403);
    expect((await refresh(counted.id, view.docs).expect(200)).body).toMatchObject({
      products: 1,
      posted: 0,
    });
    // The system now held 3 more when counted: the shortage is 7, and nothing was posted.
    expect(await lineOf(counted.id, cola)).toMatchObject({
      expectedQty: colaNow.plus(3).toFixed(),
      differenceQty: '-7',
      movedDuring: '0',
    });
    expect((await corrections(counted.id, cola.id))?.n).toBe('0');
    // Taken once: the same receipt is never offered again.
    expect((await preview(counted.id)).docs).toEqual([]);
    expect((await refresh(counted.id, view.docs).expect(200)).body).toMatchObject({
      refreshId: null,
    });

    await act(keeper, counted.id, 'close').expect(200);
    await act(admin, counted.id, 'approve', { uncounted: 'LEAVE' }).expect(200);
    expect(await onHand(cola.id)).toBe(colaNow.minus(4).toFixed(3));

    const history = (
      await http().get(`${base}/${counted.id}/history`).set(bearer(keeper)).expect(200)
    ).body as {
      events: { kind: string; ref: string | null }[];
      refreshes: {
        afterApproval: boolean;
        lines: { productId: number; expectedBefore: string; expectedAfter: string }[];
        docs: { docType: string; docId: number }[];
      }[];
    };
    expect(history.events.map((event) => event.kind)).toEqual(
      expect.arrayContaining(['CREATED', 'REFRESHED', 'STATUS', 'APPROVED']),
    );
    expect(history.refreshes).toMatchObject([
      {
        afterApproval: false,
        lines: [
          {
            productId: cola.id,
            expectedBefore: colaNow.toFixed(),
            expectedAfter: colaNow.plus(3).toFixed(),
          },
        ],
        docs: [{ docType: 'GR', docId: late }],
      },
    ]);
  });

  it('corrects only the changed product of an approved count, and its shares (ADR-0372)', async () => {
    // Enough on hand that five short is still a count of zero or more.
    await receive(rice, '10', '5000');
    await receive(water, '5', '1000');
    const riceNow = new Decimal((await onHand(rice.id)) ?? 0);
    const waterNow = new Decimal((await onHand(water.id)) ?? 0);
    const counted = await create({ scopeMode: 'SCANNED' });
    await start(counter1, counted.id).expect(200);
    // Five rice short and one water short.
    await count(counter1, counted.id, rice, 'PCS', riceNow.minus(5).toFixed()).expect(201);
    await count(counter1, counted.id, water, 'PCS', waterNow.minus(1).toFixed()).expect(201);
    await send(counter1, counted.id).expect(200);
    await act(keeper, counted.id, 'close').expect(200);
    await act(admin, counted.id, 'approve', {
      uncounted: 'LEAVE',
      payrollMonth: '2025-09',
      shares: [{ userId: staffId, percent: '100' }],
    }).expect(200);
    expect(await onHand(rice.id)).toBe(riceNow.minus(5).toFixed(3));
    const waterBefore = await corrections(counted.id, water.id);
    const before = (await detail(counted.id, admin)) as DetailJson & {
      shares: { net: string; people: { amount: string }[] };
    };

    // Two rice that were counted were never received: the receipt comes now, with an old note.
    const late = await receive(rice, '2', '1000', businessDate());
    expect(await onHand(rice.id)).toBe(riceNow.minus(3).toFixed(3));
    const view = await preview(counted.id);
    expect(view.approved).toBe(true);
    expect(view.docs).toMatchObject([{ docType: 'GR', docId: late, takenByDefault: true }]);
    expect((await refresh(counted.id, view.docs).expect(200)).body).toMatchObject({
      products: 1,
      posted: 1,
    });
    // The rice is back to what was counted; its difference is now seven, posted as one more row.
    expect(await onHand(rice.id)).toBe(riceNow.minus(5).toFixed(3));
    expect(await lineOf(counted.id, rice, admin)).toMatchObject({
      expectedQty: riceNow.plus(2).toFixed(),
      differenceQty: '-7',
    });
    expect((await corrections(counted.id, rice.id))?.qty).toBe('-7.000');
    // The water did not change: its correction is the approval's own, untouched.
    expect(await corrections(counted.id, water.id)).toEqual(waterBefore);
    const after = (await detail(counted.id, admin)) as DetailJson & {
      number: string | null;
      shares: { net: string; people: { amount: string; deducted: string | null }[] };
    };
    expect(after.number).toBe(before.number);
    expect(after.status).toBe('APPROVED');
    // The share grew by two rice at the selling price, deducted from the same month.
    expect(new Decimal(after.shares.net).gt(before.shares.net)).toBe(true);
    expect(after.shares.people[0]).toMatchObject({ amount: after.shares.net, deducted: null });
    const rise = await sql.query<{ amount: string; requested_month: string }>(
      `SELECT amount::text, requested_month FROM payroll_source_deductions
        WHERE source_kind = 'STOCK_COUNT' AND source_key LIKE $1`,
      [`count:${counted.id}:shares:refresh:%`],
    );
    expect(rise.rows).toEqual([
      {
        amount: new Decimal(after.shares.net).minus(before.shares.net).toFixed(2),
        requested_month: '2025-09',
      },
    ]);
  });

  describe("against a day's closing balance (ADR-0405)", () => {
    const yesterday = addDays(businessDate(), -1);
    let beer: ProductJson;
    let tea: ProductJson;
    let salt: ProductJson;
    let juice: ProductJson;
    let datedCategory: number;
    let sale = 991_000;

    const sell = async (product: ProductJson, qty: string) => {
      const docId = (sale += 1);
      const bin = await sql.query<{ bin_id: string }>(
        `SELECT bin_id FROM bin_stock WHERE warehouse_id = $1 AND product_id = $2
          ORDER BY on_hand DESC LIMIT 1`,
        [wh.id, product.id],
      );
      await inTransaction(app.get<Db>(DB), (tx) =>
        app
          .get(StockPostingService)
          .post(tx, { kind: 'SYSTEM', label: 'stock-counts.int-spec' } as const, {
            docs: [{ docType: 'POS', docId, external: true }],
            movements: [
              {
                docType: 'POS',
                docId,
                docLineId: docId,
                movementType: 'POS_SALE',
                leg: 1,
                warehouseId: wh.id,
                binId: Number(bin.rows[0]?.bin_id),
                productId: product.id,
                lotId: null,
                qtyBase: new Decimal(qty).negated(),
                enteredQty: new Decimal(qty),
                productUnitId: unitOf(product, 'PCS').id,
                factorSnapshot: new Decimal(1),
              },
            ],
          }),
      );
    };
    const setDate = (id: number, balanceDate: string, token = admin) =>
      http().put(`${base}/${id}/balance-date`).set(bearer(token)).send({ balanceDate });

    const makeProduct = async (sku: string, name: string) => {
      const catalog = catalogApi(app, admin);
      const product = await catalog.product({
        sku,
        name,
        categoryId: datedCategory,
        baseUomId: await catalog.uomId('PCS'),
      });
      await inventoryApi(app, admin).setHome(product.id, wh.id);
      return product;
    };
    /** Runs as the tables' owner, with the ledger's guard and the foreign keys off. */
    const asOwner = async (work: (owner: Client) => Promise<unknown>) => {
      const owner = await connectAs('admin');
      try {
        await owner.query(`SET session_replication_role = replica`);
        await work(owner);
      } finally {
        await owner.end();
      }
    };
    /** The posting dates a row by its own day; only the table's owner can move it back. */
    const backdate = (productIds: number[]) =>
      asOwner(async (owner) => {
        await owner.query(
          `UPDATE goods_receipts SET effective_date = $1 WHERE id IN (
             SELECT doc_id FROM stock_ledger WHERE doc_type = 'GR' AND product_id = ANY($2))`,
          [yesterday, productIds],
        );
        await owner.query(
          'UPDATE stock_ledger SET effective_date = $1 WHERE product_id = ANY($2)',
          [yesterday, productIds],
        );
      });

    beforeAll(async () => {
      datedCategory = await catalogApi(app, admin).category('Огноотой ТО');
      beer = await makeProduct('8911', 'Пиво ТО');
      tea = await makeProduct('8912', 'Цай ТО');
      salt = await makeProduct('8913', 'Давс ТО');
      juice = await makeProduct('8914', 'Жүүс ТО');
      // Yesterday closes with 10 beers, 6 teas, 4 salts and 3 juices short.
      await receive(beer, '10', '10000');
      await receive(tea, '6', '6000');
      await receive(salt, '4', '4000');
      await receive(juice, '2', '2000');
      await sell(juice, '5');
      await backdate([beer.id, tea.id, salt.id, juice.id]);
      // Today brings 7 beers, 5 teas and 5 salts, and sells 2 beers.
      await receive(beer, '7', '7000');
      await receive(tea, '5', '5000');
      await receive(salt, '5', '5000');
      await sell(beer, '2');
    });

    it('moves an open count to the day, and a refresh takes nothing after it unasked', async () => {
      const counted = await create({ scopeMode: 'SCANNED' });
      expect(counted.balanceDate).toBeNull();
      await start(counter1, counted.id).expect(200);
      await count(counter1, counted.id, beer, 'PCS', '9').expect(201);
      await count(counter1, counted.id, juice, 'PCS', '1').expect(201);
      expect(await lineOf(counted.id, beer)).toMatchObject({ expectedQty: '15' });
      // Below zero as the stock is, not taken for an empty shelf.
      expect(await lineOf(counted.id, juice)).toMatchObject({ expectedQty: '-3' });
      const late = await receive(beer, '3', '3000', yesterday);
      expect(
        (await refresh(counted.id, (await preview(counted.id)).docs).expect(200)).body,
      ).toEqual(expect.objectContaining({ products: 1 }));
      expect(await lineOf(counted.id, beer)).toMatchObject({ expectedQty: '18' });

      await setDate(counted.id, yesterday, keeper).expect(403);
      await setDate(counted.id, businessDate()).expect(422);
      const dated = (await setDate(counted.id, yesterday).expect(200)).body as DetailJson;
      expect(dated.balanceDate).toBe(yesterday);
      // Only yesterday's rows: neither today's nor what the refresh had taken.
      await count(counter1, counted.id, tea, 'PCS', '6').expect(201);
      await send(counter1, counted.id).expect(200);
      expect(await lineOf(counted.id, beer)).toMatchObject({
        expectedQty: '10',
        countedQty: '9',
        differenceQty: '-1',
        movedDuring: '8',
      });
      expect(await lineOf(counted.id, tea)).toMatchObject({ expectedQty: '6', differenceQty: '0' });
      expect(await lineOf(counted.id, juice)).toMatchObject({ differenceQty: '4' });

      const view = await preview(counted.id);
      // Of what was posted since, only the receipt whose own day is yesterday (ADR-0426): neither
      // today's receipts nor today's sale. It is ticked by hand, and can be taken again after the
      // day was set.
      expect(view.docs).toMatchObject([
        { docType: 'GR', docId: late, day: yesterday, takenByDefault: false },
      ]);
      const ticked = view.docs;
      await refresh(counted.id, ticked).expect(200);
      expect(await lineOf(counted.id, beer)).toMatchObject({
        expectedQty: '13',
        differenceQty: '-4',
        movedDuring: '5',
      });
      await setDate(counted.id, yesterday).expect(200);
      expect(await lineOf(counted.id, beer)).toMatchObject({ expectedQty: '10' });

      const history = (
        await http().get(`${base}/${counted.id}/history`).set(bearer(keeper)).expect(200)
      ).body as { events: { kind: string; to: string | null }[] };
      expect(history.events).toEqual(
        expect.arrayContaining([expect.objectContaining({ kind: 'BALANCE_DATE', to: yesterday })]),
      );

      await act(keeper, counted.id, 'close').expect(200);
      await act(admin, counted.id, 'approve', { uncounted: 'LEAVE' }).expect(200);
      // Today's movements stay: 18 held less the one missing yesterday.
      expect(await onHand(beer.id)).toBe('17.000');
      expect(await onHand(tea.id)).toBe('11.000');
      expect(await onHand(juice.id)).toBe('1.000');
      await setDate(counted.id, addDays(yesterday, -1)).expect(409);
    });

    it("offers the day's own documents entered or corrected later, no later day's (ADR-0426)", async () => {
      const milk = await makeProduct('8915', 'Сүү ТО');
      // Posted yesterday, with no day written on its note.
      const known = await receive(milk, '10', '10000');
      await backdate([milk.id]);
      const counted = await create({ scopeMode: 'SCANNED', balanceDate: yesterday });
      await start(counter1, counted.id).expect(200);
      await count(counter1, counted.id, milk, 'PCS', '10').expect(201);
      expect((await preview(counted.id)).docs).toEqual([]);

      const undated = await receive(milk, '4', '4000');
      const dated = await receive(milk, '2', '2000', businessDate());
      await sell(milk, '1');
      expect((await preview(counted.id)).docs).toEqual([]);
      const old = await receive(milk, '3', '3000', addDays(yesterday, -5));
      const offered = (await preview(counted.id)).docs;
      expect(offered).toMatchObject([
        { docType: 'GR', docId: old, qty: '3', day: addDays(yesterday, -5) },
      ]);
      // The server refuses a later day's document too, whatever an old window sends.
      const later = [undated, dated].map((docId) => ({
        ...(offered[0] as RefreshDocJson),
        docId,
        throughLedgerId: Number.MAX_SAFE_INTEGER,
      }));
      expect((await refresh(counted.id, later).expect(200)).body).toMatchObject({
        refreshId: null,
      });

      // Yesterday's receipt corrected today, ten to eight: what changed belongs to yesterday.
      const receipt = (await http().get(`/api/v1/receipts/${known}`).set(bearer(admin)).expect(200))
        .body as { lines: { id: number }[] };
      await http()
        .post(`/api/v1/receipts/${known}/revise`)
        .set(bearer(admin))
        .set(idempotency())
        .send({
          reason: 'Засвар',
          lines: [
            {
              lineId: receipt.lines[0]?.id,
              productUnitId: unitOf(milk, 'PCS').id,
              enteredQty: '8',
            },
          ],
        })
        .expect(200);
      expect((await preview(counted.id)).docs).toMatchObject([
        { docType: 'GR', docId: old, qty: '3' },
        { docType: 'GR', docId: known, qty: '-2', day: yesterday },
      ]);
    });

    it("dates a corrected movement by the one it corrects, a sale by the till's day (ADR-0426)", async () => {
      let expected: Record<string, unknown>[] = [];
      const rusk = await makeProduct('8916', 'Боов ТО');
      await receive(rusk, '10', '10000');
      await backdate([rusk.id]);
      const counted = await create({ scopeMode: 'SCANNED', balanceDate: yesterday });
      await start(counter1, counted.id).expect(200);
      await count(counter1, counted.id, rusk, 'PCS', '10').expect(201);

      // The documents themselves are written by hand: only what they say of their day matters here.
      const today = businessDate();
      await asOwner(async (owner) => {
        const move = async (docType: string, docId: number, qty: number, day: string) => {
          const [type, leg] =
            docType === 'POS'
              ? ['POS_SALE', 1]
              : docType === 'ADJ'
                ? ['ADJUSTMENT', 1]
                : qty > 0
                  ? ['TRANSFER_IN', 2]
                  : ['TRANSFER_OUT', 1];
          await owner.query(
            `INSERT INTO stock_ledger (posted_at, effective_date, warehouse_id, bin_id, product_id,
               qty_base, unit_cost, movement_type, doc_type, doc_id, doc_line_id, leg, entered_qty,
               product_unit_id, factor_snapshot)
             SELECT now(), $1, warehouse_id, bin_id, product_id, $2, unit_cost, $3, $4, $5, $5, $7,
               abs($2::numeric), product_unit_id, factor_snapshot
               FROM stock_ledger WHERE product_id = $6 AND doc_type = 'GR' LIMIT 1`,
            [day, qty, type, docType, docId, rusk.id, leg],
          );
        };
        const transfer = async (from: number, to: number, note: string | null = null) => {
          const made = await owner.query<{ id: string }>(
            `INSERT INTO transfers (origin, source_warehouse_id, dest_warehouse_id, note)
             VALUES ('PUSH', $1, $2, $3) RETURNING id`,
            [from, to, note],
          );
          return Number(made.rows[0]?.id);
        };
        const other = 999_999;
        const correct = (id: number, back: number) =>
          owner.query(
            `INSERT INTO sales_transfer_corrections
               (order_id, transfer_id, return_transfer_id, note, created_by)
             VALUES (1, $1, $2, 'Засвар', 1)`,
            [id, back],
          );
        // Moved out yesterday and corrected today; moved out today and corrected today.
        const first = await transfer(wh.id, other);
        await move('TR', first, -4, yesterday);
        const firstBack = await transfer(other, wh.id);
        await move('TR', firstBack, 1, today);
        await correct(first, firstBack);
        const second = await transfer(wh.id, other);
        await move('TR', second, -5, today);
        const secondBack = await transfer(other, wh.id);
        await move('TR', secondBack, 2, today);
        await correct(second, secondBack);
        // A «Хөдөлгөөн» of yesterday cancelled today sends its goods back (ADR-0425).
        const pushed = await transfer(wh.id, other, 'MV-TEST-1');
        await move('TR', pushed, -3, yesterday);
        const pushedBack = await transfer(other, wh.id, 'MV-TEST-1 · буруу');
        await move('TR', pushedBack, 3, today);
        const cancelled = await owner.query<{ id: string }>(
          `INSERT INTO location_moves (number, status, cancelled_at)
           VALUES ('MV-TEST-1', 'CANCELLED', now()) RETURNING id`,
        );
        await owner.query(
          `INSERT INTO location_move_lines
             (move_id, product_id, source_warehouse_id, dest_warehouse_id, qty_base, transfer_id)
           VALUES ($1, $2, $3, $4, 3, $5)`,
          [cancelled.rows[0]?.id, rusk.id, wh.id, other, pushed],
        );
        // A sale of yesterday evening the till handed on today.
        const sold = await owner.query<{ id: string }>(
          `INSERT INTO pos_sales (client_id, edge_node_id, till_id, shift_id, cashier_user_id,
             number, kind, sold_at, sold_day, subtotal, discount_total, total, vat_total)
           VALUES (gen_random_uuid(), 1, 1, 1, 1, 'ТО-1', 'SALE', now(), $1, 0, 0, 0, 0)
           RETURNING id`,
          [yesterday],
        );
        await move('POS', Number(sold.rows[0]?.id), -1, today);
        // Opening stock put right today is what the warehouse held from its first day on.
        const adjust = async (reason: string) => {
          const made = await owner.query<{ id: string }>(
            'INSERT INTO adjustments (warehouse_id, reason) VALUES ($1, $2) RETURNING id',
            [wh.id, reason],
          );
          const docId = Number(made.rows[0]?.id);
          await move('ADJ', docId, 2, today);
          return docId;
        };
        const opening = await adjust('OPENING');
        await adjust('SURPLUS');
        await owner.query(
          `UPDATE stock_ledger SET effective_date = $1
            WHERE id = (SELECT min(id) FROM stock_ledger WHERE warehouse_id = $2)`,
          [yesterday, wh.id],
        );
        expected = [
          { docType: 'TR', docId: firstBack, qty: '1', day: yesterday },
          { docType: 'TR', docId: pushedBack, qty: '3', day: yesterday },
          { docType: 'POS', docId: Number(sold.rows[0]?.id), qty: '-1', day: yesterday },
          { docType: 'ADJ', docId: opening, qty: '2', day: yesterday },
        ];
      });
      const { docs } = await preview(counted.id);
      // What was written by hand goes again: the balances never held it.
      await asOwner(async (owner) => {
        await owner.query(`DELETE FROM stock_ledger WHERE product_id = $1 AND doc_type <> 'GR'`, [
          rusk.id,
        ]);
        await owner.query(
          `UPDATE stock_ledger SET effective_date = $1
            WHERE id = (SELECT min(id) FROM stock_ledger WHERE warehouse_id = $2)`,
          [today, wh.id],
        );
      });
      expect(docs).toMatchObject(expected);
    });

    it('shows what an uncounted product held that day, and counts ticked ones as none', async () => {
      const counted = await create({ scopeMode: 'ALL', balanceDate: yesterday });
      await start(counter1, counted.id).expect(200);
      await count(counter1, counted.id, beer, 'PCS', '10').expect(201);
      const rowOf = async (product: ProductJson) => {
        const sheet = (
          await http().get(`${base}/${counted.id}/sheet`).set(bearer(admin)).expect(200)
        ).body as { rows: { lineId: number; productId: number; [key: string]: unknown }[] };
        const row = sheet.rows.find((line) => line.productId === product.id);
        if (!row) throw new Error(`no row for ${product.sku}`);
        return row;
      };
      // Yesterday's balance, not today's; no difference until it is counted.
      const saltLine = await rowOf(salt);
      expect(saltLine).toMatchObject({ expectedQty: '4', countedQty: null, differenceQty: null });
      const juiceLine = await rowOf(juice);
      expect(juiceLine).toMatchObject({ expectedQty: '1', countedQty: null });
      const teaLine = await rowOf(tea);
      const beerLine = await rowOf(beer);
      const zero = (lineIds: number[], token = admin) =>
        http().put(`${base}/${counted.id}/zero-uncounted`).set(bearer(token)).send({ lineIds });
      const ids = [saltLine, juiceLine, beerLine].map((line) => line.lineId);
      await zero(ids, keeper).expect(403);
      await zero([]).expect(422);
      // The beer waits on a counter's phone: it keeps its count.
      expect((await zero(ids).expect(200)).body).toEqual({ changed: 2 });
      expect(await rowOf(salt)).toMatchObject({
        expectedQty: '4',
        countedQty: '0',
        differenceQty: '-4',
        corrected: true,
      });
      expect(await rowOf(juice)).toMatchObject({
        countedQty: '0',
        differenceQty: '-1',
      });
      expect(await rowOf(tea)).toMatchObject({ countedQty: null });
      await send(counter1, counted.id).expect(200);
      expect(await rowOf(beer)).toMatchObject({ countedQty: '10' });
      expect((await zero([teaLine.lineId, saltLine.lineId]).expect(200)).body).toEqual({
        changed: 1,
      });
      await act(keeper, counted.id, 'cancel').expect(200);
      await zero([teaLine.lineId]).expect(409);
    });

    it('takes an uncounted product down by what it held that day', async () => {
      const colaNow = await onHand(cola.id);
      await http()
        .post(base)
        .set(bearer(keeper))
        .set(idempotency())
        .send({ warehouseId: wh.id, scopeMode: 'ALL', balanceDate: businessDate() })
        .expect(422);
      const counted = await create({ scopeMode: 'ALL', balanceDate: yesterday, showStock: true });
      expect(counted.balanceDate).toBe(yesterday);
      await start(counter1, counted.id).expect(200);
      expect(
        (
          await http()
            .get(`${base}/${counted.id}/products/${salt.id}`)
            .set(bearer(counter1))
            .expect(200)
        ).body,
      ).toMatchObject({ expectedQty: '4' });
      await count(counter1, counted.id, beer, 'PCS', '10').expect(201);
      await send(counter1, counted.id).expect(200);
      await act(keeper, counted.id, 'close').expect(200);
      await act(admin, counted.id, 'approve', { uncounted: 'ZERO' }).expect(200);
      // Four of the nine salts were there yesterday; today's five stay. The colas came today only.
      expect(await onHand(salt.id)).toBe('5.000');
      // The count before it left yesterday's balance at 9: ten beers are one more.
      expect(await onHand(beer.id)).toBe('18.000');
      expect(await onHand(cola.id)).toBe(colaNow);
    });

    describe('posts on its own day (ADR-0407)', () => {
      const days = async (id: number) =>
        (
          await sql.query<{ source: string; day: string }>(
            `SELECT 'ledger' AS source, effective_date::text AS day FROM stock_ledger
              WHERE doc_type = 'ST' AND doc_id = $1
             UNION SELECT 'count', effective_date::text FROM stocktakes WHERE id = $1
             UNION SELECT 'document', d.accounting_date::text FROM fin.documents d
              WHERE d.source_doc_type = 'STOCK' AND d.source_doc_id LIKE 'ST:' || $1 || ':%'
             UNION SELECT 'entry', e.entry_date::text FROM fin.documents d
              JOIN fin.journal_entries e ON e.company_id = d.company_id AND e.document_id = d.id
              WHERE d.source_doc_type = 'STOCK' AND d.source_doc_id LIKE 'ST:' || $1 || ':%'
             ORDER BY 1, 2`,
            [id],
          )
        ).rows.map((row) => `${row.source} ${row.day}`);
      const onDay = (day: string) =>
        ['count', 'document', 'entry', 'ledger'].map((source) => `${source} ${day}`);
      const counted = async (product: ProductJson, qty: string, balanceDate: string) => {
        const made = await create({ scopeMode: 'SCANNED', balanceDate });
        await start(counter1, made.id).expect(200);
        await count(counter1, made.id, product, 'PCS', qty).expect(201);
        await send(counter1, made.id).expect(200);
        await act(keeper, made.id, 'close').expect(200);
        return made.id;
      };
      const approve = (id: number) => act(admin, id, 'approve', { uncounted: 'LEAVE' });
      const dayBefore = addDays(yesterday, -1);
      let mint: ProductJson;
      let soap: ProductJson;

      beforeAll(async () => {
        const catalog = catalogApi(app, admin);
        const categoryId = await catalog.category('Өдрийн ТО');
        const baseUomId = await catalog.uomId('PCS');
        mint = await catalog.product({ sku: '8921', name: 'Гаа ТО', categoryId, baseUomId });
        soap = await catalog.product({ sku: '8922', name: 'Саван ТО', categoryId, baseUomId });
        for (const product of [mint, soap]) {
          await inventoryApi(app, admin).setHome(product.id, wh.id);
          await receive(product, '10', '10000');
        }
      });

      it('carries its difference into a later open count, not into its difference twice', async () => {
        const later = await counted(mint, '9', yesterday);
        const before = await lineOf(later, mint);
        const earlier = await counted(mint, '2', dayBefore);
        expect(await lineOf(earlier, mint)).toMatchObject({ expectedQty: '0' });
        const held = Number(await onHand(mint.id));
        await approve(earlier).expect(200);
        expect(await days(earlier)).toEqual(onDay(dayBefore));
        const after = await lineOf(later, mint);
        expect(Number(after.expectedQty) - Number(before.expectedQty)).toBe(2);
        // What its day's balance is now, worked out anew, says the same.
        await setDate(later, yesterday).expect(200);
        expect(await lineOf(later, mint)).toMatchObject({ expectedQty: after.expectedQty });
        await approve(later).expect(200);
        expect(await days(later)).toEqual(onDay(yesterday));
        // The later count is the last word on yesterday: today's movements stay on top of its 9.
        expect(Number(await onHand(mint.id)) - held).toBe(9 - Number(before.expectedQty));

        // An earlier day's count of the same product may not correct the stock again.
        const late = await counted(mint, '1', dayBefore);
        expect((await approve(late).expect(409)).body).toMatchObject({
          code: 'COUNT_LATER_POSTED',
        });
        await act(admin, late, 'cancel').expect(200);
      });

      it('counts products a posted count left out as none, and posts them on its day', async () => {
        const catalog = catalogApi(app, admin);
        const categoryId = await catalog.category('Орхисон ТО');
        const baseUomId = await catalog.uomId('PCS');
        const pricing = pricingApi(app, admin);
        const profile = await pricing.profile('Тооллого ТО3');
        const made: ProductJson[] = [];
        for (const [sku, name] of [
          ['8931', 'Алим ТО'],
          ['8932', 'Чавга ТО'],
          ['8933', 'Лийр ТО'],
        ] as const) {
          const product = await catalog.product({ sku, name, categoryId, baseUomId });
          await inventoryApi(app, admin).setHome(product.id, wh.id);
          await pricing.terms(product.id, '300', profile, null);
          await receive(product, '10', '1000');
          made.push(product);
        }
        const [apple, plum, pear] = made as [ProductJson, ProductJson, ProductJson];
        await sell(pear, '12');
        const owner = await connectAs('admin');
        try {
          await owner.query(
            'ALTER TABLE stock_ledger DISABLE TRIGGER stock_ledger_no_update_delete',
          );
          await owner.query(
            'UPDATE stock_ledger SET effective_date = $1 WHERE product_id = ANY($2)',
            [dayBefore, made.map((product) => product.id)],
          );
          await owner.query(
            'ALTER TABLE stock_ledger ENABLE TRIGGER stock_ledger_no_update_delete',
          );
        } finally {
          await owner.end();
        }
        await receive(apple, '5', '500');
        const later = await counted(apple, '1', yesterday);
        expect(await lineOf(later, apple)).toMatchObject({ expectedQty: '10' });

        const posted = await create({ scopeMode: 'ALL', balanceDate: dayBefore });
        await start(counter1, posted.id).expect(200);
        await count(counter1, posted.id, plum, 'PCS', '9').expect(201);
        await send(counter1, posted.id).expect(200);
        await act(keeper, posted.id, 'close').expect(200);
        await act(admin, posted.id, 'approve', {
          uncounted: 'LEAVE',
          payrollMonth: '2025-10',
          shares: [{ userId: staffId, percent: '100' }],
        }).expect(200);
        expect(await onHand(apple.id)).toBe('15.000');

        const lineIds = [
          (await lineOf(posted.id, apple, admin)).id,
          (await lineOf(posted.id, pear, admin)).id,
        ];
        const zero = (token = admin) =>
          http().put(`${base}/${posted.id}/zero-uncounted`).set(bearer(token)).send({ lineIds });
        await zero(keeper).expect(403);
        expect((await zero().expect(200)).body).toEqual({ changed: 2 });
        // The day's ten apples go, today's five stay; the pears were two below zero.
        expect(await onHand(apple.id)).toBe('5.000');
        expect(await onHand(pear.id)).toBe('0.000');
        expect(await days(posted.id)).toEqual(onDay(dayBefore));
        expect(await lineOf(posted.id, apple, admin)).toMatchObject({
          expectedQty: '10',
          countedQty: '0',
          differenceQty: '-10',
        });
        expect(await lineOf(posted.id, pear, admin)).toMatchObject({ differenceQty: '2' });
        // Eleven short less two over at 300: the employee's share follows from 300 to 2,700.
        const after = (await detail(posted.id, admin)) as DetailJson & {
          shares: { net: string; people: { amount: string }[] };
        };
        expect(after.shares).toMatchObject({ net: '2700.00', people: [{ amount: '2700.00' }] });
        // The later open count expects them no more.
        expect(await lineOf(later, apple)).toMatchObject({ expectedQty: '0', differenceQty: '1' });
        const history = (
          await http().get(`${base}/${posted.id}/history`).set(bearer(keeper)).expect(200)
        ).body as { events: { kind: string; to: string | null }[] };
        expect(history.events[0]).toMatchObject({ kind: 'ZEROED', to: '2' });
        // Pressed twice, nothing more is posted.
        expect((await zero().expect(200)).body).toEqual({ changed: 0 });
        expect(await onHand(apple.id)).toBe('5.000');
        await act(admin, later, 'cancel').expect(200);
      });

      it('moves a count posted before the decision to its day (migration 0254)', async () => {
        const id = await counted(soap, '3', dayBefore);
        const open = await counted(soap, '8', yesterday);
        const before = await lineOf(open, soap);
        await approve(id).expect(200);
        const settled = await lineOf(open, soap);
        const change = Number(settled.expectedQty) - Number(before.expectedQty);
        expect(change).not.toBe(0);
        const file = readFileSync(
          join(__dirname, '../../src/db/migrations/0254_count_posted_on_its_day.sql'),
          'utf8',
        );
        const sameMonth = dayBefore.slice(0, 7) === businessDate().slice(0, 7);
        const owner = await connectAs('admin');
        try {
          // As it stood before: dated today, the open count without the difference.
          for (const [table, trigger] of [
            ['stock_ledger', 'stock_ledger_no_update_delete'],
            ['fin.documents', 'documents_append_only'],
            ['fin.journal_entries', 'journal_entries_append_only'],
          ]) {
            await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
          }
          const today = businessDate();
          await owner.query(
            `UPDATE stock_ledger SET effective_date = $1 WHERE doc_type = 'ST' AND doc_id = $2`,
            [today, id],
          );
          await owner.query(
            `UPDATE fin.journal_entries e SET entry_date = $1 FROM fin.documents d
              WHERE e.company_id = d.company_id AND e.document_id = d.id
                AND d.source_doc_type = 'STOCK' AND d.source_doc_id LIKE 'ST:' || $2::text || ':%'`,
            [today, id],
          );
          await owner.query(
            `UPDATE fin.documents SET document_date = $1, accounting_date = $1
              WHERE source_doc_type = 'STOCK' AND source_doc_id LIKE 'ST:' || $2::text || ':%'`,
            [today, id],
          );
          await owner.query('UPDATE stocktakes SET effective_date = $1 WHERE id = $2', [today, id]);
          await owner.query(
            'UPDATE stock_count_lines SET expected_qty = expected_qty - $1 WHERE stocktake_id = $2',
            [change, open],
          );
          for (const [table, trigger] of [
            ['stock_ledger', 'stock_ledger_no_update_delete'],
            ['fin.documents', 'documents_append_only'],
            ['fin.journal_entries', 'journal_entries_append_only'],
          ]) {
            await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`);
          }
          const migrator = await connectAs('migrator');
          try {
            await migrator.query(file);
            // Run twice, it finds nothing left to move.
            await migrator.query(file);
          } finally {
            await migrator.end();
          }
          await expect(
            owner.query(
              `UPDATE stock_ledger SET effective_date = effective_date WHERE doc_id = $1`,
              [id],
            ),
          ).rejects.toThrow(/append-only|not allowed/);
        } finally {
          await owner.end();
        }
        if (!sameMonth) {
          expect(await days(id)).toEqual(onDay(businessDate()));
          return;
        }
        expect(await days(id)).toEqual(onDay(dayBefore));
        expect(await lineOf(open, soap)).toMatchObject({ expectedQty: settled.expectedQty });
        const history = (await http().get(`${base}/${id}/history`).set(bearer(keeper)).expect(200))
          .body as { events: { kind: string; from: string | null; to: string | null }[] };
        expect(history.events.filter((event) => event.kind === 'POSTED_DATE')).toEqual([
          expect.objectContaining({ from: businessDate(), to: dayBefore }),
        ]);
        await act(admin, open, 'cancel').expect(200);
      });
    });
  });
});
