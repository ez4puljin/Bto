import { addMonths } from '../time';

// «Агуулах → Агуулахын буцаалт» (ADR-0351): a wholesale customer's goods taken back against the
// sale they were sold on. The accountant records one return for the sale, whatever warehouses its
// goods left from; each warehouse's keeper closes their own part: confirms what arrived (the goods
// go into that warehouse's stock at once) or marks it «Ирээгүй». Once every part is closed the
// customer's receivable falls once, by all that was received. No money account is ever touched.

/**
 * PENDING: recorded, no keeper has answered. PARTIAL: some warehouses closed their part, others
 * still wait. CONFIRMED: every part closed and something arrived: the receivable fell. NOT_ARRIVED:
 * every part closed and nothing arrived. CANCELLED: dropped by the accountant before any answer.
 */
export const CUSTOMER_RETURN_STATUSES = [
  'PENDING',
  'PARTIAL',
  'CONFIRMED',
  'NOT_ARRIVED',
  'CANCELLED',
] as const;
export type CustomerReturnStatus = (typeof CUSTOMER_RETURN_STATUSES)[number];

/** One warehouse's part of a return: waiting, received (stock in), or nothing came. */
export const CUSTOMER_RETURN_PART_STATUSES = ['PENDING', 'CONFIRMED', 'NOT_ARRIVED'] as const;
export type CustomerReturnPartStatus = (typeof CUSTOMER_RETURN_PART_STATUSES)[number];

/**
 * The list's filter. WAITING: what still waits for the reader — for a keeper, returns whose part
 * in their own warehouses is not closed; for the accountant, every PENDING or PARTIAL return.
 */
export const CUSTOMER_RETURN_FILTERS = [
  'WAITING',
  'PARTIAL',
  'CONFIRMED',
  'NOT_ARRIVED',
  'CANCELLED',
  'ALL',
] as const;
export type CustomerReturnFilter = (typeof CUSTOMER_RETURN_FILTERS)[number];

/**
 * Why a sale cannot be returned here: WINDOW (sold more than a month ago), EBARIMT (it has an
 * e-Barimt receipt; such sales are not returned in the first version, owner 2026-12-13), VOID.
 */
export const CUSTOMER_RETURN_BLOCKS = ['WINDOW', 'EBARIMT', 'VOID'] as const;
export type CustomerReturnBlock = (typeof CUSTOMER_RETURN_BLOCKS)[number];

export const CUSTOMER_RETURN_LIMITS = {
  /** Owner 2026-12-13: a sale is returned within one month of its date. */
  windowMonths: 1,
  maxLines: 200,
  maxReason: 500,
} as const;

/** The last business date a sale of `saleDate` may still be put on a return. */
export function customerReturnDeadline(saleDate: string): string {
  return addMonths(saleDate, CUSTOMER_RETURN_LIMITS.windowMonths);
}

/** True while a sale of `saleDate` is inside the return window on `today` (business dates). */
export function customerReturnInWindow(saleDate: string, today: string): boolean {
  return today <= customerReturnDeadline(saleDate);
}
