import { Decimal } from '@tugeel/shared/money';
import { addDays } from '@tugeel/shared/time';
import type { MovementDocType } from '../api/stock';

// «Үлдэгдэл» on the phone: the periods of «Хөдөлгөөн», its document chips and how a quantity reads.

export const PERIODS = ['TODAY', 'WEEK', 'MONTH'] as const;
export type Period = (typeof PERIODS)[number];

/** The business days a period covers, counted back from the server's today (both inclusive). */
export function periodRange(period: Period, today: string): { from: string; to: string } {
  const back = period === 'TODAY' ? 0 : period === 'WEEK' ? 6 : 29;
  return { from: addDays(today, -back), to: today };
}

/** The documents a seller's location sees: sales, receipts, transfers, issues, corrections. */
export const DOC_CHIPS: readonly MovementDocType[] = ['POS', 'GR', 'TR', 'GI', 'CV', 'ADJ', 'ST'];

/** «+24», «−6», «0»: a movement in base units, the sign always shown. */
export function signedQty(value: string): { text: string; sign: -1 | 0 | 1 } {
  const qty = new Decimal(value);
  const shown = qty.abs().toFixed();
  if (qty.gt(0)) return { text: `+${shown}`, sign: 1 };
  if (qty.lt(0)) return { text: `−${shown}`, sign: -1 };
  return { text: '0', sign: 0 };
}

/**
 * A balance in boxes and pieces when the product has a box («3 хайрцаг 6»): the whole boxes and
 * what is left over; null without a box, under one box, or for a quantity that is not positive.
 */
export function boxesOf(
  onHand: string,
  boxFactor: string | null | undefined,
): { boxes: string; rest: string } | null {
  if (!boxFactor) return null;
  const factor = new Decimal(boxFactor);
  const qty = new Decimal(onHand);
  if (factor.lte(1) || qty.lt(factor)) return null;
  const boxes = qty.div(factor).floor();
  return { boxes: boxes.toFixed(), rest: qty.minus(boxes.times(factor)).toFixed() };
}
