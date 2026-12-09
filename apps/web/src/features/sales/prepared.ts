import { invoicePartsFor } from '@tugeel/shared/finance';
import { Decimal } from '@tugeel/shared/money';
import type { SalesOrder, SalesOrderLine } from './api';

/**
 * A line at the quantity prepared for it (owner 2026-12-09: a sales document reads the product,
 * the price, the prepared quantity and the amount of that quantity). The prepared quantity is the
 * picked count (what left, for a line sold before the counts were kept), in base units, priced the
 * way the sale's invoice prices it (`invoicePartsFor`, the rule the api's reprint and the sale
 * share). The line itself when nothing is prepared for it yet, when it has no prices, or when the
 * prepared quantity is the ordered one; `null` when its prepared quantity is zero: the sale leaves
 * that line out.
 */
export function lineAtPrepared(line: SalesOrderLine): SalesOrderLine | null {
  const counted = line.qtyPicked ?? line.qtyDelivered;
  if (counted === null || line.total === null) return line;
  const prepared = new Decimal(counted);
  if (prepared.eq(line.qtyBase)) return line;
  if (prepared.lte(0)) return null;
  const parts = invoicePartsFor(prepared, line.parts, {
    productUnitId: line.productUnitId,
    uomName: line.baseUnitName,
  });
  if (parts.length === 0) return line;
  const sum = (pick: (part: (typeof parts)[number]) => Decimal) =>
    parts.reduce((total, part) => total.plus(pick(part)), new Decimal(0)).toFixed(2);
  const places = line.expiryBarcode ? 2 : 0;
  return {
    ...line,
    qty: prepared.toString(),
    unitName: line.baseUnitName,
    factorSnapshot: '1',
    qtyBase: prepared.toString(),
    subtotal: sum((part) => part.subtotal),
    discountAmount: sum((part) => part.discountAmount),
    total: sum((part) => part.total),
    freeQtyBase: null,
    parts: parts.map((part) => ({
      productUnitId: part.productUnitId,
      uomName: part.uomName,
      basis: part.basis as SalesOrderLine['parts'][number]['basis'],
      qty: part.qty.toString(),
      factorSnapshot: part.factorSnapshot.toString(),
      qtyBase: part.qtyBase.toString(),
      listPrice: part.listPrice.toFixed(places),
      unitPrice: part.unitPrice.toFixed(places),
      subtotal: part.subtotal.toFixed(0),
      discountAmount: part.discountAmount.toFixed(0),
      total: part.total.toFixed(0),
      applied: [],
    })),
  };
}

/**
 * An order as its sale is: every line at its prepared quantity, a line with nothing prepared left
 * out, the header's sums moved by what the lines changed. The order itself when no line differs.
 */
export function atPrepared(order: SalesOrder): SalesOrder {
  if (order.total === null) return order;
  let changed = false;
  let subtotal = new Decimal(order.subtotal ?? '0');
  let discountTotal = new Decimal(order.discountTotal ?? '0');
  let total = new Decimal(order.total);
  const lines = order.lines.flatMap((line) => {
    const next = lineAtPrepared(line);
    if (next === line) return [line];
    changed = true;
    subtotal = subtotal.minus(line.subtotal ?? '0').plus(next?.subtotal ?? '0');
    discountTotal = discountTotal
      .minus(line.discountAmount ?? '0')
      .plus(next?.discountAmount ?? '0');
    total = total.minus(line.total ?? '0').plus(next?.total ?? '0');
    return next ? [next] : [];
  });
  if (!changed) return order;
  return {
    ...order,
    lines,
    subtotal: subtotal.toFixed(2),
    discountTotal: discountTotal.toFixed(2),
    total: total.toFixed(2),
  };
}
