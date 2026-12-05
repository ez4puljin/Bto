import { Inject, Injectable } from '@nestjs/common';
import { isErrorCode } from '@tugeel/shared';
import { Decimal } from '@tugeel/shared/money';
import type { EdgeCashier, EdgeQpayInvoice, EdgeQpayInvoiceRequest } from '@tugeel/shared/pos';
import { eq } from 'drizzle-orm';
import { AppError, invalid, type ProblemParams } from '../../common/errors/app-error';
import { EDGE_DB, type EdgeDb, type EdgeTx } from '../db/edge-db';
import { edgeQpayUses } from '../db/schema';
import { CentralClient, CentralError } from './central.client';
import { EdgeShiftsService } from './shifts.service';
import { SnapshotStore, tillPaymentTypesOf } from './snapshot.store';

/** Codes the centre answers that the kiosk is told as they are; anything else is «offline». */
const RELAYED = new Set<string>([
  'VALIDATION_FAILED',
  'NOT_FOUND',
  'QPAY_DISABLED',
  'QPAY_UNAVAILABLE',
  'QPAY_REJECTED',
  'POS_QPAY_NOT_PAID',
  'POS_QPAY_INVOICE_USED',
  'POS_QPAY_AMOUNT_MISMATCH',
  'POS_QPAY_ALREADY_PAID',
  'POS_QPAY_STATE',
  'POS_TILL_INACTIVE',
]);

function paramsOf(params: Record<string, unknown> | null): ProblemParams | undefined {
  if (!params) return undefined;
  const kept: ProblemParams = {};
  for (const [key, value] of Object.entries(params)) {
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      kept[key] = value;
    }
  }
  return kept;
}

/**
 * QPay at the till (ADR-0290), the edge's part: the edge has no QPay credentials, so it relays the
 * kiosk's requests to the centre, online only (QPay needs the internet anyway). Before a sale it
 * asks the centre that the invoice a QPay part names is PAID, of exactly the part's amount, and
 * used by no other sale; inside the sale's transaction it claims the invoice for that sale on this
 * edge. No edge transaction is open while the centre is asked.
 */
@Injectable()
export class QpayRelayService {
  constructor(
    @Inject(EDGE_DB) private readonly db: EdgeDb,
    private readonly central: CentralClient,
    private readonly shifts: EdgeShiftsService,
    private readonly store: SnapshotStore,
  ) {}

  async create(
    tillCode: string,
    cashier: EdgeCashier,
    request: EdgeQpayInvoiceRequest,
  ): Promise<EdgeQpayInvoice> {
    if (!(await this.shifts.current(tillCode))) {
      throw new AppError('POS_SHIFT_STATE_INVALID', `till ${tillCode} has no open shift`, {
        tillCode,
      });
    }
    const type = tillPaymentTypesOf(this.store.get(), tillCode).find(
      (entry) => entry.id === request.paymentTypeId,
    );
    if (!type?.qpay) throw invalid('paymentTypeId', 'qpay', 'a QPay type of the till');
    const amount = new Decimal(request.amount);
    if (!amount.isFinite() || !amount.gt(0) || amount.decimalPlaces() > 2) {
      throw invalid('amount', 'positive', 'a positive amount');
    }
    return this.relay(
      this.central.qpayCreate({
        clientId: request.clientId,
        tillCode,
        paymentTypeId: type.id,
        cashierUserId: cashier.userId,
        amount: amount.toFixed(2),
      }),
    );
  }

  status(tillCode: string, clientId: string): Promise<EdgeQpayInvoice> {
    return this.relay(this.central.qpayStatus(clientId, tillCode));
  }

  /** The till's PAID invoices no sale has used. */
  async unused(tillCode: string): Promise<EdgeQpayInvoice[]> {
    try {
      return await this.central.qpayUnused(tillCode);
    } catch (error) {
      if (!(error instanceof CentralError)) throw error;
      throw new AppError('POS_QPAY_OFFLINE', 'the centre could not be asked about QPay', {
        status: error.status,
      });
    }
  }

  check(tillCode: string, clientId: string): Promise<EdgeQpayInvoice> {
    return this.relay(this.central.qpayCheck(clientId, tillCode));
  }

  cancel(tillCode: string, clientId: string): Promise<EdgeQpayInvoice> {
    return this.relay(this.central.qpayCancel(clientId, tillCode));
  }

  /** Before the sale's transaction: the centre says the invoice pays this part, once. */
  async assertUsable(
    tillCode: string,
    saleClientId: string,
    qpayClientId: string,
    amount: Decimal,
  ): Promise<void> {
    const invoice = await this.status(tillCode, qpayClientId);
    if (invoice.status !== 'PAID') {
      throw new AppError('POS_QPAY_NOT_PAID', `QPay invoice ${qpayClientId} is ${invoice.status}`, {
        qpayClientId,
      });
    }
    if (!new Decimal(invoice.amount).eq(amount)) {
      throw new AppError('POS_QPAY_AMOUNT_MISMATCH', 'the QPay invoice is of another amount', {
        qpayClientId,
        amount: invoice.amount,
      });
    }
    if (invoice.usedBySaleClientId !== null && invoice.usedBySaleClientId !== saleClientId) {
      throw this.used(qpayClientId);
    }
  }

  /** In the sale's transaction: no other sale of this edge has used the invoice. */
  async claimInTx(
    tx: EdgeTx,
    tillCode: string,
    saleClientId: string,
    qpayClientId: string,
    amount: Decimal,
  ): Promise<void> {
    await tx
      .insert(edgeQpayUses)
      .values({ qpayClientId, saleClientId, tillCode, amount })
      .onConflictDoNothing({ target: edgeQpayUses.qpayClientId });
    const [row] = await tx
      .select({ saleClientId: edgeQpayUses.saleClientId })
      .from(edgeQpayUses)
      .where(eq(edgeQpayUses.qpayClientId, qpayClientId));
    if (row?.saleClientId !== saleClientId) throw this.used(qpayClientId);
  }

  private used(qpayClientId: string): AppError {
    return new AppError('POS_QPAY_INVOICE_USED', 'the QPay invoice paid another sale', {
      qpayClientId,
    });
  }

  private async relay(call: Promise<EdgeQpayInvoice>): Promise<EdgeQpayInvoice> {
    try {
      return await call;
    } catch (error) {
      if (!(error instanceof CentralError)) throw error;
      if (
        error.status !== null &&
        error.code &&
        isErrorCode(error.code) &&
        RELAYED.has(error.code)
      ) {
        throw new AppError(error.code, error.message, paramsOf(error.params));
      }
      throw new AppError('POS_QPAY_OFFLINE', 'the centre could not be asked about QPay', {
        status: error.status,
      });
    }
  }
}
