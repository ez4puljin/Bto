import { Inject, Injectable, Logger } from '@nestjs/common';
import { classifyBarcode } from '@tugeel/shared/gtin';
import mn from '@tugeel/shared/i18n/mn.json';
import {
  offReceipt,
  type RelayReceiptLine,
  replacementPayments,
  scaleReceiptLines,
  taxSplit,
} from '@tugeel/shared/mn';
import { Decimal } from '@tugeel/shared/money';
import type { OfficeReturnReceiptState } from '@tugeel/shared/pos';
import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, notFound } from '../../../common/errors/app-error';
import { CatalogService } from '../../catalog';
import { EbarimtReceiptsService, type PrintableReceipt, type ReceiptView } from '../../ebarimt';
import { PosCreditService } from '../../finance';
import type { Actor, AuthContext } from '../../identity';
import {
  posOfficeReturnLines,
  posOfficeReturns,
  posSaleLines,
  posSales,
  posTenders,
} from '../schema';
import { cityRatesForSale } from './pos-city-tax';
import type { OfficeReturnReceipt } from './pos-office-returns.service';
import { PosTillsService } from './pos-tills.service';

type SaleRow = typeof posSales.$inferSelect;
type ReturnRow = typeof posOfficeReturns.$inferSelect;

const ZERO = new Decimal(0);
/** The returns the store edge's next claim still has something to do for. */
const OPEN: OfficeReturnReceiptState[] = ['QUEUED', 'REQUESTED'];
/** Sales looked at in one sweep, the newest first: an old one nobody resolves never holds them. */
const SWEEP_SALES = 100;

/** The receipt in force of a sale: a till's own, or an earlier office return's correction. */
interface LiveReceipt {
  ddtd: string;
  posapiDate: string;
  total: Decimal;
  vatTotal: Decimal;
  /** The office return whose correction it is; null for a till's. */
  returnId: number | null;
}

/** What a sale's receipts are now: one in force, none, already being taken back, or not settled. */
type Standing =
  { kind: 'LIVE'; live: LiveReceipt } | { kind: 'NONE' } | { kind: 'TAKEN' } | { kind: 'WAIT' };

/**
 * The VAT receipt of a till's sale after its money return at the office (ADR-0417), as the till's
 * own return did it (ADR-0065): what the customer keeps gets a new receipt that replaces the one in
 * force (`inactiveId`); nothing kept takes that one back. Both stand on the e-Barimt list and reach
 * the store PosAPI through the relay (ADR-0185).
 *
 * `settleInTx` is the one step and may run any number of times: it waits while the receipt it would
 * replace is not settled (the sale's own still on its way, an earlier correction unanswered), and
 * the store edge's next claim runs it again. All the returns that wait are corrected by one receipt,
 * under the newest. A return from before ADR-0417 (PENDING) was corrected by hand, and nothing of
 * its sale is changed by itself after it.
 */
@Injectable()
export class PosReturnReceiptsService {
  private readonly logger = new Logger(PosReturnReceiptsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly receipts: EbarimtReceiptsService,
    private readonly books: PosCreditService,
    private readonly catalog: CatalogService,
    private readonly tills: PosTillsService,
  ) {}

  /** The receipts of returns' rows, for their screen. */
  viewsOf(ids: readonly number[], executor: Db | Tx): Promise<Map<number, ReceiptView>> {
    return this.receipts.viewsOf(ids, executor);
  }

  /**
   * Before the store edge is handed its next operation: every return still open is settled as far
   * as it goes now. One sale that fails is logged and never holds the others or the claim.
   */
  async sweep(actor: Actor): Promise<void> {
    const waiting = await this.db
      .selectDistinct({ saleId: posOfficeReturns.saleId })
      .from(posOfficeReturns)
      .where(inArray(posOfficeReturns.receiptState, OPEN))
      .orderBy(desc(posOfficeReturns.saleId))
      .limit(SWEEP_SALES);
    for (const { saleId } of waiting) {
      try {
        await inTransaction(this.db, (tx) => this.settleInTx(tx, actor, saleId));
      } catch (error) {
        this.logger.error({ err: error, saleId }, 'an office return’s receipt was not settled');
      }
    }
  }

  /** Settles what the sale's receipt still needs. Its caller's transaction, or the sweep's. */
  async settleInTx(tx: Tx, actor: Actor, saleId: number): Promise<void> {
    const [sale] = await tx.select().from(posSales).where(eq(posSales.id, saleId)).for('update');
    if (!sale) throw notFound('pos_sale', saleId);
    const returns = await tx
      .select()
      .from(posOfficeReturns)
      .where(and(eq(posOfficeReturns.saleId, saleId), eq(posOfficeReturns.mode, 'CASH')))
      .orderBy(asc(posOfficeReturns.id));
    await this.closeDone(tx, saleId, returns);
    const queued = returns.filter((row) => row.receiptState === 'QUEUED');
    const newest = returns.at(-1);
    if (queued.length === 0 || !newest) return;
    if (returns.some((row) => row.receiptState === 'PENDING')) {
      return this.mark(tx, queued, 'PENDING', null);
    }
    const standing = await this.standing(tx, actor, sale, returns);
    if (standing.kind === 'WAIT') return;
    if (standing.kind === 'NONE') return this.mark(tx, queued, 'NONE', null);
    if (standing.kind === 'TAKEN') return this.mark(tx, queued, 'DONE', null);
    const receiptId = await this.correct(tx, actor, sale, returns, newest, standing.live);
    await this.mark(
      tx,
      returns.filter((row) => OPEN.includes(row.receiptState)),
      'REQUESTED',
      receiptId,
    );
  }

  /** «Дахин илгээх» on a refused correction, or a refused taking back. */
  async retry(ctx: AuthContext, returnId: number): Promise<void> {
    const row = await this.row(returnId);
    const receipt =
      row.receiptId === null
        ? undefined
        : (await this.viewsOf([row.receiptId], this.db)).get(row.receiptId);
    if (!receipt || receiptViewOf(row.receiptState, receipt)?.view !== 'ERROR') {
      throw new AppError('EBARIMT_RECEIPT_STATE_INVALID', `return ${row.number} has no refusal`, {
        status: receipt?.status ?? 'NONE',
      });
    }
    if (receipt.cancelStatus === 'ERROR') {
      await this.receipts.resolveCancel(ctx, receipt.id, 'RETRY');
      return;
    }
    await inTransaction(this.db, async (tx) => {
      await tx
        .select({ id: posSales.id })
        .from(posSales)
        .where(eq(posSales.id, row.saleId))
        .for('update');
      await tx
        .update(posOfficeReturns)
        .set({ receiptState: 'QUEUED' })
        .where(
          and(eq(posOfficeReturns.id, returnId), eq(posOfficeReturns.receiptState, 'REQUESTED')),
        );
      await this.settleInTx(tx, ctx, row.saleId);
    });
  }

  /** The new receipt for the customer, with its lottery and QR (ADR-0340). */
  async printable(returnId: number): Promise<PrintableReceipt> {
    const row = await this.row(returnId);
    if (row.receiptId === null) {
      throw new AppError('EBARIMT_RECEIPT_STATE_INVALID', `return ${row.number} has no receipt`, {
        status: 'NONE',
      });
    }
    return this.receipts.printable(row.receiptId);
  }

  // ------------------------------------------------------------------------------ helpers

  private async row(returnId: number): Promise<ReturnRow> {
    const [row] = await this.db
      .select()
      .from(posOfficeReturns)
      .where(eq(posOfficeReturns.id, returnId));
    if (!row) throw notFound('pos_office_return', returnId);
    return row;
  }

  private async mark(
    tx: Tx,
    rows: readonly ReturnRow[],
    state: OfficeReturnReceiptState,
    receiptId: number | null,
  ): Promise<void> {
    if (rows.length === 0) return;
    await tx
      .update(posOfficeReturns)
      .set({ receiptState: state, ...(receiptId === null ? {} : { receiptId }) })
      .where(
        inArray(
          posOfficeReturns.id,
          rows.map((row) => row.id),
        ),
      );
  }

  /**
   * The corrections the tax office took since: their returns are done, and the till's receipt they
   * replaced is no longer in force, as the edge says it of a sale its own return changed.
   */
  private async closeDone(tx: Tx, saleId: number, returns: ReturnRow[]): Promise<void> {
    const asked = returns.filter((row) => row.receiptState === 'REQUESTED');
    if (asked.length === 0) return;
    const views = await this.receipts.viewsOf(
      asked.flatMap((row) => row.receiptId ?? []),
      tx,
    );
    const done = asked.filter((row) => {
      const view = row.receiptId === null ? undefined : views.get(row.receiptId);
      return (
        view !== undefined &&
        ((view.status === 'CONFIRMED' && view.cancelStatus === null) || view.status === 'CANCELLED')
      );
    });
    if (done.length === 0) return;
    await this.mark(tx, done, 'DONE', null);
    for (const row of done) row.receiptState = 'DONE';
    await tx
      .update(posSales)
      .set({ ebarimtStatus: 'CANCELLED', updatedAt: sql`now()` })
      .where(
        and(
          or(eq(posSales.id, saleId), eq(posSales.refundsSaleId, saleId)),
          eq(posSales.ebarimtStatus, 'CONFIRMED'),
        ),
      );
  }

  /**
   * The receipt in force: the newest of the office's corrections that was issued, else the last of
   * the till's (the sale's own, or the one its return replaced it with). A correction never issued is
   * taken off the list on the way, unless it is the newest return's own, which is prepared again.
   */
  private async standing(
    tx: Tx,
    actor: Actor,
    sale: SaleRow,
    returns: readonly ReturnRow[],
  ): Promise<Standing> {
    const newest = returns.at(-1);
    for (const row of [...returns].reverse()) {
      const source = await this.books.officeReturnReceiptSource(row.id);
      const receipt = await this.receipts.bySourceInTx(tx, source, true);
      if (!receipt) continue;
      if (receipt.status === 'SENDING' || receipt.status === 'INDETERMINATE') {
        return { kind: 'WAIT' };
      }
      if (receipt.status === 'CONFIRMED' && receipt.ddtd && receipt.posapiDate) {
        if (receipt.cancelStatus !== null) return { kind: 'TAKEN' };
        return {
          kind: 'LIVE',
          live: {
            ddtd: receipt.ddtd,
            posapiDate: receipt.posapiDate,
            total: receipt.total,
            vatTotal: receipt.vatTotal,
            returnId: row.id,
          },
        };
      }
      // Taken back at the tax office: nothing of the sale stands on a receipt any more.
      if (receipt.status === 'CANCELLED' && receipt.ddtd) return { kind: 'TAKEN' };
      if (receipt.status !== 'CANCELLED' && row.id !== newest?.id) {
        await this.receipts.requestCancelInTx(
          tx,
          actor,
          source,
          mn.pos.officeReturns.receipt.supersededReason,
        );
      }
    }
    const till = [
      sale,
      ...(await tx
        .select()
        .from(posSales)
        .where(and(eq(posSales.refundsSaleId, sale.id), eq(posSales.kind, 'RETURN')))
        .orderBy(asc(posSales.id))),
    ];
    if (till.some((row) => ['PENDING', 'ERROR', 'INDETERMINATE'].includes(row.ebarimtStatus))) {
      return { kind: 'WAIT' };
    }
    const last = till.filter((row) => row.ebarimtStatus === 'CONFIRMED').at(-1);
    if (!last?.ddtd || !last.posapiDate) return { kind: 'NONE' };
    return {
      kind: 'LIVE',
      live: {
        ddtd: last.ddtd,
        posapiDate: last.posapiDate,
        total: sale.total,
        vatTotal: sale.vatTotal,
        returnId: null,
      },
    };
  }

  /** Asks for the new receipt, or the taking back; answers its row on the e-Barimt list. */
  private async correct(
    tx: Tx,
    actor: Actor,
    sale: SaleRow,
    returns: readonly ReturnRow[],
    newest: ReturnRow,
    live: LiveReceipt,
  ): Promise<number> {
    const kept = await this.keptOf(tx, sale, returns);
    const source = await this.books.officeReturnReceiptSource(newest.id);
    if (kept.lines.length === 0) {
      const reason = mn.pos.officeReturns.receipt.cancelReason.replace('{{number}}', newest.number);
      if (live.returnId !== null) {
        const id = await this.receipts.requestCancelInTx(
          tx,
          actor,
          await this.books.officeReturnReceiptSource(live.returnId),
          reason,
        );
        if (id === null) throw new Error(`return ${live.returnId} lost its receipt`);
        return id;
      }
      return this.receipts.cancelIssuedInTx(tx, actor, {
        source,
        docNumber: newest.number,
        buyerName: sale.customerName ?? '—',
        receiptType: sale.receiptType,
        customerTin: sale.customerTin,
        consumerNo: sale.consumerNo,
        total: live.total,
        vatTotal: live.vatTotal,
        ddtd: live.ddtd,
        posapiDate: live.posapiDate,
        reason,
      });
    }
    const existing = await this.receipts.bySourceInTx(tx, source, true);
    // Prepared before and not sent yet: it says the same, since nothing was returned after it.
    if (existing?.status === 'PENDING') return existing.id;
    const sum = (pick: (line: RelayReceiptLine) => string) =>
      kept.lines.reduce((total, line) => total.plus(pick(line)), ZERO);
    const total = sum((line) => line.total);
    const prepared = await this.receipts.prepareInTx(tx, actor, {
      source,
      docNumber: newest.number,
      orderNumber: sale.number,
      buyerName: sale.customerName ?? '—',
      buyer:
        sale.receiptType === 'B2B'
          ? { kind: 'COMPANY', tin: sale.customerTin, consumerNo: null }
          : { kind: 'INDIVIDUAL', tin: null, consumerNo: sale.consumerNo },
      lines: kept.lines,
      payments: replacementPayments({ card: kept.card, transfer: kept.transfer }, total),
      total,
      vatTotal: sum((line) => line.vat),
      cityTaxTotal: sum((line) => line.cityTax),
      inactiveId: live.ddtd,
    });
    return prepared.id;
  }

  /**
   * What the customer keeps and paid for: the sold lines less what every money return took, brought
   * down to what they paid less what was given back in money. Points and vouchers were never on the
   * receipt (ADR-0284). An exchange changes no receipt (owner 2026-12-12), so its goods stay on it.
   * No line when nothing is left to pay for.
   */
  private async keptOf(
    tx: Tx,
    sale: SaleRow,
    returns: readonly ReturnRow[],
  ): Promise<{ lines: RelayReceiptLine[]; card: Decimal; transfer: Decimal }> {
    const sold = await tx
      .select()
      .from(posSaleLines)
      .where(eq(posSaleLines.saleId, sale.id))
      .orderBy(asc(posSaleLines.lineNo));
    const gone = new Map<number, { qtyBase: Decimal; total: Decimal; vat: Decimal }>();
    const take = (
      lineId: number | null,
      line: { qtyBase: Decimal; total: Decimal; vatAmount: Decimal },
    ) => {
      if (lineId === null) return;
      const was = gone.get(lineId) ?? { qtyBase: ZERO, total: ZERO, vat: ZERO };
      gone.set(lineId, {
        qtyBase: was.qtyBase.plus(line.qtyBase),
        total: was.total.plus(line.total),
        vat: was.vat.plus(line.vatAmount),
      });
    };
    const atTill = await tx
      .select({ line: posSaleLines })
      .from(posSaleLines)
      .innerJoin(posSales, eq(posSales.id, posSaleLines.saleId))
      .where(and(eq(posSales.refundsSaleId, sale.id), eq(posSales.kind, 'RETURN')));
    for (const { line } of atTill) take(line.refundsLineId, line);
    const atOffice = await tx
      .select()
      .from(posOfficeReturnLines)
      .where(
        and(
          inArray(
            posOfficeReturnLines.returnId,
            returns.map((row) => row.id),
          ),
          eq(posOfficeReturnLines.side, 'RETURNED'),
        ),
      );
    for (const line of atOffice) take(line.saleLineId, line);

    const tenders = await tx
      .select({ kind: posTenders.kind, saleId: posTenders.saleId, amount: posTenders.amount })
      .from(posTenders)
      .innerJoin(posSales, eq(posSales.id, posTenders.saleId))
      .where(or(eq(posSales.id, sale.id), eq(posSales.refundsSaleId, sale.id)));
    const paid = (kinds: readonly string[], ofSale: boolean) =>
      tenders
        .filter((row) => (row.saleId === sale.id) === ofSale && kinds.includes(row.kind))
        .reduce((sum, row) => sum.plus(row.amount), ZERO);
    const moneyBack = returns.reduce(
      (sum, row) => sum.plus(row.returnedTotal).minus(row.creditTotal).minus(row.pointsTotal),
      paid(['CASH', 'CARD', 'TRANSFER'], false),
    );
    const target = sale.total
      .minus(offReceipt(sale.voucherTotal, paid(['POINTS'], true)))
      .minus(moneyBack);
    const card = paid(['CARD'], true);
    const transfer = paid(['TRANSFER'], true);
    if (target.lte(0)) return { lines: [], card, transfer };

    const cityRates = await cityRatesForSale(tx, sale.id);
    const attributes = await this.catalog.ebarimtAttributes(
      sold.map((line) => line.productId),
      sold.map((line) => line.productUnitId),
      tx,
    );
    const tillCode = (await this.tills.get(sale.tillId, tx)).ebarimtClassificationCode;
    const lines = sold.flatMap((line): RelayReceiptLine[] => {
      const back = gone.get(line.id) ?? { qtyBase: ZERO, total: ZERO, vat: ZERO };
      const qtyBase = line.qtyBase.minus(back.qtyBase);
      if (qtyBase.lte(0)) return [];
      const total = line.total.minus(back.total);
      const cityRate = cityRates.get(line.id) ?? ZERO;
      const split = cityRate.gt(0) ? taxSplit(total, line.vatRatePct, cityRate) : null;
      const product = attributes.products.get(line.productId);
      const printed = attributes.barcodes.get(line.productUnitId);
      const classified = printed ? classifyBarcode(printed) : null;
      return [
        {
          name: line.productName,
          barCode: classified?.ok ? classified.value.code : null,
          barCodeType: classified?.ok ? classified.value.barcodeType : 'UNDEFINED',
          classificationCode: product?.classificationCode ?? tillCode,
          taxType: line.vatType,
          taxProductCode: product?.taxProductCode ?? null,
          measureUnit: line.uomName,
          qty: qtyBase.div(line.factorSnapshot).toFixed(3),
          total: total.toFixed(2),
          vat: (split?.vat ?? line.vatAmount.minus(back.vat)).toFixed(2),
          cityTax: (split?.cityTax ?? ZERO).toFixed(2),
        },
      ];
    });
    return { lines: scaleReceiptLines(lines, target), card, transfer };
  }
}

/** A return's receipt as its row shows it; null when the return changes none (ADR-0417). */
export function receiptViewOf(
  state: OfficeReturnReceiptState,
  receipt: ReceiptView | null,
): OfficeReturnReceipt | null {
  const plain = { ddtd: null, total: null, message: null, printable: false };
  if (state === 'NONE') return null;
  if (state === 'PENDING') return { ...plain, view: 'MANUAL' };
  if (state === 'QUEUED' || !receipt)
    return state === 'DONE' ? null : { ...plain, view: 'WAITING' };
  const facts = {
    ddtd: receipt.ddtd,
    total: receipt.total,
    message: receipt.cancelMessage ?? receipt.message,
    printable: false,
  };
  if (receipt.cancelStatus !== null) {
    switch (receipt.cancelStatus) {
      case 'DONE':
        // A cancellation asked for says why; a receipt another one replaced has no reason of its own.
        return { ...facts, message: null, view: receipt.cancelReason ? 'CANCELLED' : 'REPLACED' };
      case 'ERROR':
        return { ...facts, view: 'ERROR' };
      case 'INDETERMINATE':
        return { ...facts, view: 'CHECK' };
      default:
        return { ...facts, message: null, view: 'WAITING' };
    }
  }
  switch (receipt.status) {
    case 'CONFIRMED':
      return { ...facts, message: null, view: 'ISSUED', printable: true };
    case 'ERROR':
      return { ...facts, view: 'ERROR' };
    case 'INDETERMINATE':
      return { ...facts, view: 'CHECK' };
    default:
      return { ...facts, message: null, view: 'WAITING' };
  }
}
