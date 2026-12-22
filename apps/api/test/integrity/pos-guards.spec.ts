import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import { connectAs, createHttpApp, sqlStateOf } from '../harness/apps';
import { partnersApi } from '../harness/partners';
import { posActors, posStore, saleDoc, saleEvent } from '../harness/pos';

/**
 * The database guards of the POS (ADR-0063, migration 0027): documents are never deleted, the
 * tenders and the void log (ADR-0104) are never changed by app or by the owner, and a lottery or a
 * QR has no column to land in.
 */
describe('pos guards', () => {
  let app: NestExpressApplication;
  let asApp: Client;
  let migrator: Client;
  let saleId: number;
  let shiftId: number;
  let creditSaleId: number;
  let invoiceId: number;

  beforeAll(async () => {
    app = await createHttpApp();
    asApp = await connectAs('app');
    migrator = await connectAs('migrator');
    const actors = await posActors(app);
    const store = await posStore(app, actors.admin, 'PG');
    const cola = await store.product('9301', 'Кола', '1000', '5');
    const { clientId, shift } = await store.openShift('1000');
    shiftId = shift.id;
    const doc = saleDoc(
      [{ product: cola, qty: '1' }],
      {
        tillCode: store.till.code,
        shiftClientId: clientId,
        cashierUserId: store.cashierId,
        number: store.nextNumber(),
      },
      store.retailPrice,
    );
    const [outcome] = await store.replay([saleEvent(doc)]);
    if (!outcome?.id) throw new Error('no sale');
    saleId = outcome.id;
    const customer = await partnersApi(app, actors.admin).customer({ name: 'Зээлийн дэлгүүр PG' });
    const [credit] = await store.replay([
      saleEvent({
        ...saleDoc(
          [{ product: cola, qty: '1' }],
          {
            tillCode: store.till.code,
            shiftClientId: clientId,
            cashierUserId: store.cashierId,
            number: store.nextNumber(),
          },
          store.retailPrice,
        ),
        tenders: [{ kind: 'CREDIT', amount: '1300.00', tendered: null }],
        customerId: customer.id,
      }),
    ]);
    if (!credit?.id) throw new Error('no credit sale');
    creditSaleId = credit.id;
    invoiceId = ((await store.pos.sale(creditSaleId)) as unknown as { invoiceId: number })
      .invoiceId;
  });
  afterAll(async () => {
    await asApp.end();
    await migrator.end();
    await app.close();
  });

  it('lets app neither delete a document nor change a tender', async () => {
    expect(await sqlStateOf(asApp.query('DELETE FROM pos_sales WHERE id = $1', [saleId]))).toBe(
      '42501',
    );
    expect(
      await sqlStateOf(asApp.query('DELETE FROM pos_sale_lines WHERE sale_id = $1', [saleId])),
    ).toBe('42501');
    expect(
      await sqlStateOf(
        asApp.query('UPDATE pos_tenders SET amount = amount WHERE sale_id = $1', [saleId]),
      ),
    ).toBe('42501');
    expect(await sqlStateOf(asApp.query('DELETE FROM pos_shifts WHERE id = $1', [shiftId]))).toBe(
      '42501',
    );
    expect(await sqlStateOf(asApp.query('DELETE FROM pos_cashiers'))).toBe('42501');
    expect(await sqlStateOf(asApp.query('TRUNCATE pos_sync_rejections'))).toBe('42501');
  });

  it('stops even the owner from rewriting a tender', async () => {
    expect(
      await sqlStateOf(
        migrator.query('UPDATE pos_tenders SET amount = amount + 1 WHERE sale_id = $1', [saleId]),
      ),
    ).toBe('23001');
    expect(
      await sqlStateOf(migrator.query('DELETE FROM pos_tenders WHERE sale_id = $1', [saleId])),
    ).toBe('23001');
  });

  it('keeps the void log append-only for app and owner (ADR-0104, migration 0043)', async () => {
    for (const table of ['pos_voids', 'pos_void_lines']) {
      expect(await sqlStateOf(asApp.query(`DELETE FROM ${table}`))).toBe('42501');
      expect(await sqlStateOf(asApp.query(`UPDATE ${table} SET total = total`))).toBe('42501');
      expect(await sqlStateOf(asApp.query(`TRUNCATE ${table}`))).toBe('42501');
    }
    expect(await sqlStateOf(asApp.query('TRUNCATE pos_quick_groups CASCADE'))).toBe('42501');
    const [tenderTriggers, voidTriggers] = await Promise.all(
      ['pos_tenders', 'pos_voids'].map(
        async (table) =>
          (
            await migrator.query<{ count: string }>(
              `SELECT count(*)::text AS count FROM pg_trigger
              WHERE tgrelid = $1::regclass AND NOT tgisinternal`,
              [table],
            )
          ).rows[0]?.count,
      ),
    );
    expect(voidTriggers).toBe(tenderTriggers);
  });

  it('never deletes a voucher batch, a code or a use (ADR-0110, migration 0049)', async () => {
    for (const table of ['pos_voucher_batches', 'pos_vouchers', 'pos_sale_vouchers']) {
      expect(await sqlStateOf(asApp.query(`DELETE FROM ${table}`))).toBe('42501');
      expect(await sqlStateOf(asApp.query(`TRUNCATE ${table} CASCADE`))).toBe('42501');
    }
    // A code has the shape the tills scan; a VOUCHER tender names its code.
    expect(
      await sqlStateOf(
        migrator.query(
          `INSERT INTO pos_vouchers (batch_id, seq, code) VALUES (1, 1, '4607001771234')`,
        ),
      ),
    ).toBe('23514');
    expect(
      await sqlStateOf(
        migrator.query(
          `INSERT INTO pos_tenders (sale_id, tender_no, kind, amount) VALUES ($1, 9, 'VOUCHER', 1)`,
          [saleId],
        ),
      ),
    ).toBe('23514');
  });

  it('keeps the bonus card’s history append-only and its points whole (ADR-0112, 0051)', async () => {
    for (const table of ['pos_loyalty_members', 'pos_loyalty_tiers', 'pos_sale_loyalty']) {
      expect(await sqlStateOf(asApp.query(`DELETE FROM ${table}`))).toBe('42501');
      expect(await sqlStateOf(asApp.query(`TRUNCATE ${table} CASCADE`))).toBe('42501');
    }
    expect(await sqlStateOf(asApp.query('DELETE FROM pos_loyalty_entries'))).toBe('42501');
    expect(await sqlStateOf(asApp.query('UPDATE pos_loyalty_entries SET points = 0'))).toBe(
      '42501',
    );
    const triggers = await migrator.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM pg_trigger
        WHERE tgrelid = 'pos_loyalty_entries'::regclass AND NOT tgisinternal`,
    );
    expect(triggers.rows[0]?.count).toBe('2');
    // A phone in E.164, points whole on a POINTS tender.
    expect(
      await sqlStateOf(
        migrator.query(
          `INSERT INTO pos_loyalty_members (name, phone, pin_hash, created_by)
           VALUES ('Туршилт', '99112233', 'x', (SELECT min(id) FROM users))`,
        ),
      ),
    ).toBe('23514');
    expect(
      await sqlStateOf(
        migrator.query(
          `INSERT INTO pos_tenders (sale_id, tender_no, kind, amount) VALUES ($1, 9, 'POINTS', 1.5)`,
          [saleId],
        ),
      ),
    ).toBe('23514');
  });

  it('deletes a credit sale’s invoice only through its function, which refuses a touched one (ADR-0382)', async () => {
    for (const table of ['invoices', 'invoice_lines', 'customer_notifications']) {
      expect(await sqlStateOf(asApp.query(`DELETE FROM ${table}`))).toBe('42501');
    }
    // Nobody but app (and the owner) may call it.
    const { rows: acl } = await migrator.query<{ app: boolean; public: boolean }>(
      `SELECT has_function_privilege('app', p.oid, 'EXECUTE') AS app,
              EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS public
         FROM pg_proc p WHERE p.proname = 'purge_pos_sale'`,
    );
    expect(acl).toEqual([{ app: true, public: false }]);

    const PURGE_BOOKS = `SELECT fin.purge_documents(d.company_id, array_agg(d.id))
      FROM fin.documents d WHERE d.source_doc_type = 'SALES_INVOICE' AND d.source_doc_id = $1::text
     GROUP BY d.company_id`;
    /** What the function answers after `change`, the books' part gone unless told; rolled back. */
    const purge = async (change: string | null, books = true): Promise<string> => {
      await migrator.query('BEGIN');
      try {
        if (books) await migrator.query(PURGE_BOOKS, [invoiceId]);
        if (change) await migrator.query(change, [invoiceId]);
        await migrator.query('SELECT purge_pos_sale($1::bigint)', [creditSaleId]);
        const { rows } = await migrator.query<{ n: string }>(
          `SELECT ((SELECT count(*) FROM invoices WHERE id = $1)
                 + (SELECT count(*) FROM invoice_lines WHERE invoice_id = $1))::text AS n`,
          [invoiceId],
        );
        return rows[0]?.n === '0' ? 'deleted' : 'left';
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      } finally {
        await migrator.query('ROLLBACK');
      }
    };
    expect(await purge(null)).toBe('deleted');
    // The books still hold it.
    expect(await purge(null, false)).toBe('POS_SALE_LINKED');
    for (const change of [
      'UPDATE invoices SET open_amount = open_amount - 1 WHERE id = $1',
      `UPDATE invoices SET order_number = 'other' WHERE id = $1`,
      `UPDATE invoices SET status = 'VOID', voided_at = now(), void_reason = 'x' WHERE id = $1`,
      'UPDATE invoice_lines SET returned_base = 1 WHERE invoice_id = $1',
      `INSERT INTO ebarimt_receipts (company_code, source_system, source_doc_type, source_doc_id,
                                     doc_number, buyer_name, receipt_type, lines, payments,
                                     total, vat_total, city_tax_total)
       VALUES ('BO', 'BTO', 'SALES_INVOICE', $1::text, 'T', 'T', 'B2C', '[]', '[]', 1300, 118.18, 0)`,
    ]) {
      expect(await purge(change)).toBe('POS_SALE_LINKED');
    }
    // All of it was rolled back, and the switch is off again for the caller.
    expect(
      (
        await asApp.query('SELECT 1 FROM invoices WHERE id = $1 AND status = $2', [
          invoiceId,
          'ISSUED',
        ])
      ).rowCount,
    ).toBe(1);
  });

  it('has no column for a lottery or a QR', async () => {
    const columns = await migrator.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name LIKE 'pos_%'`,
    );
    const names = columns.rows.map((row) => row.column_name.toLowerCase());
    expect(names.some((name) => name.includes('lottery') || name.includes('qr'))).toBe(false);
  });
});
