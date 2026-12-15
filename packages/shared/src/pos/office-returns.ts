import { Decimal, type DecimalInput, roundHalfUp } from '../money';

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
 * What the original sale's e-Barimt receipt still needs: NONE (an exchange, or a sale without a
 * receipt in force), PENDING (a cash return of a sale with a receipt: it is cancelled, and replaced
 * by one for the goods kept), DONE, ERROR.
 */
export const OFFICE_RETURN_RECEIPT_STATES = ['NONE', 'PENDING', 'DONE', 'ERROR'] as const;
export type OfficeReturnReceiptState = (typeof OFFICE_RETURN_RECEIPT_STATES)[number];

/**
 * Why a sale cannot be taken back at the office (it goes to its till instead). CREDIT: a sale sold
 * partly on credit (one sold wholly on credit is returned in mode CREDIT, ADR-0364).
 */
export const OFFICE_RETURN_BLOCKS = ['CREDIT', 'VOUCHER', 'LOYALTY', 'EXPIRY'] as const;
export type OfficeReturnBlock = (typeof OFFICE_RETURN_BLOCKS)[number];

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
