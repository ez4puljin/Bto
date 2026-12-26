import { Decimal } from '@tugeel/shared/money';
import type { BatchProduct } from './batches-api';

// The counts typed in «Бараа засах» (owner 2026-12-07, 2026-12-26), apart from the window.

const ZERO = new Decimal(0);

/** A count somebody touched; `before`: what stood in the field when «Хасах» made it 0. */
export interface TypedCount {
  text: string;
  before?: string;
}

/** A product's row: the shares still to confirm and the one count typed for all of them. */
export interface CountRow {
  product: BatchProduct;
  /** In the batch's order: a shortage comes off the last orders first. */
  open: BatchProduct['shares'];
  /** What the field shows. */
  text: string;
  /** What it says; null while that is no count. */
  total: Decimal | null;
  /** Each open share's part of it; null while there is no count. */
  parts: Decimal[] | null;
}

export function parseCount(text: string | undefined): Decimal | null {
  try {
    // Commas and spaces only group thousands («1,200» is 1200); the decimal point is «.».
    const parsed = new Decimal((text ?? '').replace(/[,\s]/g, ''));
    return parsed.isNeg() || !parsed.isFinite() ? null : parsed;
  } catch {
    return null;
  }
}

/** The count spread over the shares in order: each up to its ordered quantity, the rest to the last. */
export function splitTotal(total: Decimal, caps: readonly Decimal[]): Decimal[] {
  let left = total;
  const result = caps.map((cap) => {
    const part = Decimal.max(ZERO, Decimal.min(cap, left));
    left = left.minus(part);
    return part;
  });
  if (left.gt(0) && result.length > 0) {
    result[result.length - 1] = (result.at(-1) ?? ZERO).plus(left);
  }
  return result;
}

const sum = (values: readonly string[]) => values.reduce((total, value) => total.plus(value), ZERO);

/** What a row starts with: the ordered count, or the one confirmed before the part was reopened. */
const startOf = (open: CountRow['open']) =>
  // Plain digits in the field: a grouped «1,200» was read back as 1.2 (owner 2026-12-07).
  sum(open.map((share) => share.qtyPickedBefore ?? share.qtyBase)).toFixed();

const orderedOf = (open: CountRow['open']) => sum(open.map((share) => share.qtyBase));

export function countRow(
  product: BatchProduct,
  rankOf: (orderId: number) => number,
  typed: TypedCount | undefined,
): CountRow {
  const open = product.shares
    .filter((share) => share.qtyPicked === null)
    .sort((a, b) => rankOf(a.orderId) - rankOf(b.orderId));
  const text = typed?.text ?? startOf(open);
  const total = parseCount(text);
  const caps = open.map((share) => new Decimal(share.qtyBase));
  return { product, open, text, total, parts: total === null ? null : splitTotal(total, caps) };
}

/** Nothing of the product goes: «Хасах» was pressed, or 0 typed. */
export const isTakenOff = (row: CountRow) =>
  row.open.length > 0 && row.total !== null && row.total.isZero();

/** «Хасах», and pressed again the count it took away: never a 0, whatever stood there first. */
export function toggledCount(row: CountRow, typed: TypedCount | undefined): TypedCount {
  if (!isTakenOff(row)) return { text: '0', before: row.text };
  const kept = [typed?.before, startOf(row.open)].find((text) => parseCount(text)?.gt(0));
  return { text: kept ?? orderedOf(row.open).toFixed() };
}

/** What «Батлах» is about to confirm: the products taken off and those with another count. */
export function countSummary(rows: readonly CountRow[]) {
  const off = rows.filter(isTakenOff).length;
  const changed = rows.filter(
    (row) => row.open.length > 0 && !isTakenOff(row) && !row.total?.eq(orderedOf(row.open)),
  ).length;
  return { products: rows.length, off, changed };
}
