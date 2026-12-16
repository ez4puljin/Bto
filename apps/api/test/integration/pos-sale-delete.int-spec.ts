import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import { connectAs, createHttpApp } from '../harness/apps';
import type { ProductJson } from '../harness/catalog';
import { financeApi } from '../harness/finance';
import { expectReconciled } from '../harness/inventory';
import { partnersApi } from '../harness/partners';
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
});
