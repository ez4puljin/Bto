import { Decimal } from '@tugeel/shared/money';
import type { SupplierReturnLine } from './supplier-returns-api';

export interface PrintedLine {
  key: string;
  productSku: string;
  productName: string;
  unitName: string;
  qty: string;
  unitPrice: string | null;
  amount: string | null;
}

/**
 * The printed lines: lines of the same product, unit and unit price (from different locations)
 * become one, quantities and amounts summed; a different price stays its own line.
 */
export function mergePrintedLines(lines: readonly SupplierReturnLine[]): PrintedLine[] {
  const merged = new Map<string, PrintedLine>();
  for (const line of lines) {
    const price = line.unitPrice === null ? null : new Decimal(line.unitPrice).toFixed(4);
    const key = `${line.productUnitId}|${price ?? '-'}`;
    const seen = merged.get(key);
    if (!seen) {
      merged.set(key, {
        key,
        productSku: line.productSku,
        productName: line.productName,
        unitName: line.unitName,
        qty: line.enteredQty,
        unitPrice: line.unitPrice,
        amount: line.amount,
      });
      continue;
    }
    seen.qty = new Decimal(seen.qty).plus(line.enteredQty).toString();
    seen.amount =
      seen.amount === null || line.amount === null
        ? (seen.amount ?? line.amount)
        : new Decimal(seen.amount).plus(line.amount).toString();
  }
  return [...merged.values()];
}
