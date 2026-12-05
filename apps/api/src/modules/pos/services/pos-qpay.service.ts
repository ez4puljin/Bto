import { Inject, Injectable } from '@nestjs/common';
import type { Decimal } from '@tugeel/shared/money';
import type { QpayInvoiceUrl, QpayInvoiceWire } from '@tugeel/shared/pos';
import { and, desc, eq, isNull, or, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { AppError, invalid } from '../../../common/errors/app-error';
import type { SaleDoc } from '../sale-doc';
import { posQpayInvoices } from '../schema';

export type QpayInvoiceRow = typeof posQpayInvoices.$inferSelect;

/** An invoice that paid a sale, as `lockForSaleInTx` found it. */
export interface QpayInvoiceLocked {
  id: number;
  clientId: string;
}

/**
 * The till's QPay invoices on the centre (ADR-0290), the database side only: the flow service
 * asks QPay between transactions and keeps its answers here; the sale's acceptance marks the
 * invoice it was paid with as used, once.
 */
@Injectable()
export class PosQpayService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async byClientId(
    edgeNodeId: number,
    clientId: string,
    executor: Db | Tx = this.db,
  ): Promise<QpayInvoiceRow | null> {
    const [row] = await executor
      .select()
      .from(posQpayInvoices)
      .where(
        and(eq(posQpayInvoices.clientId, clientId), eq(posQpayInvoices.edgeNodeId, edgeNodeId)),
      );
    return row ?? null;
  }

  async byId(id: number): Promise<QpayInvoiceRow | null> {
    const [row] = await this.db.select().from(posQpayInvoices).where(eq(posQpayInvoices.id, id));
    return row ?? null;
  }

  async byToken(token: string): Promise<QpayInvoiceRow | null> {
    const [row] = await this.db
      .select()
      .from(posQpayInvoices)
      .where(eq(posQpayInvoices.callbackToken, token));
    return row ?? null;
  }

  /**
   * A new invoice before QPay is asked, claimed for making by the request that inserted it; a
   * repeated client id keeps the first row.
   */
  async insertPending(
    values: Pick<
      typeof posQpayInvoices.$inferInsert,
      | 'clientId'
      | 'edgeNodeId'
      | 'tillId'
      | 'tillCode'
      | 'paymentTypeId'
      | 'cashierUserId'
      | 'amount'
      | 'senderInvoiceNo'
      | 'callbackToken'
    >,
  ): Promise<QpayInvoiceRow | null> {
    const [row] = await this.db
      .insert(posQpayInvoices)
      .values({ ...values, makingAt: sql`now()` })
      .onConflictDoNothing({ target: posQpayInvoices.clientId })
      .returning();
    return row ?? null;
  }

  /**
   * The right to ask QPay to make this row's invoice: true for one caller only, while the row is
   * PENDING without a QPay invoice and no other caller has claimed it within `staleMs` (a claim
   * that old belongs to a request that died).
   */
  async claimMaking(id: number, staleMs: number): Promise<boolean> {
    const rows = await this.db
      .update(posQpayInvoices)
      .set({ makingAt: sql`now()` })
      .where(
        and(
          eq(posQpayInvoices.id, id),
          eq(posQpayInvoices.status, 'PENDING'),
          isNull(posQpayInvoices.qpayInvoiceId),
          or(
            isNull(posQpayInvoices.makingAt),
            sql`${posQpayInvoices.makingAt} <= now() - make_interval(secs => ${staleMs / 1000})`,
          ),
        ),
      )
      .returning({ id: posQpayInvoices.id });
    return rows.length > 0;
  }

  /**
   * QPay made the invoice: kept only on a PENDING row that has none yet. Null when the row moved
   * on meanwhile (cancelled, failed, or made by another request): the caller cancels the extra
   * invoice at QPay.
   */
  async markCreated(
    id: number,
    made: { invoiceId: string; qrText: string; shortUrl: string | null; urls: QpayInvoiceUrl[] },
  ): Promise<QpayInvoiceRow | null> {
    const [row] = await this.db
      .update(posQpayInvoices)
      .set({
        qpayInvoiceId: made.invoiceId,
        qpayText: made.qrText,
        shortUrl: made.shortUrl,
        urls: made.urls,
        errorCode: null,
        makingAt: null,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(posQpayInvoices.id, id),
          eq(posQpayInvoices.status, 'PENDING'),
          isNull(posQpayInvoices.qpayInvoiceId),
        ),
      )
      .returning();
    return row ?? null;
  }

  /** QPay did not make the invoice: a new payment attempt (a new client id) starts again. */
  async markFailed(id: number, code: string): Promise<QpayInvoiceRow> {
    return this.one(
      this.db
        .update(posQpayInvoices)
        .set({ status: 'FAILED', errorCode: code, makingAt: null, updatedAt: sql`now()` })
        .where(
          and(
            eq(posQpayInvoices.id, id),
            eq(posQpayInvoices.status, 'PENDING'),
            isNull(posQpayInvoices.qpayInvoiceId),
          ),
        )
        .returning(),
      id,
    );
  }

  /**
   * A till's PAID invoices no sale has used (newest first): money QPay confirmed that the till can
   * still put into a sale, or that the admin refunds in QPay's portal.
   */
  async unusedPaid(edgeNodeId: number, tillCode: string): Promise<QpayInvoiceRow[]> {
    return this.db
      .select()
      .from(posQpayInvoices)
      .where(
        and(
          eq(posQpayInvoices.edgeNodeId, edgeNodeId),
          eq(posQpayInvoices.tillCode, tillCode),
          eq(posQpayInvoices.status, 'PAID'),
          isNull(posQpayInvoices.usedBySaleClientId),
        ),
      )
      .orderBy(desc(posQpayInvoices.paidAt))
      .limit(50);
  }

  /**
   * The payment check may run: true at most once per `minAgeMs` per invoice (QPay forbids
   * polling it). Atomic, so two callers never both win.
   */
  async claimCheckSlot(id: number, minAgeMs: number): Promise<boolean> {
    const rows = await this.db
      .update(posQpayInvoices)
      .set({ checkedAt: sql`now()` })
      .where(
        and(
          eq(posQpayInvoices.id, id),
          or(
            isNull(posQpayInvoices.checkedAt),
            sql`${posQpayInvoices.checkedAt} <= now() - make_interval(secs => ${minAgeMs / 1000})`,
          ),
        ),
      )
      .returning({ id: posQpayInvoices.id });
    return rows.length > 0;
  }

  /**
   * QPay's payment check showed the invoice paid. From PENDING or CANCELLED (a customer who paid
   * while the cashier cancelled has paid: the money is real); a PAID row keeps its first facts.
   */
  async markPaid(id: number, paidAmount: Decimal, paymentIds: string[]): Promise<QpayInvoiceRow> {
    await this.db
      .update(posQpayInvoices)
      .set({
        status: 'PAID',
        paidAmount,
        qpayPaymentIds: paymentIds,
        paidAt: sql`now()`,
        updatedAt: sql`now()`,
      })
      .where(
        and(eq(posQpayInvoices.id, id), sql`${posQpayInvoices.status} IN ('PENDING', 'CANCELLED')`),
      );
    return this.must(id);
  }

  /** The cashier cancelled a PENDING (or never made) invoice. */
  async markCancelled(id: number): Promise<QpayInvoiceRow> {
    await this.db
      .update(posQpayInvoices)
      .set({ status: 'CANCELLED', cancelledAt: sql`now()`, updatedAt: sql`now()` })
      .where(
        and(eq(posQpayInvoices.id, id), sql`${posQpayInvoices.status} IN ('PENDING', 'FAILED')`),
      );
    return this.must(id);
  }

  /**
   * The QPay invoices a sale names (ADR-0290), locked after the bonus member and before the shelf
   * (architecture §5.3): each of this edge, PAID, of exactly its tender's amount, and used by no
   * other sale. A refusal is REJECTED for the admin like the other conflicts.
   */
  async lockForSaleInTx(tx: Tx, edgeNodeId: number, doc: SaleDoc): Promise<QpayInvoiceLocked[]> {
    const named = doc.tenders.flatMap((tender, index) =>
      tender.qpayClientId ? [{ tender, index, clientId: tender.qpayClientId }] : [],
    );
    const locked: QpayInvoiceLocked[] = [];
    for (const { tender, index, clientId } of [...named].sort((a, b) =>
      a.clientId.localeCompare(b.clientId),
    )) {
      const [row] = await tx
        .select()
        .from(posQpayInvoices)
        .where(eq(posQpayInvoices.clientId, clientId))
        .for('update');
      if (!row || row.edgeNodeId !== edgeNodeId) {
        throw invalid(`tenders[${index}].qpayClientId`, 'exists', 'a QPay invoice of this edge');
      }
      if (row.status !== 'PAID') {
        throw new AppError('POS_QPAY_NOT_PAID', `QPay invoice ${clientId} is ${row.status}`, {
          qpayClientId: clientId,
        });
      }
      if (!row.amount.eq(tender.amount)) {
        throw new AppError(
          'POS_QPAY_AMOUNT_MISMATCH',
          `QPay invoice ${clientId} is of ${row.amount.toFixed(2)}`,
          { qpayClientId: clientId, amount: row.amount.toFixed(2) },
        );
      }
      if (row.usedBySaleClientId !== null && row.usedBySaleClientId !== doc.clientId) {
        throw new AppError('POS_QPAY_INVOICE_USED', `QPay invoice ${clientId} paid another sale`, {
          qpayClientId: clientId,
        });
      }
      locked.push({ id: row.id, clientId });
    }
    return locked;
  }

  /** The invoices a sale was paid with, once the sale has its id (same transaction). */
  async markUsedInTx(
    tx: Tx,
    locked: readonly QpayInvoiceLocked[],
    saleClientId: string,
    saleId: number,
  ): Promise<void> {
    for (const invoice of locked) {
      await tx
        .update(posQpayInvoices)
        .set({
          usedBySaleClientId: saleClientId,
          usedBySaleId: saleId,
          usedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(and(eq(posQpayInvoices.id, invoice.id), isNull(posQpayInvoices.usedBySaleId)));
    }
  }

  toWire(row: QpayInvoiceRow): QpayInvoiceWire {
    return {
      clientId: row.clientId,
      tillCode: row.tillCode,
      paymentTypeId: row.paymentTypeId,
      amount: row.amount.toFixed(2),
      status: row.status,
      qrText: row.qpayText,
      shortUrl: row.shortUrl,
      urls: row.urls,
      paidAmount: row.paidAmount === null ? null : row.paidAmount.toFixed(2),
      paidAt: row.paidAt?.toISOString() ?? null,
      checkedAt: row.checkedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      usedBySaleClientId: row.usedBySaleClientId,
      errorCode: row.errorCode,
    };
  }

  private async must(id: number): Promise<QpayInvoiceRow> {
    const row = await this.byId(id);
    if (!row) throw new Error(`pos_qpay_invoices ${id} vanished`);
    return row;
  }

  private async one(query: Promise<QpayInvoiceRow[]>, id?: number): Promise<QpayInvoiceRow> {
    const [row] = await query;
    if (row) return row;
    if (id !== undefined) return this.must(id);
    throw new Error('pos_qpay_invoices update returned no row');
  }
}
