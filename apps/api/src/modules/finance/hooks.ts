import type { MoneyAccountKind } from '@tugeel/shared/finance';
import type { Tx } from '../../common/db/db.types';

/**
 * What finance tells others (ADR-0079 #8): a customer payment recorded by the accountant, by
 * value, inside the voucher's transaction after the ledger. Notifications binds the token so the
 * store's app shows «Төлбөр бүртгэгдлээ»; PaymentsService resolves it through ModuleRef
 * (`strict: false`) and does without it when nothing is bound. Finance never imports the listener.
 */
export interface PaymentRecordedNotice {
  paymentId: number;
  paymentNumber: string;
  customerId: number;
  /** Two decimals, as finance serialises money. */
  amount: string;
  paidOn: string;
  /** The cash box or the bank account it came into. */
  method: MoneyAccountKind;
  /** The invoices it settled, oldest due first, with the amount each took. */
  invoices: { invoiceId: number; number: string; amount: string }[];
}

export interface PaymentListener {
  /** One statement in the voucher's transaction; an error aborts it (never caught, 25P02). */
  onPaymentRecorded(tx: Tx, notice: PaymentRecordedNotice): Promise<void>;
}

export const PAYMENT_LISTENER = Symbol('PAYMENT_LISTENER');

/**
 * A voucher's text as the reports show it, by another module that wrote it (owner 2026-12-14):
 * pos binds it so a till's hand-in written before then reads like the new ones, «Пос1 - Үндсэн
 * заал - <cashier> тушаасан бэлэн мөнгө». The posted text stays as it is; the ledger reports
 * resolve the token through ModuleRef (`strict: false`) and show the stored text when nothing is
 * bound.
 */
export interface VoucherMemoLabels {
  /**
   * Each voucher's label in the order given (its stored text and who handed the money in), or
   * null to keep the stored text.
   */
  labels(
    vouchers: readonly { memo: string; counterparty: string | null }[],
  ): Promise<(string | null)[]>;
}

export const VOUCHER_MEMO_LABELS = Symbol('VOUCHER_MEMO_LABELS');
