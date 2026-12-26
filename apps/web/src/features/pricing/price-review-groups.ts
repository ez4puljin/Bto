import { type components } from '@tugeel/api-client';
import { Decimal } from '@tugeel/shared/money';

export type ReviewItem = components['schemas']['PriceReviewItem'];

/** The newest or oldest receipt first, or by how far today's price stands above the receipt's. */
export const REVIEW_SORTS = ['newest', 'oldest', 'markup_desc', 'markup_asc'] as const;
export type ReviewSort = (typeof REVIEW_SORTS)[number];
export const byMarkup = (sort: ReviewSort) => sort === 'markup_desc' || sort === 'markup_asc';

/** The prices of one receipt that wait for a person; receiptId null: they came without one. */
export interface ReviewGroup {
  key: string;
  receiptId: number | null;
  receiptNumber: string | null;
  receiptDate: string | null;
  supplierName: string | null;
  warehouses: readonly string[];
  receivers: readonly string[];
  rows: ReviewItem[];
  /** The rows with the smallest and the largest markup; null when no row's is known. */
  lowest: ReviewItem | null;
  highest: ReviewItem | null;
}

/** Today's price over the receipt's, as a ratio: it orders markups without rounding them. */
function markupRatio(row: ReviewItem): Decimal | null {
  if (row.purchasePrice === null || row.currentPrice === null) return null;
  const cost = new Decimal(row.purchasePrice);
  return cost.gt(0) ? new Decimal(row.currentPrice).div(cost) : null;
}

/** The rows in the asked order; rows whose markup is not known stand last in either direction. */
export function sortReviews(rows: readonly ReviewItem[], sort: ReviewSort): ReviewItem[] {
  if (!byMarkup(sort)) {
    const way = sort === 'oldest' ? 1 : -1;
    return [...rows].sort((a, b) => way * (a.eventId - b.eventId));
  }
  const way = sort === 'markup_asc' ? 1 : -1;
  const ratios = new Map(rows.map((row) => [row.eventId, markupRatio(row)]));
  return [...rows].sort((a, b) => {
    const left = ratios.get(a.eventId) ?? null;
    const right = ratios.get(b.eventId) ?? null;
    if (left === null || right === null) {
      return left === right ? b.eventId - a.eventId : left === null ? 1 : -1;
    }
    return way * left.comparedTo(right) || b.eventId - a.eventId;
  });
}

/**
 * The rows under their receipts, both in the asked order: by markup a receipt stands where its
 * highest (descending) or lowest (ascending) product does.
 */
export function groupReviews(rows: readonly ReviewItem[], sort: ReviewSort): ReviewGroup[] {
  const groups = new Map<string, ReviewGroup>();
  for (const row of sortReviews(rows, sort)) {
    const key = row.receiptId === null ? 'none' : String(row.receiptId);
    const group = groups.get(key);
    if (group) {
      group.rows.push(row);
      continue;
    }
    groups.set(key, {
      key,
      receiptId: row.receiptId,
      receiptNumber: row.receiptNumber,
      receiptDate: row.receiptDate,
      supplierName: row.receiptId === null ? null : row.supplierName,
      warehouses: row.receiptWarehouses,
      receivers: row.receivers,
      rows: [row],
      lowest: null,
      highest: null,
    });
  }
  for (const group of groups.values()) {
    const known = sortReviews(group.rows, 'markup_asc').filter((row) => markupRatio(row) !== null);
    group.lowest = known[0] ?? null;
    group.highest = known.at(-1) ?? null;
  }
  return [...groups.values()];
}
