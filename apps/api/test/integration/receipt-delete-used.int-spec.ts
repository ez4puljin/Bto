import type { NestExpressApplication } from '@nestjs/platform-express';
import { businessDate } from '@tugeel/shared/time';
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
  postIssue,
  postReceipt,
} from '../harness/inventory';
import { partnersApi } from '../harness/partners';

interface DeletionJson {
  goodsUsed: boolean;
  products: Record<string, unknown>[];
}

/**
 * ADR-0434 (owner 2026-12-31 «Нийлүүлэгч нэг орлого давхар авсан … мөн устгадаг болгомоор
 * байна»): a receipt entered twice is deleted though its goods were partly sold or moved on. The
 * stock may go below zero; the books' stock account, the payable and the ledger stay right.
 */
describe('a posted receipt is deleted after its goods were used', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let warehouse: { id: number };
  let categoryId: number;
  let pcs: number;
  let count = 0;
  const today = businessDate();
  const http = () => request(app.getHttpServer());

  const product = async (): Promise<ProductJson> => {
    count += 1;
    const item = await catalogApi(app, admin).product({
      sku: `99746${String(count).padStart(2, '0')}`,
      name: `RDU ундаа ${count}`,
      categoryId,
      baseUomId: pcs,
    });
    await inventoryApi(app, admin).setHome(item.id, warehouse.id);
    return item;
  };
  const supplier = async () => {
    count += 1;
    return (await partnersApi(app, admin).supplier({ name: `RDU нийлүүлэгч ${count}` })).id;
  };
  const receive = async (
    supplierId: number,
    lines: [ProductJson, string, string][],
    priced = true,
  ): Promise<number> => {
    const draft = (
      await http()
        .post('/api/v1/receipts')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          supplierId,
          supplierDocDate: today,
          lines: lines.map(([item, enteredQty, docUnitPrice]) => ({
            productUnitId: unitOf(item, 'PCS').id,
            enteredQty,
            docUnitPrice,
          })),
        })
        .expect(201)
    ).body as { id: number };
    await postReceipt(app, admin, draft.id);
    if (priced) await costReceiptAsTyped(app, admin, draft.id);
    return draft.id;
  };
  const issue = async (item: ProductJson, qty: string) => {
    const types = (await http().get('/api/v1/issues/expense-types').set(bearer(admin)).expect(200))
      .body as { id: number; code: string | null }[];
    const draft = (
      await http()
        .post('/api/v1/issues')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          warehouseId: warehouse.id,
          expenseTypeId: types.find((type) => type.code === 'INTERNAL_USE')?.id,
          recipient: { kind: 'OTHER', name: 'Оффис RDU' },
          lines: [{ productUnitId: unitOf(item, 'PCS').id, enteredQty: qty }],
        })
        .expect(201)
    ).body as { id: number };
    await postIssue(app, admin, draft.id);
  };
  const deletion = async (id: number) =>
    (await http().get(`/api/v1/receipts/${id}/deletion`).set(bearer(admin)).expect(200))
      .body as DeletionJson;
  const remove = async (id: number, body: Record<string, unknown> = {}, status = 200) =>
    (
      await http()
        .post(`/api/v1/receipts/${id}/delete`)
        .set(bearer(admin))
        .send({ reason: 'Давхар орсон', ...body })
        .expect(status)
    ).body as { code?: string; number: string; archiveId: number };
  const one = async (query: string, params: unknown[] = []) =>
    (await sql.query<{ v: string | null }>(query, params)).rows[0]?.v ?? null;
  const onHand = (item: ProductJson) =>
    one(`SELECT on_hand::text AS v FROM warehouse_stock WHERE product_id = $1`, [item.id]);
  /** What the supplier is owed: the open items of its party. */
  const owed = async (supplierId: number) =>
    (
      (await http().get(`/api/v1/supplier-balances/${supplierId}`).set(bearer(admin)).expect(200))
        .body as { balance: string }
    ).balance;
  /** The books' stock account less the stock's value: moves only while a receipt waits for prices. */
  const drift = async () =>
    Number.parseFloat(
      (await one(
        `SELECT ((SELECT coalesce(sum(l.debit) - sum(l.credit), 0) FROM fin.journal_lines l
                    JOIN fin.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
                   WHERE a.code = '140101')
                 - (SELECT coalesce(sum(round(on_hand * avg_cost, 2)), 0) FROM warehouse_stock))::text AS v`,
      )) ?? 'NaN',
    );
  /** The stock report's value of a product less its balance's. */
  const reportDrift = async (item: ProductJson) =>
    Number.parseFloat(
      (await one(
        `SELECT ((SELECT sum(qty_base * unit_cost) FROM stock_ledger WHERE product_id = $1)
                 + (SELECT coalesce(sum(value_delta), 0) FROM stock_valuation_adjustments WHERE product_id = $1)
                 - (SELECT sum(on_hand * avg_cost) FROM warehouse_stock WHERE product_id = $1))::text AS v`,
        [item.id],
      )) ?? 'NaN',
    );
  /** The entries that stay in the books for a deleted receipt: account → signed amount. */
  const left = async (id: number) =>
    Object.fromEntries(
      (
        await sql.query<{ code: string; amount: string }>(
          `SELECT a.code, (sum(l.debit) - sum(l.credit))::text AS amount
             FROM fin.documents d
             JOIN fin.journal_entries e ON e.company_id = d.company_id AND e.document_id = d.id
             JOIN fin.journal_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
             JOIN fin.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
            WHERE d.source_doc_id IN ($1::text, 'deleted:' || $1::text)
               OR d.source_doc_id LIKE $1::text || ':%' OR d.source_doc_id LIKE 'GR:' || $1::text || ':%'
            GROUP BY a.code ORDER BY a.code`,
          [id],
        )
      ).rows.map((row) => [row.code, row.amount]),
    );
  const rowsOf = (id: number) =>
    one(
      `SELECT (SELECT count(*) FROM stock_ledger WHERE doc_type = 'GR' AND doc_id = $1)
            + (SELECT count(*) FROM stock_cost_layers WHERE source_doc_type = 'GR' AND source_doc_id = $1)
            + (SELECT count(*) FROM goods_receipts WHERE id = $1) AS v`,
      [id],
    );
  const settled = async () => {
    await expectReconciled(app);
    const runs = await reconcileBooks(app.get<FinDb>(FIN_DB), 'MANUAL');
    expect(runs.every((run) => run.status === 'OK')).toBe(true);
  };

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    warehouse = await inventoryApi(app, admin).warehouse('RDU1');
    const catalog = catalogApi(app, admin);
    categoryId = await catalog.category('RDU ундаа');
    pcs = await catalog.uomId('PCS');
  });
  afterEach(settled);
  afterAll(async () => {
    await sql?.end();
    await app?.close();
  });

  it('takes the doubled goods and the doubled debt away, below zero when more was sold', async () => {
    const [item, other] = [await product(), await product()];
    const from = await supplier();
    const lines: [ProductJson, string, string][] = [
      [item, '24', '1100'],
      [other, '10', '500'],
    ];
    await receive(from, lines);
    const twice = await receive(from, lines);
    expect(await owed(from)).toBe('62800.00');
    await issue(item, '30');
    const before = await drift();

    expect(await deletion(twice)).toEqual({
      goodsUsed: true,
      products: [
        expect.objectContaining({
          productId: item.id,
          warehouseId: warehouse.id,
          unitName: expect.any(String),
          qty: '24',
          onHand: '18',
          onHandAfter: '-6',
          used: true,
          corrected: '0',
        }),
        expect.objectContaining({
          productId: other.id,
          qty: '10',
          onHand: '20',
          onHandAfter: '10',
          used: false,
        }),
      ],
    });
    // Not unasked: the person has to see what it does first.
    expect((await remove(twice, {}, 409)).code).toBe('RECEIPT_GOODS_USED');
    expect(await onHand(item)).toBe('18.000');

    const gone = await remove(twice, { goodsUsed: true });
    expect(await rowsOf(twice)).toBe('0');
    expect(await onHand(item)).toBe('-6.000');
    expect(await onHand(other)).toBe('10.000');
    expect(await owed(from)).toBe('31400.00');
    // The same goods at the same price: nothing stays in the books, no value-only row either.
    expect(await left(twice)).toEqual({});
    expect(
      await one(`SELECT count(*)::text AS v FROM stock_valuation_adjustments WHERE doc_id = $1`, [
        twice,
      ]),
    ).toBe('0');
    expect(await drift()).toBeCloseTo(before, 1);
    expect(
      await one(`SELECT amount::text AS v FROM archived_documents WHERE id = $1`, [gone.archiveId]),
    ).toBe('31400.00');
    await http().get(`/api/v1/receipts/${twice}/deletion`).set(bearer(admin)).expect(404);

    // The next delivery fills the hole.
    await receive(from, [[item, '10', '1100']]);
    expect(await onHand(item)).toBe('4.000');
    expect(await drift()).toBeCloseTo(before, 1);
  });

  it('leaves the cost difference with the cost of goods when they went at another price', async () => {
    const item = await product();
    const from = await supplier();
    await receive(from, [[item, '10', '1000']]);
    const twice = await receive(from, [[item, '10', '1200']]);
    // All of the first and 5 of the doubled receipt leave; then a dearer delivery comes.
    await issue(item, '15');
    await receive(from, [[item, '10', '1500']]);
    const before = await drift();
    await remove(twice, { goodsUsed: true });
    // 5 of its own at 1,200 and 5 of the next one at 1,500 went out: 1,500 more than it brought.
    expect(await onHand(item)).toBe('5.000');
    expect(
      await one(`SELECT avg_cost::text AS v FROM warehouse_stock WHERE product_id = $1`, [item.id]),
    ).toBe('1500.0000');
    expect(await owed(from)).toBe('25000.00');
    expect(await left(twice)).toEqual({ '140101': '-1500.00', '610101': '1500.00' });
    expect(await drift()).toBeCloseTo(before, 1);
    expect(await reportDrift(item)).toBeCloseTo(0, 1);
  });

  it('deletes one still waiting for its prices, and one edited before', async () => {
    const item = await product();
    const from = await supplier();
    await receive(from, [[item, '10', '1000']]);
    const before = await drift();
    const waiting = await receive(from, [[item, '10', '1000']], false);
    await issue(item, '12');
    await remove(waiting, { goodsUsed: true });
    expect(await onHand(item)).toBe('-2.000');
    expect(await owed(from)).toBe('10000.00');
    expect(await drift()).toBeCloseTo(before, 1);

    const edited = await receive(from, [[item, '20', '1000']]);
    const { lines } = (
      await http().get(`/api/v1/receipts/${edited}`).set(bearer(admin)).expect(200)
    ).body as { lines: { id: number; productUnitId: number }[] };
    await http()
      .post(`/api/v1/receipts/${edited}/revise`)
      .set(bearer(admin))
      .set(idempotency())
      .send({
        reason: 'Тоо буруу',
        lines: [{ lineId: lines[0]?.id, productUnitId: lines[0]?.productUnitId, enteredQty: '18' }],
      })
      .expect(200);
    await issue(item, '3');
    await remove(edited, { goodsUsed: true });
    expect(await onHand(item)).toBe('-5.000');
    expect(await owed(from)).toBe('10000.00');
    expect(await rowsOf(edited)).toBe('0');
    expect(await drift()).toBeCloseTo(before, 1);
  });

  it('says what was corrected there since the receipt', async () => {
    const item = await product();
    const from = await supplier();
    await receive(from, [[item, '10', '1000']]);
    const twice = await receive(from, [[item, '10', '1000']]);
    // A count already took the doubled goods out.
    const adjustment = (
      await http()
        .post('/api/v1/adjustments')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          warehouseId: warehouse.id,
          reason: 'SHORTAGE',
          lines: [
            {
              productUnitId: unitOf(item, 'PCS').id,
              enteredQty: '10',
              binId: Number.parseInt(
                (await one(
                  `SELECT bin_id::text AS v FROM bin_stock WHERE product_id = $1 AND on_hand > 0`,
                  [item.id],
                )) ?? '0',
                10,
              ),
            },
          ],
        })
        .expect(201)
    ).body as { id: number };
    await http().post(`/api/v1/adjustments/${adjustment.id}/submit`).set(bearer(admin)).expect(200);
    await http()
      .post(`/api/v1/adjustments/${adjustment.id}/post`)
      .set(bearer(admin))
      .set(idempotency())
      .send({})
      .expect(200);
    expect((await deletion(twice)).products).toEqual([
      expect.objectContaining({ qty: '10', onHand: '10', onHandAfter: '0', corrected: '-10' }),
    ]);
  });

  it('still refuses a settled one, whatever is allowed, and changes nothing', async () => {
    const item = await product();
    const from = await supplier();
    const id = await receive(from, [[item, '10', '1000']]);
    await issue(item, '4');
    const cashier = (await login(app, await seedUser(app, { roles: ['POS_CASHIER'] }))).accessToken;
    await http().get(`/api/v1/receipts/${id}/deletion`).set(bearer(cashier)).expect(403);
    const period = await one(
      `SELECT id::text AS v FROM fin.fiscal_periods WHERE $1::date BETWEEN starts_on AND ends_on LIMIT 1`,
      [today],
    );
    const owner = await connectAs('migrator');
    try {
      await owner.query(`UPDATE fin.fiscal_periods SET status = 'CLOSED' WHERE id = $1`, [period]);
      expect((await remove(id, { goodsUsed: true }, 409)).code).toBe('RECEIPT_PERIOD_CLOSED');
    } finally {
      await owner.query(`UPDATE fin.fiscal_periods SET status = 'OPEN' WHERE id = $1`, [period]);
      await owner.end();
    }
    expect(await onHand(item)).toBe('6.000');
    expect(await owed(from)).toBe('10000.00');
  });
});
