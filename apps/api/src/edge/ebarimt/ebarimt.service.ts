import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { classifyBarcode } from '@tugeel/shared/gtin';
import {
  buildPosapiReceipt,
  previousReportMonth,
  DDTD_PATTERN,
  EbarimtBuildError,
  type EbarimtPaymentCode,
  type PosapiCardData,
  type EbarimtStatus,
  POSAPI_DATE_PATTERN,
  refusedBarcodes,
  relaxRefusedBarcodes,
  withoutCardData,
  VOUCHER_PAYMENT_CODE,
} from '@tugeel/shared/mn';
import { Decimal } from '@tugeel/shared/money';
import type {
  EdgeEbarimtItem,
  EdgeEbarimtQueue,
  EdgeEbarimtSummary,
  EdgePrintableReceipt,
  EdgeReceiptEbarimt,
  PosapiInfoWire,
  ReceiptType,
  SaleDocWire,
} from '@tugeel/shared/pos';
import { businessInstant, businessMonthStart } from '@tugeel/shared/time';
import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { AppError, notFound } from '../../common/errors/app-error';
import { EdgeConfig } from '../config/edge-env';
import { EDGE_DB, type EdgeDb, type EdgeTx, inEdgeTransaction } from '../db/edge-db';
import {
  type EdgeReceiptLine,
  type EdgeReceiptStatus,
  edgeReceipts,
  edgeSales,
  edgeState,
} from '../db/schema';
import { OutboxService } from '../services/outbox.service';
import type { LoadedSnapshot } from '../services/snapshot.store';
import { SnapshotStore, tillSettingsOf } from '../services/snapshot.store';
import { PosapiClient } from './posapi.client';
import { PrintableCache } from './printable.cache';

type ReceiptRow = typeof edgeReceipts.$inferSelect;
type SaleRow = typeof edgeSales.$inferSelect;

/**
 * ADR-0284: what partner vouchers paid is taken off the receipt like bonus points (owner
 * 2026-12-04: «Ваучер ч гэсэн мөн адил»). Off would keep it on the receipt as a payment under
 * VOUCHER_PAYMENT_CODE.
 */
export const VOUCHERS_OFF_RECEIPT: boolean = true;

/** What of a sale the receipt does not cover: bonus points, and partner vouchers when switched. */
export function offReceipt(voucher: Decimal, points: Decimal): Decimal {
  return VOUCHERS_OFF_RECEIPT ? points.plus(voucher) : points;
}

/** The loop takes this many operations at a time, oldest first. */
const BATCH = 20;
/** A refused receipt is tried again for a day (lotteries running out, the 3-day window). */
const ERROR_RETRY_MS = 24 * 3_600_000;
const MAX_BACKOFF_MS = 30 * 60_000;
/** Waiting longer than this for PosAPI counts as needing a look. */
const STALE_MS = 60_000;
/**
 * The automatic send to the tax office (ADR-0065 #11): once PosAPI's last send is this old the
 * edge asks for one, and asks again only this much later while the date does not move (the
 * internet away, nothing to send).
 */
const AUTO_SEND_AFTER_MS = 6 * 3_600_000;
const AUTO_SEND_RETRY_MS = 3_600_000;

/** What one look at PosAPI's last send did. */
export type AutoSendStep = 'fresh' | 'sent' | 'waiting' | 'away';

/** What a sale gives its receipt: the lines as sold, the payments, the buyer. */
export interface IssueInput {
  ownerClientId: string;
  tillCode: string;
  receiptType: ReceiptType;
  customerTin: string | null;
  customerName: string | null;
  lines: EdgeReceiptLine[];
  cash: Decimal;
  card: Decimal;
  cardData?: PosapiCardData;
  /** ADR-0111: a bank transfer at the till (`BANK_TRANSFER`). */
  transfer: Decimal;
  /** ADR-0110: what partner vouchers paid; a payment, or taken off when switched (ADR-0284). */
  voucher?: Decimal;
  /** ADR-0112: what bonus points paid; taken off the receipt (ADR-0284). */
  points?: Decimal;
  total: Decimal;
  vatTotal: Decimal;
}

/**
 * The store PosAPI on the edge (ADR-0065). The sale's transaction queues its receipt; right after
 * the commit the till waits for one try; what is left — PosAPI away, a refusal — the loop tries
 * again in order. Never an HTTP call inside a transaction; an operation is claimed (SENDING)
 * before its call so two callers never send it twice; an ISSUE that may have reached PosAPI and
 * went unanswered (INDETERMINATE) is never sent again until a supervisor has looked it up.
 * The facts PosAPI answered go on the sale's receipt and to the centre (`RECEIPT_STATUS`); the
 * lottery and the QR data only to the printable cache.
 */
@Injectable()
export class EbarimtService implements OnApplicationBootstrap {
  private readonly logger = new Logger(EbarimtService.name);
  private merchant: { tin: string; name: string; posNo: string | null } | null = null;
  private running: Promise<number> | null = null;
  /** When the edge last asked PosAPI to send by itself; memory only, a restart may ask once more. */
  private autoSendAskedAt: number | null = null;
  /**
   * Barcodes PosAPI refused as GS1/ISBN since the edge started (owner 2026-12-08): later receipts
   * send them as UNDEFINED at once instead of being refused first.
   */
  private readonly refusedTyped = new Set<string>();

  constructor(
    @Inject(EDGE_DB) private readonly db: EdgeDb,
    private readonly config: EdgeConfig,
    private readonly posapi: PosapiClient,
    private readonly cache: PrintableCache,
    private readonly outbox: OutboxService,
    private readonly store: SnapshotStore,
  ) {}

  get enabled(): boolean {
    return this.config.get('EBARIMT_PROVIDER') === 'posapi';
  }

  /** A call cut short by a restart may have reached PosAPI: an ISSUE waits for a supervisor. */
  async onApplicationBootstrap(): Promise<void> {
    if (!this.enabled) return;
    await this.db
      .update(edgeReceipts)
      .set({ status: 'INDETERMINATE', message: 'the edge restarted during the call' })
      .where(and(eq(edgeReceipts.status, 'SENDING'), eq(edgeReceipts.op, 'ISSUE')));
    await this.db
      .update(edgeReceipts)
      .set({ status: 'PENDING' })
      .where(and(eq(edgeReceipts.status, 'SENDING'), eq(edgeReceipts.op, 'CANCEL')));
    // Receipts PosAPI refused for a barcode go again: the send now relaxes the barcodes (2026-12-08).
    await this.db
      .update(edgeReceipts)
      .set({ status: 'PENDING', nextAttemptAt: null })
      .where(
        and(
          eq(edgeReceipts.status, 'ERROR'),
          eq(edgeReceipts.op, 'ISSUE'),
          sql`${edgeReceipts.message} ilike '%bar%code%'`,
        ),
      );
  }

  // ------------------------------------------------------------- building (inside a sale's tx)

  /**
   * The receipt's lines from the sale's document and the snapshot it was priced from; a product
   * without its own classification takes the till's (ADR-0289), else the store's.
   */
  linesOf(doc: SaleDocWire, loaded: LoadedSnapshot, tillCode: string): EdgeReceiptLine[] {
    const fallback = tillSettingsOf(loaded, tillCode).ebarimtClassificationCode ?? null;
    return doc.lines.map((line) => {
      const found = loaded.units.get(line.productUnitId);
      const printed = found?.unit.codes?.[0] ?? null;
      const classified = printed ? classifyBarcode(printed) : null;
      const product = found?.product;
      return {
        name: product?.name ?? `#${line.productId}`,
        barCode: classified?.ok ? classified.value.code : null,
        barCodeType:
          classified?.ok && !this.refusedTyped.has(classified.value.code)
            ? classified.value.barcodeType
            : 'UNDEFINED',
        classificationCode: product?.classificationCode ?? fallback,
        taxType: product?.vatType ?? (new Decimal(line.vatRatePct).gt(0) ? 'VAT_ABLE' : 'VAT_FREE'),
        taxProductCode: product?.taxProductCode ?? null,
        measureUnit: found?.unit.uomName ?? '',
        qty: line.qty,
        total: line.total,
        vat: line.vatAmount,
        ...(line.cityTaxAmount ? { cityTax: line.cityTaxAmount } : {}),
      };
    });
  }

  /** The facts a new sale's receipt starts with. */
  pendingFacts(type: ReceiptType, tin: string | null, name: string | null): EdgeReceiptEbarimt {
    return {
      mode: 'REAL',
      ddtd: null,
      status: 'PENDING',
      posapiDate: null,
      receiptType: type,
      customerTin: tin,
      customerName: name,
      merchantTin: this.merchant?.tin ?? null,
      merchantName: this.merchant?.name ?? null,
      inactiveId: null,
      message: null,
    };
  }

  /**
   * Queues a sale's receipt in the sale's own transaction. ADR-0284 (owner 2026-12-04): the
   * receipt is for what the customer pays: what bonus points paid (and partner vouchers, when
   * `VOUCHERS_OFF_RECEIPT`) is taken off the lines and their VAT in proportion, and is not one of
   * its payments. Nothing left to pay, no receipt.
   */
  async enqueueSale(tx: EdgeTx, input: IssueInput): Promise<void> {
    const voucher = input.voucher ?? new Decimal(0);
    const payable = input.total.minus(offReceipt(voucher, input.points ?? new Decimal(0)));
    if (payable.lte(0)) return;
    const lines = scaleLines(input.lines, payable);
    await tx.insert(edgeReceipts).values({
      op: 'ISSUE',
      ownerClientId: input.ownerClientId,
      chainClientId: input.ownerClientId,
      tillCode: input.tillCode,
      receiptType: input.receiptType,
      customerTin: input.customerTin,
      customerName: input.customerName,
      lines,
      payments: payments(
        input.cash,
        input.card,
        input.transfer,
        VOUCHERS_OFF_RECEIPT ? new Decimal(0) : voucher,
        input.receiptType === 'B2C' ? input.cardData : undefined,
      ),
      total: payable,
      vatTotal: lines.reduce((sum, line) => sum.plus(line.vat), new Decimal(0)),
    });
  }

  /**
   * Queues what a return does to its sale's receipt, in the return's transaction after its row:
   * nothing left of the sale → cancel the receipt in force; something left → a new receipt for what
   * the customer keeps, replacing it (`inactiveId`). A sale made before the provider was PosAPI has
   * no receipt to change.
   */
  async enqueueReturn(tx: EdgeTx, ret: { clientId: string; tillCode: string }, sale: SaleRow) {
    const ops = await tx
      .select()
      .from(edgeReceipts)
      .where(and(eq(edgeReceipts.chainClientId, sale.clientId), eq(edgeReceipts.op, 'ISSUE')))
      .orderBy(desc(edgeReceipts.id));
    const latest = ops[0];
    const first = ops[ops.length - 1];
    if (!latest || !first?.lines) return;
    const returns = await tx
      .select({
        doc: edgeSales.doc,
        cash: edgeSales.cashAmount,
        card: edgeSales.cardAmount,
        transfer: edgeSales.transferAmount,
      })
      .from(edgeSales)
      .where(and(eq(edgeSales.refundsClientId, sale.clientId), eq(edgeSales.kind, 'RETURN')));
    const back = new Map<
      number,
      { qty: Decimal; total: Decimal; vat: Decimal; cityTax: Decimal }
    >();
    for (const row of returns) {
      for (const line of row.doc.lines) {
        if (line.refundsLineNo === null) continue;
        const was = back.get(line.refundsLineNo) ?? zeroes();
        back.set(line.refundsLineNo, {
          qty: was.qty.plus(line.qty),
          total: was.total.plus(line.total),
          vat: was.vat.plus(line.vatAmount),
          cityTax: was.cityTax.plus(line.cityTaxAmount ?? 0),
        });
      }
    }
    const kept: EdgeReceiptLine[] = [];
    sale.doc.lines.forEach((sold, index) => {
      const line = first.lines?.[index];
      if (!line) return;
      const gone = back.get(sold.lineNo) ?? zeroes();
      const qty = new Decimal(sold.qty).minus(gone.qty);
      if (qty.lte(0)) return;
      kept.push({
        ...line,
        // A replacement references the issued receipt. Only the first issue may be backdated.
        reportMonth: undefined,
        qty: qty.toFixed(3),
        total: new Decimal(sold.total).minus(gone.total).toFixed(2),
        ...(sold.cityTaxAmount
          ? {
              cityTax: Decimal.max(0, new Decimal(sold.cityTaxAmount).minus(gone.cityTax)).toFixed(
                2,
              ),
            }
          : {}),
        vat: new Decimal(sold.vatAmount).minus(gone.vat).toFixed(2),
      });
    });
    const common = {
      ownerClientId: ret.clientId,
      chainClientId: sale.clientId,
      targetClientId: latest.ownerClientId,
      tillCode: ret.tillCode,
      receiptType: first.receiptType,
      customerTin: first.customerTin,
      customerName: first.customerName,
    };
    // ADR-0284: the receipt is for what the customer paid, so the replacement is for what they paid
    // less what the returns gave back in money (a voucher's or points' part is never paid back).
    const refunded = returns.reduce(
      (sum, row) => sum.plus(row.cash).plus(row.card).plus(row.transfer),
      new Decimal(0),
    );
    const target = new Decimal(first.total).minus(refunded);
    if (kept.length === 0 || target.lte(0)) {
      await tx.insert(edgeReceipts).values({
        ...common,
        op: 'CANCEL',
        total: new Decimal(latest.total),
        vatTotal: new Decimal(latest.vatTotal),
      });
      return;
    }
    const shown = scaleLines(kept, target);
    const total = shown.reduce((sum, line) => sum.plus(line.total), new Decimal(0));
    const vat = shown.reduce((sum, line) => sum.plus(line.vat), new Decimal(0));
    // The card and transfer parts are kept up to the new total, the rest is cash.
    const paidBy = (code: EbarimtPaymentCode) =>
      new Decimal(first.payments?.find((payment) => payment.code === code)?.amount ?? 0);
    const card = Decimal.min(paidBy('PAYMENT_CARD'), total);
    const transfer = Decimal.min(paidBy('BANK_TRANSFER'), total.minus(card));
    await tx.insert(edgeReceipts).values({
      ...common,
      op: 'ISSUE',
      lines: shown,
      payments: payments(total.minus(card).minus(transfer), card, transfer),
      total,
      vatTotal: vat,
    });
  }

  // ------------------------------------------------------------- sending

  /**
   * Right after a sale's (or a return's) commit: one try of its operations while the cashier
   * waits; what is not done is late from now on and left to the loop. Answers the receipt to print.
   */
  async afterCommit(tillCode: string, ownerClientId: string): Promise<EdgePrintableReceipt> {
    if (this.enabled) {
      const ops = await this.db
        .select()
        .from(edgeReceipts)
        .where(eq(edgeReceipts.ownerClientId, ownerClientId))
        .orderBy(asc(edgeReceipts.id));
      for (const op of ops) {
        if (op.status !== 'PENDING') continue;
        const done = await this.process(op, 'now');
        if (!done) {
          await this.db.update(edgeReceipts).set({ late: true }).where(eq(edgeReceipts.id, op.id));
        }
      }
    }
    return this.printable(tillCode, ownerClientId);
  }

  /** The receipt as stored, with the secrets while this process still holds them. */
  async printable(tillCode: string, clientId: string): Promise<EdgePrintableReceipt> {
    const [row] = await this.db
      .select({ receipt: edgeSales.receipt })
      .from(edgeSales)
      .where(eq(edgeSales.clientId, clientId));
    if (!row) throw notFound('edge_sale', 0);
    const print = this.enabled ? this.cache.take(tillCode, clientId) : null;
    const real = row.receipt.ebarimt.mode === 'REAL' && row.receipt.ebarimt.ddtd !== null;
    return { receipt: row.receipt, print, copy: real && print === null };
  }

  /** The loop's step: due operations in order, one run at a time. Answers how many it tried. */
  runDue(): Promise<number> {
    if (!this.enabled) return Promise.resolve(0);
    if (!this.running) {
      this.running = this.due().finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  private async due(): Promise<number> {
    const now = new Date();
    const rows = await this.db
      .select()
      .from(edgeReceipts)
      .where(
        or(
          and(
            eq(edgeReceipts.status, 'PENDING'),
            or(isNull(edgeReceipts.nextAttemptAt), lte(edgeReceipts.nextAttemptAt, now)),
          ),
          and(
            eq(edgeReceipts.status, 'ERROR'),
            or(isNull(edgeReceipts.nextAttemptAt), lte(edgeReceipts.nextAttemptAt, now)),
            gte(edgeReceipts.createdAt, new Date(now.getTime() - ERROR_RETRY_MS)),
          ),
        ),
      )
      .orderBy(asc(edgeReceipts.id))
      .limit(BATCH);
    for (const op of rows) await this.process(op, 'late');
    return rows.length;
  }

  /** One operation: its dependency, the claim, the call, the result. True when it is done. */
  private async process(op: ReceiptRow, when: 'now' | 'late'): Promise<boolean> {
    const target = op.targetClientId ? await this.issued(op.targetClientId) : null;
    if (target?.state === 'waiting') {
      await this.note(op.id, 'waits for the receipt it changes');
      return false;
    }
    if (op.op === 'CANCEL' && target?.state !== 'issued') {
      // The receipt it would cancel was never issued: nothing to tell PosAPI.
      await this.settle(op, { status: 'DONE', message: 'nothing was issued to cancel' });
      return true;
    }
    let request: ReturnType<typeof buildPosapiReceipt> | null = null;
    if (op.op === 'ISSUE') {
      const merchant = await this.merchantOrNull();
      // ADR-0289: the district of the till that made the operation (a return's: the return till).
      const loaded = this.store.peek();
      const districtCode = loaded ? tillSettingsOf(loaded, op.tillCode).ebarimtDistrictCode : null;
      if (!merchant) {
        await this.retryLater(op, 'PENDING', 'PosAPI did not name its merchant (GET /rest/info)');
        return false;
      }
      try {
        request = buildPosapiReceipt({
          type: op.receiptType,
          merchantTin: merchant.tin,
          districtCode: districtCode ?? '',
          branchNo: this.config.get('EBARIMT_BRANCH_NO') ?? null,
          posNo: merchant.posNo,
          customerTin: op.customerTin,
          reportMonth: issueReportMonth(op.lines, target?.state === 'issued'),
          consumerNo: null,
          inactiveId: target?.state === 'issued' ? target.ddtd : null,
          lines: (op.lines ?? []).map((line) => ({
            ...line,
            classificationCode: line.classificationCode ?? '',
            cityTax: line.cityTax ?? '0',
          })),
          payments: (op.payments ?? []).map((payment) => ({
            code: payment.code,
            amount: payment.amount,
            ...(payment.data ? { data: payment.data } : {}),
          })),
        });
      } catch (error) {
        if (!(error instanceof EbarimtBuildError)) throw error;
        await this.retryLater(op, 'ERROR', `${error.code}: ${error.message}`);
        return false;
      }
    }
    const [claimed] = await this.db
      .update(edgeReceipts)
      .set({ status: 'SENDING', attempts: sql`${edgeReceipts.attempts} + 1` })
      .where(and(eq(edgeReceipts.id, op.id), inArray(edgeReceipts.status, ['PENDING', 'ERROR'])))
      .returning();
    if (!claimed) return false;
    if (request) {
      let result = await this.posapi.issue(request);
      // A barcode refusal made no receipt: the same receipt goes again at once with the barcodes
      // relaxed (GS1 → UNDEFINED, then empty), so a product's barcode never stops it (2026-12-08).
      for (let relaxed = 0; result.kind === 'REFUSED' && relaxed < 3; relaxed += 1) {
        const next = relaxRefusedBarcodes(request, result.message);
        if (!next) break;
        for (const code of refusedBarcodes(request, result.message)) this.refusedTyped.add(code);
        this.logger.warn({ op: op.id, message: result.message }, 'PosAPI refused a barcode');
        request = next;
        result = await this.posapi.issue(request);
      }
      // The card's details are optional: a refusal that stands is asked once more without them, so
      // they never leave a card buyer without a receipt.
      const plain = result.kind === 'REFUSED' ? withoutCardData(request) : null;
      if (plain && result.kind === 'REFUSED') {
        this.logger.warn({ op: op.id, message: result.message }, 'sent again without card details');
        request = plain;
        result = await this.posapi.issue(request);
      }
      switch (result.kind) {
        case 'ISSUED':
          await this.settle(claimed, {
            status: 'DONE',
            ddtd: result.ddtd,
            posapiDate: result.posapiDate,
            inactiveId: request.inactiveId,
            message: null,
          });
          if (when === 'now')
            this.cache.rememberLast(op.tillCode, op.ownerClientId, result.secrets);
          else this.cache.rememberLate(op.tillCode, op.ownerClientId, result.secrets);
          return true;
        case 'REFUSED':
          await this.retryLater(claimed, 'ERROR', result.message);
          return false;
        case 'NOT_SENT':
          await this.retryLater(claimed, 'PENDING', result.error);
          return false;
        case 'INDETERMINATE':
          this.logger.warn({ op: op.id }, 'a receipt went unanswered; a supervisor checks it');
          await this.settle(claimed, { status: 'INDETERMINATE', message: result.error });
          return false;
      }
    }
    if (!target || target.state !== 'issued') return false;
    // A cancellation can be sent again safely: it never makes a receipt.
    const result = await this.posapi.cancel(target.ddtd, target.posapiDate);
    switch (result.kind) {
      case 'CANCELLED':
        await this.settle(claimed, { status: 'DONE', inactiveId: target.ddtd, message: null });
        return true;
      case 'REFUSED':
        await this.retryLater(claimed, 'ERROR', result.message);
        return false;
      case 'NOT_SENT':
      case 'INDETERMINATE':
        await this.retryLater(claimed, 'PENDING', result.error);
        return false;
    }
  }

  /** The receipt in force of a sale or a return: issued, never issued, or not known yet. */
  private async issued(
    clientId: string,
  ): Promise<
    { state: 'issued'; ddtd: string; posapiDate: string } | { state: 'none' } | { state: 'waiting' }
  > {
    const ops = await this.db
      .select()
      .from(edgeReceipts)
      .where(and(eq(edgeReceipts.ownerClientId, clientId), eq(edgeReceipts.op, 'ISSUE')))
      .orderBy(desc(edgeReceipts.id));
    const live = ops.find((op) => op.status !== 'ABANDONED');
    if (!live) return { state: 'none' };
    if (live.status === 'DONE' && live.ddtd && live.posapiDate) {
      return { state: 'issued', ddtd: live.ddtd, posapiDate: live.posapiDate };
    }
    return { state: 'waiting' };
  }

  private async note(id: number, message: string): Promise<void> {
    await this.db
      .update(edgeReceipts)
      .set({ message, nextAttemptAt: new Date(Date.now() + 5_000) })
      .where(and(eq(edgeReceipts.id, id), eq(edgeReceipts.status, 'PENDING')));
  }

  private async retryLater(
    op: ReceiptRow,
    status: 'PENDING' | 'ERROR',
    message: string,
  ): Promise<void> {
    const wait = Math.min(MAX_BACKOFF_MS, 5_000 * 2 ** Math.min(op.attempts, 10));
    await this.settle(op, {
      status,
      message: message.slice(0, 300),
      nextAttemptAt: new Date(Date.now() + wait),
    });
  }

  /** An operation's new state, its sale's receipt facts, and the centre told, in one transaction. */
  private async settle(
    op: ReceiptRow,
    change: {
      status: EdgeReceiptStatus;
      ddtd?: string | null;
      posapiDate?: string | null;
      inactiveId?: string | null;
      message?: string | null;
      nextAttemptAt?: Date | null;
      resolvedByUserId?: number | null;
    },
  ): Promise<void> {
    await inEdgeTransaction(this.db, async (tx) => {
      const final = change.status === 'DONE' || change.status === 'ABANDONED';
      await tx
        .update(edgeReceipts)
        .set({ ...change, ...(final ? { settledAt: new Date() } : {}) })
        .where(eq(edgeReceipts.id, op.id));
      const owners = [op.ownerClientId, ...(op.targetClientId ? [op.targetClientId] : [])];
      for (const clientId of owners) await this.refreshFacts(tx, clientId);
    });
  }

  /**
   * A sale's (or a return's) receipt facts from its operations, kept on its receipt; when they
   * change for a row with a receipt of its own, the centre hears it (`RECEIPT_STATUS`).
   */
  private async refreshFacts(tx: EdgeTx, clientId: string): Promise<void> {
    const [sale] = await tx
      .select()
      .from(edgeSales)
      .where(eq(edgeSales.clientId, clientId))
      .for('update');
    if (!sale) return;
    const own = await tx
      .select()
      .from(edgeReceipts)
      .where(eq(edgeReceipts.ownerClientId, clientId))
      .orderBy(desc(edgeReceipts.id));
    const [replaced] = await tx
      .select({ id: edgeReceipts.id })
      .from(edgeReceipts)
      .where(and(eq(edgeReceipts.targetClientId, clientId), eq(edgeReceipts.status, 'DONE')))
      .limit(1);
    const issue = own.find((op) => op.op === 'ISSUE' && op.status !== 'ABANDONED');
    const cancel = own.find((op) => op.op === 'CANCEL');
    const shown = issue ?? cancel;
    if (!shown) return;
    let status: EbarimtStatus = statusOf(shown.status);
    if (shown.op === 'CANCEL' && shown.status === 'DONE') status = 'CANCELLED';
    if (issue && replaced) status = 'CANCELLED';
    const before = sale.receipt.ebarimt;
    const facts: EdgeReceiptEbarimt = {
      ...before,
      mode: 'REAL',
      status,
      ddtd: issue?.ddtd ?? null,
      posapiDate: issue?.posapiDate ?? null,
      inactiveId: issue ? issue.inactiveId : (cancel?.inactiveId ?? null),
      receiptType: shown.receiptType,
      customerTin: shown.customerTin,
      customerName: shown.customerName,
      merchantTin: before.merchantTin ?? this.merchant?.tin ?? null,
      merchantName: before.merchantName ?? this.merchant?.name ?? null,
      message: shown.status === 'DONE' ? null : shown.message,
    };
    await tx
      .update(edgeSales)
      .set({ receipt: { ...sale.receipt, ebarimt: facts } })
      .where(eq(edgeSales.clientId, clientId));
    const changed =
      before.status !== facts.status ||
      before.ddtd !== facts.ddtd ||
      (before.inactiveId ?? null) !== facts.inactiveId;
    // A full return has no receipt of its own: the centre hears of the sale's cancellation.
    if (!issue || !changed) return;
    const eventId = randomUUID();
    await this.outbox.enqueue(tx, {
      kind: 'RECEIPT_STATUS',
      clientId: eventId,
      receiptStatus: {
        saleClientId: clientId,
        ebarimt: {
          status: facts.status ?? 'PENDING',
          ddtd: facts.ddtd,
          posapiDate: facts.posapiDate ?? null,
          billIdSuffix: null,
          inactiveId: facts.inactiveId ?? null,
        },
      },
    });
  }

  // ------------------------------------------------------------- the supervisor

  /**
   * A supervisor's decision on a receipt left to be checked (or refused): ISSUED with the ДДТД and
   * date ebarimt.mn shows, or NOT_ISSUED — the operation is abandoned and a new one queued.
   */
  async resolve(
    id: number,
    outcome: 'ISSUED' | 'NOT_ISSUED',
    found: { ddtd: string | null; posapiDate: string | null; reportMonth?: string },
    approverUserId: number | null,
  ): Promise<void> {
    const [op] = await this.db.select().from(edgeReceipts).where(eq(edgeReceipts.id, id));
    if (!op) throw notFound('edge_receipt', id);
    const open = op.status === 'INDETERMINATE' || op.status === 'ERROR';
    if (!open || (outcome === 'ISSUED' && op.op !== 'ISSUE')) {
      throw new AppError('EBARIMT_RECEIPT_STATE_INVALID', `receipt ${id} is ${op.status}`, {
        status: op.status,
      });
    }
    const month = found.reportMonth;
    if (month !== undefined) {
      const [sale] = await this.db
        .select({ soldAt: edgeSales.soldAt, kind: edgeSales.kind })
        .from(edgeSales)
        .where(eq(edgeSales.clientId, op.ownerClientId));
      if (
        !sale ||
        sale.kind !== 'SALE' ||
        outcome !== 'NOT_ISSUED' ||
        op.op !== 'ISSUE' ||
        op.receiptType !== 'B2B' ||
        op.targetClientId ||
        !op.lines?.length ||
        month !== businessMonthStart(sale.soldAt) ||
        month !== previousReportMonth()
      ) {
        throw new AppError(
          'VALIDATION_FAILED',
          'only the preceding month of a B2B sale may be selected',
          { field: 'reportMonth' },
        );
      }
    }
    if (outcome === 'ISSUED') {
      if (!DDTD_PATTERN.test(found.ddtd ?? '')) {
        throw new AppError('VALIDATION_FAILED', 'the ДДТД as ebarimt.mn shows it', {
          field: 'ddtd',
        });
      }
      if (!POSAPI_DATE_PATTERN.test(found.posapiDate ?? '')) {
        throw new AppError('VALIDATION_FAILED', 'the date as yyyy-MM-dd HH:mm:ss', {
          field: 'posapiDate',
        });
      }
      await this.settle(op, {
        status: 'DONE',
        ddtd: found.ddtd,
        posapiDate: found.posapiDate,
        message: null,
        resolvedByUserId: approverUserId,
      });
      return;
    }
    await inEdgeTransaction(this.db, async (tx) => {
      const [abandoned] = await tx
        .update(edgeReceipts)
        .set({
          status: 'ABANDONED',
          settledAt: new Date(),
          resolvedByUserId: approverUserId,
          message: 'not issued (checked by a supervisor)',
        })
        .where(
          and(eq(edgeReceipts.id, id), inArray(edgeReceipts.status, ['INDETERMINATE', 'ERROR'])),
        )
        .returning();
      if (!abandoned) {
        throw new AppError('EBARIMT_RECEIPT_STATE_INVALID', `receipt ${id} changed`, {
          status: op.status,
        });
      }
      await tx.insert(edgeReceipts).values({
        op: op.op,
        ownerClientId: op.ownerClientId,
        chainClientId: op.chainClientId,
        targetClientId: op.targetClientId,
        tillCode: op.tillCode,
        receiptType: op.receiptType,
        customerTin: op.customerTin,
        customerName: op.customerName,
        lines:
          op.op === 'ISSUE' && !op.targetClientId && op.lines
            ? op.lines.map((line) => {
                const item = { ...line };
                if (month) item.reportMonth = month;
                else delete item.reportMonth;
                return item;
              })
            : op.lines,
        payments: op.payments,
        total: new Decimal(op.total),
        vatTotal: new Decimal(op.vatTotal),
        late: true,
      });
      await this.refreshFacts(tx, op.ownerClientId);
    });
  }

  /** «Татвар руу илгээх»: PosAPI sends its stored receipts now; answers its facts after. */
  async sendData(): Promise<PosapiInfoWire> {
    try {
      await this.posapi.sendData();
    } catch (error) {
      throw new AppError('EBARIMT_POSAPI_UNAVAILABLE', 'PosAPI did not send', {
        reason: error instanceof Error ? error.message.slice(0, 200) : 'unknown',
      });
    }
    return this.refreshInfo();
  }

  /**
   * The `posapi-info` loop's step (ADR-0065 #11): reads PosAPI's facts and, when its last send to
   * the tax office is older than six hours, asks it to send now, so a day's receipts never wait
   * for a person. PosAPI away, or a send that did not go, only waits for the next look.
   */
  async sendIfStale(now: Date = new Date()): Promise<AutoSendStep> {
    const info = await this.refreshInfo();
    if (!info.version) return 'away';
    const sentAt = info.lastSentDate ? businessInstant(info.lastSentDate).getTime() : Number.NaN;
    if (now.getTime() - sentAt < AUTO_SEND_AFTER_MS) return 'fresh';
    if (this.autoSendAskedAt !== null && now.getTime() - this.autoSendAskedAt < AUTO_SEND_RETRY_MS)
      return 'waiting';
    this.autoSendAskedAt = now.getTime();
    try {
      await this.posapi.sendData();
    } catch (error) {
      this.logger.warn(
        { error: error instanceof Error ? error.message.slice(0, 200) : 'unknown' },
        'PosAPI did not send to the tax office; asked again in an hour',
      );
      return 'away';
    }
    await this.refreshInfo();
    this.logger.log({ lastSentDate: info.lastSentDate }, 'PosAPI asked to send to the tax office');
    return 'sent';
  }

  // ------------------------------------------------------------- PosAPI's own facts

  /** `GET /rest/info` into the state row (the heartbeat carries it to the centre). */
  async refreshInfo(): Promise<PosapiInfoWire> {
    const checkedAt = new Date();
    let info: PosapiInfoWire;
    try {
      const answer = await this.posapi.info();
      const only = answer.merchants.length === 1 ? answer.merchants[0] : undefined;
      this.merchant = only ? { tin: only.tin, name: only.name, posNo: answer.posNo } : null;
      info = {
        version: answer.version,
        lastSentDate: answer.lastSentDate,
        leftLotteries: answer.leftLotteries,
        checkedAt: checkedAt.toISOString(),
        error: only ? null : `PosAPI lists ${answer.merchants.length} merchants`,
      };
    } catch (error) {
      info = {
        version: null,
        lastSentDate: null,
        leftLotteries: null,
        checkedAt: checkedAt.toISOString(),
        error: (error instanceof Error ? error.message : String(error)).slice(0, 300),
      };
    }
    await this.db
      .insert(edgeState)
      .values({
        id: 1,
        posapiVersion: info.version,
        posapiLastSent: info.lastSentDate,
        posapiLeftLotteries: info.leftLotteries,
        posapiCheckedAt: checkedAt,
        posapiError: info.error,
      })
      .onConflictDoUpdate({
        target: edgeState.id,
        set:
          info.error && !info.version
            ? { posapiCheckedAt: checkedAt, posapiError: info.error }
            : {
                posapiVersion: info.version,
                posapiLastSent: info.lastSentDate,
                posapiLeftLotteries: info.leftLotteries,
                posapiCheckedAt: checkedAt,
                posapiError: info.error,
              },
      });
    return info;
  }

  /** What the state row holds of PosAPI (null on the fake provider or before the first read). */
  async info(): Promise<PosapiInfoWire | null> {
    if (!this.enabled) return null;
    // The PosAPI columns only, not the snapshot the row also holds.
    const [state] = await this.db
      .select({
        posapiVersion: edgeState.posapiVersion,
        posapiLastSent: edgeState.posapiLastSent,
        posapiLeftLotteries: edgeState.posapiLeftLotteries,
        posapiCheckedAt: edgeState.posapiCheckedAt,
        posapiError: edgeState.posapiError,
      })
      .from(edgeState)
      .where(eq(edgeState.id, 1));
    if (!state?.posapiCheckedAt) return null;
    return {
      version: state.posapiVersion,
      lastSentDate: state.posapiLastSent,
      leftLotteries: state.posapiLeftLotteries,
      checkedAt: state.posapiCheckedAt.toISOString(),
      error: state.posapiError,
    };
  }

  /**
   * PosAPI's one merchant and its own number, as `GET /rest/info` named them; null while PosAPI
   * cannot be asked. The wholesale relay builds its receipts with the same facts (ADR-0185).
   */
  merchantFacts(): Promise<{ tin: string; name: string; posNo: string | null } | null> {
    return this.merchantOrNull();
  }

  private async merchantOrNull(): Promise<{
    tin: string;
    name: string;
    posNo: string | null;
  } | null> {
    if (!this.merchant) await this.refreshInfo();
    return this.merchant;
  }

  // ------------------------------------------------------------- the supervisor's list

  async summary(): Promise<EdgeEbarimtSummary> {
    const provider = this.config.get('EBARIMT_PROVIDER');
    if (!this.enabled) return { provider, ready: 0, attention: 0 };
    const stale = new Date(Date.now() - STALE_MS);
    const [row] = await this.db
      .select({
        attention: sql<string>`count(*) FILTER (WHERE ${edgeReceipts.status} IN ('ERROR', 'INDETERMINATE') OR (${edgeReceipts.status} = 'PENDING' AND ${edgeReceipts.createdAt} < ${stale}))`,
      })
      .from(edgeReceipts);
    return {
      provider,
      ready: this.cache.ready().length,
      attention: Number.parseInt(row?.attention ?? '0', 10),
    };
  }

  async queue(): Promise<EdgeEbarimtQueue> {
    const provider = this.config.get('EBARIMT_PROVIDER');
    if (!this.enabled) return { provider, posapi: null, items: [] };
    const ready = new Map(this.cache.ready().map((entry) => [entry.clientId, entry]));
    const rows = await this.db
      .select({ op: edgeReceipts, sale: edgeSales })
      .from(edgeReceipts)
      .innerJoin(edgeSales, eq(edgeSales.clientId, edgeReceipts.ownerClientId))
      .where(
        or(
          inArray(edgeReceipts.status, ['PENDING', 'SENDING', 'ERROR', 'INDETERMINATE']),
          ready.size > 0
            ? and(
                eq(edgeReceipts.status, 'DONE'),
                inArray(edgeReceipts.ownerClientId, [...ready.keys()]),
              )
            : sql`false`,
        ),
      )
      .orderBy(asc(edgeReceipts.id))
      .limit(200);
    const items: EdgeEbarimtItem[] = rows.map(({ op, sale }) => ({
      id: op.id,
      group:
        op.status === 'DONE'
          ? 'READY'
          : op.status === 'INDETERMINATE'
            ? 'CHECK'
            : op.status === 'ERROR'
              ? 'ERROR'
              : 'WAITING',
      op: op.op,
      saleClientId: op.ownerClientId,
      number: sale.number,
      kind: sale.kind,
      tillCode: op.tillCode,
      soldAt: sale.soldAt.toISOString(),
      total: new Decimal(op.total).toFixed(2),
      receiptType: op.receiptType,
      status: op.status,
      ddtd: op.ddtd,
      message: op.message,
      attempts: op.attempts,
      createdAt: op.createdAt.toISOString(),
    }));
    return { provider, posapi: await this.info(), items };
  }
}

/**
 * The lines brought down to `target` (≤ their sum) in proportion to each line, money to 2 places,
 * the last line taking what rounding leaves; each line's VAT in the same proportion (ADR-0284).
 */
export function scaleLines(lines: readonly EdgeReceiptLine[], target: Decimal): EdgeReceiptLine[] {
  const full = lines.reduce((sum, line) => sum.plus(line.total), new Decimal(0));
  if (lines.length === 0 || full.lte(0) || target.gte(full)) return [...lines];
  let left = target;
  return lines.map((line, index) => {
    const was = new Decimal(line.total);
    const total =
      index === lines.length - 1 ? left : was.times(target).div(full).toDecimalPlaces(2);
    left = left.minus(total);
    const vat = was.gt(0)
      ? new Decimal(line.vat).times(total).div(was).toDecimalPlaces(2)
      : new Decimal(0);
    const cityTax =
      line.cityTax && was.gt(0)
        ? new Decimal(line.cityTax).times(total).div(was).toFixed(2)
        : '0.00';
    return {
      ...line,
      total: total.toFixed(2),
      vat: vat.toFixed(2),
      ...(line.cityTax ? { cityTax } : {}),
    };
  });
}

function payments(
  cash: Decimal,
  card: Decimal,
  transfer: Decimal,
  voucher: Decimal = new Decimal(0),
  cardData?: PosapiCardData,
): { code: EbarimtPaymentCode; amount: string; data?: PosapiCardData }[] {
  const sums = new Map<EbarimtPaymentCode, Decimal>([
    ['CASH', cash],
    ['PAYMENT_CARD', card],
    ['BANK_TRANSFER', transfer],
  ]);
  sums.set(VOUCHER_PAYMENT_CODE, (sums.get(VOUCHER_PAYMENT_CODE) ?? new Decimal(0)).plus(voucher));
  return [...sums]
    .filter(([, amount]) => amount.gt(0))
    .map(([code, amount]) => ({
      code,
      amount: amount.toFixed(2),
      ...(code === 'PAYMENT_CARD' && cardData ? { data: cardData } : {}),
    }));
}

function zeroes() {
  return {
    qty: new Decimal(0),
    total: new Decimal(0),
    vat: new Decimal(0),
    cityTax: new Decimal(0),
  };
}

function statusOf(status: EdgeReceiptStatus): EbarimtStatus {
  switch (status) {
    case 'PENDING':
    case 'SENDING':
      return 'PENDING';
    case 'DONE':
      return 'CONFIRMED';
    case 'ERROR':
      return 'ERROR';
    case 'INDETERMINATE':
      return 'INDETERMINATE';
    case 'ABANDONED':
      return 'NONE';
  }
}

/** Older queued corrections can still contain the sale's prior reporting month. */
export function issueReportMonth(
  lines: readonly EdgeReceiptLine[] | null,
  replacingIssued: boolean,
) {
  return replacingIssued ? undefined : lines?.[0]?.reportMonth;
}
