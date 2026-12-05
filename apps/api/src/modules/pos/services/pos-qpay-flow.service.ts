import { randomBytes, randomInt } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { POS_LIMITS, type QpayInvoiceCreateWire, type QpayInvoiceWire } from '@tugeel/shared/pos';
import { businessDateTime } from '@tugeel/shared/time';
import { AppError, invalid } from '../../../common/errors/app-error';
import { QpayError, QpayGateway } from '../../../integrations/qpay';
import type { EdgeNode } from './pos-edge-nodes.service';
import { PosPaymentTypesService } from './pos-payment-types.service';
import { PosQpayService, type QpayInvoiceRow } from './pos-qpay.service';
import { PosTillsService } from './pos-tills.service';

/** A callback token as this service draws it: 24 random bytes in base64url. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32}$/;
const MONEY = /^[0-9]{1,12}(\.[0-9]{1,2})?$/;
/** QPay's callback starts a payment check at most this often per invoice. */
const CALLBACK_CHECK_MS = 2_000;
/**
 * A claim to make an invoice older than this belongs to a request that died: longer than the
 * slowest create (refresh + token + invoice, twice after a 401: about 70 s, QPAY_TIMEOUTS).
 */
const MAKING_STALE_MS = 90_000;

/** The QPay failure as the till's code: off, away, or refused. */
function codeOf(error: QpayError): 'QPAY_DISABLED' | 'QPAY_UNAVAILABLE' | 'QPAY_REJECTED' {
  switch (error.code) {
    case 'NOT_CONFIGURED':
      return 'QPAY_DISABLED';
    case 'UNAVAILABLE':
      return 'QPAY_UNAVAILABLE';
    default:
      return 'QPAY_REJECTED';
  }
}

/**
 * QPay at the supermarket till (ADR-0290), on the centre: the edge has no QPay credentials, so a
 * till's invoice is made, checked and cancelled here. QPay is called only between transactions
 * (TX_GUARD). An invoice is PAID only when QPay's payment check shows PAID rows that make its
 * amount — never from QPay's callback, which only starts such a check, nor from anything a till
 * says. The kiosk polls its edge, the edge reads this database: QPay is never polled.
 */
@Injectable()
export class PosQpayFlowService {
  private readonly logger = new Logger(PosQpayFlowService.name);

  constructor(
    private readonly gateway: QpayGateway,
    private readonly invoices: PosQpayService,
    private readonly tills: PosTillsService,
    private readonly paymentTypes: PosPaymentTypesService,
  ) {}

  /** A till's invoice of `amount`; the same `clientId` answers the same invoice. */
  async create(node: EdgeNode, body: QpayInvoiceCreateWire): Promise<QpayInvoiceWire> {
    if (!this.gateway.enabled) throw new AppError('QPAY_DISABLED', 'QPay is not configured');
    const existing = await this.invoices.byClientId(node.id, body.clientId);
    if (existing) {
      if (existing.tillCode !== body.tillCode) throw this.unknown();
      // Only one request asks QPay for a row; a repeat while that one runs answers the row as it
      // stands (PENDING, no QR yet) and the kiosk polls until the QR comes.
      if (
        existing.status === 'PENDING' &&
        existing.qpayInvoiceId === null &&
        (await this.invoices.claimMaking(existing.id, MAKING_STALE_MS))
      ) {
        return this.invoices.toWire(await this.make(existing));
      }
      return this.invoices.toWire((await this.invoices.byId(existing.id)) ?? existing);
    }
    if (!MONEY.test(body.amount) || !new Decimal(body.amount).gt(0)) {
      throw invalid('amount', 'money', 'a positive amount, 2 decimals');
    }
    const till = await this.tills.activeByCode(node.id, body.tillCode);
    const types = await this.paymentTypes.byIds([body.paymentTypeId]);
    const type = types.get(body.paymentTypeId);
    if (!type || type.kind !== 'QPAY' || type.status !== 'ACTIVE') {
      throw invalid('paymentTypeId', 'qpay', 'an active QPay payment type');
    }
    if (till.paymentTypeIds.length > 0 && !till.paymentTypeIds.includes(type.id)) {
      throw invalid('paymentTypeId', 'offered', 'a payment type this till offers');
    }
    const amount = new Decimal(body.amount);
    const stamp = businessDateTime(new Date())
      .replace(/[^0-9]/g, '')
      .slice(2);
    const row = await this.invoices.insertPending({
      clientId: body.clientId,
      edgeNodeId: node.id,
      tillId: till.id,
      tillCode: till.code,
      paymentTypeId: type.id,
      cashierUserId: body.cashierUserId,
      amount,
      // ASCII letters and digits only (QPay): the till's id, the minute, and a random part.
      senderInvoiceNo: `BTO${till.id}T${stamp}${String(randomInt(0, 1_000_000)).padStart(6, '0')}`,
      callbackToken: randomBytes(24).toString('base64url'),
    });
    // A request that raced this one made the row: answer what it made.
    const made = row ?? (await this.invoices.byClientId(node.id, body.clientId));
    if (!made) throw this.unknown();
    if (!row) return this.invoices.toWire(made);
    return this.invoices.toWire(await this.make(made));
  }

  /** The till's PAID invoices no sale has used; no QPay call. */
  async unused(node: EdgeNode, tillCode: string): Promise<QpayInvoiceWire[]> {
    const rows = await this.invoices.unusedPaid(node.id, tillCode);
    return rows.map((row) => this.invoices.toWire(row));
  }

  /** The invoice as the centre keeps it; no QPay call. */
  async status(node: EdgeNode, clientId: string, tillCode?: string): Promise<QpayInvoiceWire> {
    return this.invoices.toWire(await this.find(node, clientId, tillCode));
  }

  /**
   * The cashier's «Шалгах»: one payment check now, unless one ran within the last few seconds
   * (then the invoice as it stands).
   */
  async check(node: EdgeNode, clientId: string, tillCode?: string): Promise<QpayInvoiceWire> {
    const row = await this.find(node, clientId, tillCode);
    if (row.status === 'PAID' || row.qpayInvoiceId === null) return this.invoices.toWire(row);
    if (!this.gateway.enabled) throw new AppError('QPAY_DISABLED', 'QPay is not configured');
    if (!(await this.invoices.claimCheckSlot(row.id, POS_LIMITS.qpayCheckThrottleMs))) {
      return this.invoices.toWire(row);
    }
    return this.invoices.toWire(await this.runCheck(row));
  }

  /**
   * The cashier's «Цуцлах»: a PENDING invoice is checked once more, then cancelled at QPay and
   * here. A paid one cannot be cancelled (the sale completes, or QPay's portal refunds it).
   */
  async cancel(node: EdgeNode, clientId: string, tillCode?: string): Promise<QpayInvoiceWire> {
    let row = await this.find(node, clientId, tillCode);
    if (row.status === 'PAID') throw this.alreadyPaid(row);
    if (row.status === 'CANCELLED') return this.invoices.toWire(row);
    if (row.qpayInvoiceId === null) {
      return this.invoices.toWire(await this.invoices.markCancelled(row.id));
    }
    if (!this.gateway.enabled) throw new AppError('QPAY_DISABLED', 'QPay is not configured');
    if (await this.invoices.claimCheckSlot(row.id, 0)) row = await this.runCheck(row);
    if (row.status === 'PAID') throw this.alreadyPaid(row);
    try {
      await this.gateway.client().cancelInvoice(row.qpayInvoiceId ?? '');
    } catch (error) {
      if (!(error instanceof QpayError)) throw error;
      // An invoice QPay no longer knows (or already closed) cannot be paid either.
      if (error.code !== 'REJECTED') {
        throw new AppError(codeOf(error), `QPay cancel failed: ${error.code}`, {
          code: error.code,
        });
      }
      // QPay refused: the invoice may have been paid since the check above. One more check
      // decides; an unpaid one is closed here (a later payment still turns it PAID through the
      // callback, and the till lists it among the paid invoices no sale has used).
      row = await this.runCheck(row);
      if (row.status === 'PAID') throw this.alreadyPaid(row);
    }
    return this.invoices.toWire(await this.invoices.markCancelled(row.id));
  }

  /**
   * QPay's callback for the invoice of `token`: 'SUCCESS' at once, and a payment check started in
   * the background (never awaited by QPay). Null for a token no invoice has.
   */
  async onCallback(token: string): Promise<'SUCCESS' | null> {
    if (!TOKEN_PATTERN.test(token)) return null;
    const row = await this.invoices.byToken(token);
    if (!row) return null;
    if (
      this.gateway.enabled &&
      row.qpayInvoiceId !== null &&
      (row.status === 'PENDING' || row.status === 'CANCELLED') &&
      (await this.invoices.claimCheckSlot(row.id, CALLBACK_CHECK_MS))
    ) {
      void this.runCheck(row).catch((error: unknown) => {
        const code = error instanceof QpayError ? error.code : 'ERROR';
        this.logger.warn(`QPay check after a callback failed (invoice ${row.id}): ${code}`);
      });
    }
    return 'SUCCESS';
  }

  /** QPay is asked to make the invoice; its answer (or its refusal) is kept. */
  private async make(row: QpayInvoiceRow): Promise<QpayInvoiceRow> {
    const callbackBase = this.gateway.callbackBaseUrl;
    if (!this.gateway.enabled || !callbackBase) {
      throw new AppError('QPAY_DISABLED', 'QPay is not configured');
    }
    const amount = row.amount.toFixed(2);
    try {
      const made = await this.gateway.client().createInvoice({
        senderInvoiceNo: row.senderInvoiceNo,
        amount,
        description: `Bto till ${row.tillId} ${amount}`,
        branchCode: `BTO${row.tillId}`,
        callbackUrl: `${callbackBase}/api/v1/pos/qpay/callback/${row.callbackToken}`,
      });
      const kept = await this.invoices.markCreated(row.id, made);
      if (kept) return kept;
      // The row moved on while QPay answered (cancelled): the invoice it made is not shown to
      // anyone, so it is cancelled at QPay too.
      await this.gateway
        .client()
        .cancelInvoice(made.invoiceId)
        .catch((error: unknown) => {
          const code = error instanceof QpayError ? error.code : 'ERROR';
          this.logger.warn(`QPay invoice not kept could not be cancelled (row ${row.id}): ${code}`);
        });
      return (await this.invoices.byId(row.id)) ?? row;
    } catch (error) {
      if (!(error instanceof QpayError)) throw error;
      const code = codeOf(error);
      await this.invoices.markFailed(row.id, error.code);
      throw new AppError(code, `QPay did not make the invoice: ${error.code}`, {
        code: error.code,
      });
    }
  }

  /**
   * One payment check: PAID when QPay's PAID rows make the invoice's amount; NEW, PARTIAL or a
   * shortfall leave it as it is.
   */
  private async runCheck(row: QpayInvoiceRow): Promise<QpayInvoiceRow> {
    if (row.qpayInvoiceId === null) return row;
    const invoiceId = row.qpayInvoiceId;
    const answer = await this.gateway
      .client()
      .checkPayment(invoiceId)
      .catch((error: unknown) => {
        if (!(error instanceof QpayError)) throw error;
        throw new AppError(codeOf(error), `QPay check failed: ${error.code}`, {
          code: error.code,
        });
      });
    const paid = answer.rows.filter((payment) => payment.status === 'PAID');
    const total = paid.reduce((sum, payment) => sum.plus(payment.amount), new Decimal(0));
    if (paid.length === 0 || total.lt(row.amount)) return (await this.invoices.byId(row.id)) ?? row;
    return this.invoices.markPaid(
      row.id,
      total,
      paid.map((payment) => payment.paymentId),
    );
  }

  private async find(node: EdgeNode, clientId: string, tillCode?: string): Promise<QpayInvoiceRow> {
    const row = await this.invoices.byClientId(node.id, clientId);
    if (!row || (tillCode !== undefined && row.tillCode !== tillCode)) throw this.unknown();
    return row;
  }

  private unknown(): AppError {
    return new AppError('NOT_FOUND', 'no such QPay invoice of this edge');
  }

  private alreadyPaid(row: QpayInvoiceRow): AppError {
    return new AppError('POS_QPAY_ALREADY_PAID', 'a paid QPay invoice is not cancelled', {
      qpayClientId: row.clientId,
    });
  }
}
