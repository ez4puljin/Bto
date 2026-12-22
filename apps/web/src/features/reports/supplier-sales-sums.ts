import { Decimal } from '@tugeel/shared/money';

export interface ProductSum {
  productId: number;
  sku: string;
  name: string;
  unit: string | null;
  /** Base units. */
  qty: string;
  /** Null when any of the rows has no amount: a part would read as the whole. */
  amount: string | null;
  /** The amount over the count; null without an amount or a count. */
  avgPrice: string | null;
}

type Row = Omit<ProductSum, 'avgPrice'>;

/**
 * Rows into one per product, by name (owner 2026-12-22 «Барааны болгоны нийлбэр тоо»): Milko's rep
 * enters a product once, with its whole count, into Milko's own ERP.
 */
export function sumByProduct(rows: readonly Row[]): ProductSum[] {
  const sums = new Map<
    number,
    Omit<Row, 'qty' | 'amount'> & { qty: Decimal; amount: Decimal | null }
  >();
  for (const { productId, sku, name, unit, qty, amount } of rows) {
    const sum = sums.get(productId);
    if (!sum) {
      sums.set(productId, {
        productId,
        sku,
        name,
        unit,
        qty: new Decimal(qty),
        amount: amount === null ? null : new Decimal(amount),
      });
      continue;
    }
    sum.qty = sum.qty.plus(qty);
    sum.amount = sum.amount === null || amount === null ? null : sum.amount.plus(amount);
  }
  return [...sums.values()]
    .sort((a, b) => a.name.localeCompare(b.name, 'mn') || a.productId - b.productId)
    .map((sum) => ({
      ...sum,
      qty: sum.qty.toFixed(3),
      amount: sum.amount?.toFixed(2) ?? null,
      avgPrice: sum.amount === null || sum.qty.isZero() ? null : sum.amount.div(sum.qty).toFixed(2),
    }));
}
