import { Decimal } from '@tugeel/shared/money';
import {
  type EdgeShiftSummary,
  type PaymentHandover,
  type SnapshotPaymentType,
  handoverReference,
} from '@tugeel/shared/pos';

/** What the closing slip prints besides the edge's Z: the notes counted and the till's types. */
export interface ShiftClosePrint {
  summary: EdgeShiftSummary;
  tillCode: string;
  tillName: string;
  /** The business day the shift belongs to (the transfer's description names it). */
  day: string;
  paymentTypes: readonly SnapshotPaymentType[];
  /** The banknotes the cashier counted, as entered; empty when not known (a reprint elsewhere). */
  counts: readonly { note: number; count: number }[];
  /** The cashier's note on the close. */
  note: string | null;
}

/** A TRANSFER type's money of the shift and where the cashier hands it on. */
export interface ShiftTransfer {
  name: string;
  amount: string;
  handover: PaymentHandover | null;
  reference: string | null;
}

/**
 * The money the shift took by bank transfer, by payment type (owner 2026-12-04): the cashier took
 * it into their own account and hands it on to the account the admin named for the type.
 */
export function transfersOf(input: {
  summary: EdgeShiftSummary;
  tillCode: string;
  day: string;
  paymentTypes: readonly SnapshotPaymentType[];
}): ShiftTransfer[] {
  const { summary } = input;
  return (summary.payments ?? [])
    .filter((payment) => payment.kind === 'TRANSFER' && new Decimal(payment.net).gt(0))
    .map((payment) => {
      const type = input.paymentTypes.find((entry) => entry.id === payment.paymentTypeId);
      const handover = type?.handover ?? null;
      return {
        name: payment.name,
        amount: payment.net,
        handover,
        reference: handover
          ? handoverReference(handover.reference, {
              till: input.tillCode,
              day: input.day,
              cashier: summary.cashierName,
              shift: summary.number,
            })
          : null,
      };
    });
}
