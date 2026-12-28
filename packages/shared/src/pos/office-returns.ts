import { Decimal, type DecimalInput, roundHalfUp } from '../money';
import { type LoyaltyReturnSplit, loyaltyReturn } from './loyalty';
import { voucherSaleRefundable } from './vouchers';

// «Супермаркет → Супермаркетын буцаалт» (ADR-0350): a sale taken back at the office by the floor
// organiser, for cash from the store's cash box or for other goods; a sale sold on credit comes off
// its customer's debt instead (ADR-0364).

/**
 * CASH: the money is paid back from the cash box. EXCHANGE: other goods are given instead.
 * CREDIT (ADR-0364): a sale sold wholly on credit; the goods come back and the customer's debt is
 * lowered by their money, no money moves and no goods are given.
 */
export const OFFICE_RETURN_MODES = ['CASH', 'EXCHANGE', 'CREDIT'] as const;
export type OfficeReturnMode = (typeof OFFICE_RETURN_MODES)[number];

/** RETURNED: a sold line taken back. GIVEN: goods handed over in an exchange. */
export const OFFICE_RETURN_SIDES = ['RETURNED', 'GIVEN'] as const;
export type OfficeReturnSide = (typeof OFFICE_RETURN_SIDES)[number];

/**
 * What the original sale's e-Barimt receipt still needs. NONE: nothing (an exchange, or a sale
 * without a receipt in force). QUEUED (ADR-0417): a money return whose correction waits, because
 * the receipt it replaces is not settled yet. REQUESTED: its correction or cancellation stands on
 * the e-Barimt list for the store edge (`receipt_id`). DONE: the tax office took it. PENDING: a
 * return from before ADR-0417, whose receipt a person corrects by hand; never touched by itself.
 */
export const OFFICE_RETURN_RECEIPT_STATES = [
  'NONE',
  'PENDING',
  'DONE',
  'ERROR',
  'QUEUED',
  'REQUESTED',
] as const;
export type OfficeReturnReceiptState = (typeof OFFICE_RETURN_RECEIPT_STATES)[number];

/**
 * A return's receipt as its screen shows it. MANUAL: corrected by hand; WAITING: on its way;
 * ISSUED: the new receipt stands; CANCELLED: nothing was kept, the receipt was taken back; REPLACED:
 * a later return's receipt took this one's place; ERROR: refused, a person looks; CHECK: unanswered,
 * the accountant looks it up.
 */
export const OFFICE_RETURN_RECEIPT_VIEWS = [
  'MANUAL',
  'WAITING',
  'ISSUED',
  'CANCELLED',
  'REPLACED',
  'ERROR',
  'CHECK',
] as const;
export type OfficeReturnReceiptView = (typeof OFFICE_RETURN_RECEIPT_VIEWS)[number];

/**
 * What makes a sale's return more than money for goods (ADR-0417). CREDIT: a part of it on a
 * customer's debt; VOUCHER: a partner voucher paid a part; LOYALTY: a bonus card was on it; EXPIRY:
 * goods of an expiry offer were on it.
 */
export const OFFICE_RETURN_SALE_KINDS = ['CREDIT', 'VOUCHER', 'LOYALTY', 'EXPIRY'] as const;
export type OfficeReturnSaleKind = (typeof OFFICE_RETURN_SALE_KINDS)[number];

/**
 * Such a sale's goods are not exchanged for others: a debt, a voucher's part or points would turn
 * into goods. An expiry offer's goods may be.
 */
export function officeReturnMoneyOnly(kinds: readonly OfficeReturnSaleKind[]): boolean {
  return kinds.some((kind) => kind !== 'EXPIRY');
}

export const OFFICE_RETURN_LIMITS = {
  /** Owner 2026-12-12: seven days at the office (the tills keep their own window). */
  defaultWindowDays: 7,
  maxWindowDays: 365,
  maxLines: 200,
  maxNote: 300,
} as const;

/** The stock document and the number series: "PR-2026-000001". */
export const OFFICE_RETURN_DOC_TYPE = 'PR';

/**
 * The money of a part of a sold line: the whole rest of the line's money when the rest of its
 * quantity goes back, otherwise its share by quantity in whole MNT, never more than what is left.
 */
export function officeReturnAmount(input: {
  lineTotal: DecimalInput;
  lineQtyBase: DecimalInput;
  returnedBase: DecimalInput;
  refunded: DecimalInput;
  qtyBase: DecimalInput;
}): Decimal {
  const left = Decimal.max(new Decimal(input.lineTotal).minus(input.refunded), 0);
  const remaining = new Decimal(input.lineQtyBase).minus(input.returnedBase);
  const qty = new Decimal(input.qtyBase);
  if (qty.gte(remaining)) return left;
  const share = roundHalfUp(new Decimal(input.lineTotal).times(qty).div(input.lineQtyBase), 0);
  return Decimal.min(share, left);
}

/**
 * An exchange's difference: positive = the store pays the customer (the goods given are worth
 * less), negative = the customer pays the store.
 */
export function officeReturnDifference(returned: DecimalInput, given: DecimalInput): Decimal {
  return new Decimal(returned).minus(given);
}

/** What a sale was paid with beside money, as its return needs it. */
export interface OfficeReturnSaleParts {
  total: DecimalInput;
  credit: DecimalInput;
  voucher: DecimalInput;
  /** The bonus card's part; null when no card was on the sale. */
  loyalty: { earned: DecimalInput; spent: DecimalInput; earnBase: DecimalInput } | null;
}

/** What the sale's earlier returns, at the tills and at the office, already settled. */
export interface OfficeReturnEarlier {
  total: DecimalInput;
  credit: DecimalInput;
  givenBack: DecimalInput;
  clawedBack: DecimalInput;
  /** The lifetime spend already taken back. */
  spendBack: DecimalInput;
}

export interface OfficeReturnSettlement {
  /** Off the customer's debt. */
  credit: Decimal;
  /** Back onto the bonus card, as points. */
  points: Decimal;
  /** Out of the cash box. */
  money: Decimal;
  /** The card's other changes; null when no card was on the sale. */
  loyalty: LoyaltyReturnSplit | null;
  /** The most this return may give back, when a voucher paid a part; null without one. */
  refundable: Decimal | null;
}

/**
 * How a return's money is settled (ADR-0417), by the rules the tills had: off the sale's debt first
 * (ADR-0109 #6), then the spent points back onto the card (ADR-0112 #7), the rest in money. What a
 * partner voucher paid is never given back (ADR-0110 #4): `refundable` is the limit, checked by the
 * caller.
 */
export function officeReturnSettlement(input: {
  returned: DecimalInput;
  sale: OfficeReturnSaleParts;
  earlier: OfficeReturnEarlier;
}): OfficeReturnSettlement {
  const returned = new Decimal(input.returned);
  const { sale, earlier } = input;
  const creditLeft = Decimal.max(new Decimal(sale.credit).minus(earlier.credit), 0);
  const credit = Decimal.min(creditLeft, returned);
  const rest = returned.minus(credit);
  const loyalty = sale.loyalty
    ? loyaltyReturn({
        refund: rest,
        sale: sale.loyalty,
        previous: {
          givenBack: earlier.givenBack,
          clawedBack: earlier.clawedBack,
          money: earlier.spendBack,
        },
      })
    : null;
  return {
    credit,
    points: loyalty?.givenBack ?? new Decimal(0),
    money: loyalty?.money ?? rest,
    loyalty,
    refundable: new Decimal(sale.voucher).gt(0)
      ? voucherSaleRefundable({
          cashAndCardPaid: new Decimal(sale.total).minus(sale.voucher),
          refunded: earlier.total,
        })
      : null,
  };
}
