import { invoicePartsFor } from '@tugeel/shared/finance';
import { Decimal } from '@tugeel/shared/money';
import type { OrderDetail, OrderLine } from './sales-order-query.service';

/**
 * An order as its sales document is printed again (ADR-0313): every line at the quantity prepared
 * for it now (the picked count; what left, for a line sold before the counts were kept), in base
 * units, priced the way the sale's invoice prices a delivered quantity (`invoicePartsFor`, the
 * frozen parts packs first, the rest per base unit). A line nothing was prepared for is left out;
 * the header's sums are those of the lines kept. Nothing is stored: the order itself is unchanged.
 */
export function reprintOf(
  order: OrderDetail,
  baseUnitIds: ReadonlyMap<number, number>,
): OrderDetail {
  const zero = new Decimal(0);
  const lines: OrderLine[] = order.lines.flatMap((line) => {
    const prepared = line.qtyPicked ?? line.qtyDelivered ?? zero;
    if (prepared.lte(0)) return [];
    const parts = invoicePartsFor(prepared, line.parts, {
      productUnitId: baseUnitIds.get(line.productId) ?? line.productUnitId,
      uomName: line.baseUnitName,
    });
    const priced = parts.length > 0;
    const sum = (pick: (part: (typeof parts)[number]) => Decimal) =>
      parts.reduce((total, part) => total.plus(pick(part)), zero);
    return [
      {
        ...line,
        qty: prepared,
        unitName: line.baseUnitName,
        factorSnapshot: new Decimal(1),
        qtyBase: prepared,
        subtotal: priced ? sum((part) => part.subtotal) : null,
        discountAmount: priced ? sum((part) => part.discountAmount) : null,
        total: priced ? sum((part) => part.total) : null,
        freeQtyBase: null,
        parts: parts.map((part) => ({
          ...part,
          basis: part.basis as OrderLine['parts'][number]['basis'],
          applied: [],
        })),
      },
    ];
  });
  const priced = lines.filter((line) => line.total !== null);
  const total = (pick: (line: OrderLine) => Decimal | null) =>
    priced.reduce((sum, line) => sum.plus(pick(line) ?? zero), zero);
  return {
    ...order,
    lines,
    subtotal: priced.length > 0 ? total((line) => line.subtotal) : null,
    discountTotal: priced.length > 0 ? total((line) => line.discountAmount) : null,
    total: priced.length > 0 ? total((line) => line.total) : null,
  };
}
