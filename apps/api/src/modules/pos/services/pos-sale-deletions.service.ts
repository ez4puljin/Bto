import { Inject, Injectable } from '@nestjs/common';
import type { ErrorCode } from '@tugeel/shared/errors';
import mn from '@tugeel/shared/i18n/mn.json';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { EbarimtReceiptsService } from '../../ebarimt';
import { PosCreditService } from '../../finance';
import { type Actor, type AuthContext, AuditService } from '../../identity';
import { ArchiveService, notifyStockResync } from '../../inventory';
import {
  posOfficeReturns,
  posSaleLines,
  posSales,
  posSaleTombstones,
  posSaleVouchers,
  posShifts,
  posShortfalls,
} from '../schema';
import { PosShiftsService } from './pos-shifts.service';

type SaleRow = typeof posSales.$inferSelect;
type Tombstone = typeof posSaleTombstones.$inferSelect;

/**
 * «Кассын баримт устгах» (ADR-0367, owner 2026-12-15): a till's sale deleted at the office with a
 * reason, under the rule of ADR-0362. In one transaction the sale leaves every table and ledger
 * with nothing reversed: its lines, tenders, points and camera check, its stock rows (the goods are
 * back on the shelf they left) and the stock value it booked; when its shift is already closed, the
 * shift's close leaves the books too and is booked again without it. A sale on credit takes the
 * invoice it made and the customer's debt with it (ADR-0370). A whole copy waits in «Архив»,
 * its key in `pos_sale_tombstones` (the edge still holds the sale and must never bring it back), and
 * a receipt the tax office confirmed is cancelled there through the store edge. Refused for what
 * the deletion would leave pointing at nothing or what it cannot take back by itself (see the
 * codes); the money a customer paid by card or QPay is not given back by it.
 */
@Injectable()
export class PosSaleDeletionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly archive: ArchiveService,
    private readonly books: PosCreditService,
    private readonly shifts: PosShiftsService,
    private readonly receipts: EbarimtReceiptsService,
  ) {}

  remove(
    ctx: AuthContext,
    id: number,
    reason: string,
  ): Promise<{ id: number; number: string; archiveId: number }> {
    const why = reason.trim();
    if (!why) throw invalid('reason', 'required', 'say why the sale is deleted');
    return inTransaction(this.db, async (tx) => {
      // The shift first, then the sale: the order a till's sale is accepted in.
      const [known] = await tx
        .select({ shiftId: posSales.shiftId })
        .from(posSales)
        .where(eq(posSales.id, id));
      if (!known) throw notFound('pos_sale', id);
      const [shift] = await tx
        .select()
        .from(posShifts)
        .where(eq(posShifts.id, known.shiftId))
        .for('update');
      if (!shift) throw notFound('pos_shift', known.shiftId);
      const [sale] = await tx.select().from(posSales).where(eq(posSales.id, id)).for('update');
      if (!sale) throw notFound('pos_sale', id);
      await this.assertDeletable(tx, sale);
      // ADR-0370: a credit sale's invoice goes with it, unless the debt was already touched.
      const invoice =
        sale.invoiceId === null || sale.customerId === null
          ? null
          : await this.books.assertInvoiceDeletableInTx(tx, {
              number: sale.number,
              invoiceId: sale.invoiceId,
              customerId: sale.customerId,
            });

      const closed = shift.status !== 'OPEN';
      const books = await this.books.saleDeletedInTx(tx, {
        saleId: sale.id,
        shiftId: closed ? shift.id : null,
        invoiceId: sale.invoiceId,
      });
      if (closed && shift.journalEntryId !== null && !books.shiftClose) {
        // A close booked before ADR-0300 through the journal's façade cannot be taken out here.
        throw new AppError(
          'POS_SALE_DELETE_SHIFT_BOOKED',
          `shift ${shift.number} was booked otherwise`,
          {
            shift: shift.number,
          },
        );
      }
      const { rows } = await tx.execute<{ copy: { stockValue?: string | number } | null }>(
        sql`SELECT purge_pos_sale(${sale.id}::bigint) AS copy`,
      );
      const copy = rows[0]?.copy ?? null;
      await tx.insert(posSaleTombstones).values({
        edgeNodeId: sale.edgeNodeId,
        clientId: sale.clientId,
        saleId: sale.id,
        number: sale.number,
        receiptType: sale.receiptType,
        customerTin: sale.customerTin,
        consumerNo: sale.consumerNo,
        total: sale.total,
        vatTotal: sale.vatTotal,
        deletedBy: ctx.userId,
      });
      if (closed) await this.shifts.rebookCloseInTx(tx, ctx, shift.id);
      const receiptId = await this.cancelReceiptInTx(tx, ctx, sale, why);
      const archiveId = await this.archive.addInTx(tx, ctx, {
        kind: 'POS_SALE',
        docId: sale.id,
        number: sale.number,
        docDate: sale.soldDay,
        party: invoice?.customerName || sale.customerName,
        amount: sale.total,
        reason: why,
        payload: { sale: copy, books: books.copies, shift: shift.number, receiptId },
      });
      await this.audit.record(tx, ctx, {
        action: 'DELETE',
        entity: 'pos_sales',
        entityId: sale.id,
        before: {
          number: sale.number,
          tillId: sale.tillId,
          shift: shift.number,
          shiftStatus: shift.status,
          cashierUserId: sale.cashierUserId,
          soldAt: sale.soldAt,
          total: sale.total.toFixed(2),
          ...(invoice
            ? {
                credit: sale.creditTotal.toFixed(2),
                customerId: sale.customerId,
                invoiceNumber: invoice.invoiceNumber,
              }
            : {}),
          ebarimtStatus: sale.ebarimtStatus,
          ddtd: sale.ddtd,
          stockValue: copy?.stockValue == null ? null : String(copy.stockValue),
        },
        after: { archived: true, archiveId, reason: why, ebarimtReceiptId: receiptId },
      });
      await notifyStockResync(tx);
      return { id: sale.id, number: sale.number, archiveId };
    });
  }

  /**
   * The edge sent a sale it still holds (a replay, a resend): one deleted at the office is answered
   * as already accepted, so it never comes back (ADR-0367).
   */
  async deletedInTx(tx: Tx, edgeNodeId: number, clientId: string): Promise<Tombstone | null> {
    const [row] = await tx
      .select()
      .from(posSaleTombstones)
      .where(
        and(eq(posSaleTombstones.edgeNodeId, edgeNodeId), eq(posSaleTombstones.clientId, clientId)),
      );
    return row ?? null;
  }

  /**
   * The edge learnt of a deleted sale's receipt after it was deleted (an offline receipt confirmed
   * later): a confirmed one is cancelled at the tax office as at the deletion.
   */
  async lateReceiptInTx(
    tx: Tx,
    actor: Actor,
    tombstone: Tombstone,
    receipt: { status: string; ddtd: string | null; posapiDate: string | null },
  ): Promise<void> {
    if (receipt.status !== 'CONFIRMED' || !receipt.ddtd || !receipt.posapiDate) return;
    if (!tombstone.total.gt(0)) return;
    await this.receipts.cancelIssuedInTx(tx, actor, {
      source: await this.sourceOf(tombstone.saleId),
      docNumber: tombstone.number,
      buyerName: '—',
      receiptType: tombstone.receiptType,
      customerTin: tombstone.customerTin,
      consumerNo: tombstone.consumerNo,
      total: tombstone.total,
      vatTotal: tombstone.vatTotal,
      ddtd: receipt.ddtd,
      posapiDate: receipt.posapiDate,
      reason: mn.pos.saleDelete.lateReceiptReason,
    });
  }

  /** Why a sale cannot be deleted, in the order a person would fix it; nothing when it can. */
  private async assertDeletable(tx: Tx, sale: SaleRow): Promise<void> {
    const refuse = (code: ErrorCode, message: string): never => {
      throw new AppError(code, `sale ${sale.number}: ${message}`, { number: sale.number });
    };
    if (sale.kind !== 'SALE') refuse('POS_SALE_DELETE_RETURN', 'a return is not deleted');
    if (sale.voucherTotal.gt(0)) refuse('POS_SALE_DELETE_VOUCHER', 'vouchers paid it');
    const [returned] = await tx
      .select({ id: posSales.id })
      .from(posSales)
      .where(eq(posSales.refundsSaleId, sale.id))
      .limit(1);
    const [office] = await tx
      .select({ id: posOfficeReturns.id })
      .from(posOfficeReturns)
      .where(eq(posOfficeReturns.saleId, sale.id))
      .limit(1);
    if (returned || office) refuse('POS_SALE_DELETE_RETURNED', 'goods of it were returned');
    const [voucher] = await tx
      .select({ id: posSaleVouchers.id })
      .from(posSaleVouchers)
      .where(eq(posSaleVouchers.saleId, sale.id))
      .limit(1);
    if (voucher) refuse('POS_SALE_DELETE_VOUCHER', 'vouchers paid it');
    const [expiry] = await tx
      .select({ id: posSaleLines.id })
      .from(posSaleLines)
      .where(and(eq(posSaleLines.saleId, sale.id), isNotNull(posSaleLines.expiryBarcode)))
      .limit(1);
    if (expiry) refuse('POS_SALE_DELETE_EXPIRY', 'an expiry markdown was sold on it');
    const [adjusted] = await tx
      .select({ id: posShortfalls.id })
      .from(posShortfalls)
      .where(and(eq(posShortfalls.saleId, sale.id), isNotNull(posShortfalls.adjustmentId)))
      .limit(1);
    if (adjusted) refuse('POS_SALE_DELETE_SHORTFALL', 'its shortfall was adjusted in');
  }

  /**
   * The sale's e-Barimt (ADR-0367): one the tax office confirmed is put on the e-Barimt list with a
   * cancellation for the store edge to relay (`DELETE /rest/receipt` at the store's PosAPI). One
   * that never left the till has nothing to cancel; one still on its way is cancelled when the edge
   * reports it (`lateReceiptInTx`).
   */
  private async cancelReceiptInTx(
    tx: Tx,
    actor: Actor,
    sale: SaleRow,
    reason: string,
  ): Promise<number | null> {
    if (sale.ebarimtStatus !== 'CONFIRMED' || !sale.ddtd || !sale.posapiDate) return null;
    if (!sale.total.gt(0)) return null;
    return this.receipts.cancelIssuedInTx(tx, actor, {
      source: await this.sourceOf(sale.id),
      docNumber: sale.number,
      buyerName: sale.customerName ?? '—',
      receiptType: sale.receiptType,
      customerTin: sale.customerTin,
      consumerNo: sale.consumerNo,
      total: sale.total,
      vatTotal: sale.vatTotal,
      ddtd: sale.ddtd,
      posapiDate: sale.posapiDate,
      reason,
    });
  }

  private sourceOf(saleId: number) {
    return this.books.tillReceiptSource(saleId);
  }
}
