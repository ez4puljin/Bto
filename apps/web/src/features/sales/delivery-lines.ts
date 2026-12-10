import { Decimal } from '@tugeel/shared/money';
import mn from '@tugeel/shared/i18n/mn.json';
import { plainDecimal } from '@/lib/money';

interface DeliveryPart {
  qty: string;
  qtyBase?: string;
  uomName: string;
  unitPrice: string | null;
  total: string | null;
}

interface DeliveryLine {
  qtyBase: string;
  baseUnitName: string;
  boxFactorSnapshot?: string | null;
  total: string | null;
  parts: DeliveryPart[];
}

/** The count on paper only: whole boxes and the exact base-unit remainder. */
export function deliveryQuantity(
  quantity: string,
  unit: string,
  boxFactor?: string | null,
): string {
  const count = new Decimal(quantity);
  const factor = boxFactor ? new Decimal(boxFactor) : null;
  const isPiece = [mn.uoms.system.PCS, mn.mobile.units.PCS.name].some(
    (name) => name.toLocaleUpperCase() === unit.trim().toLocaleUpperCase(),
  );
  const baseCount = (value: string) =>
    isPiece
      ? `${plainDecimal(value)}${mn.sales.deliveryPrint.pieceSuffix}`
      : `${plainDecimal(value)} ${unit}`;
  if (!factor || !factor.isFinite() || !factor.isInteger() || factor.lte(1) || count.lt(factor)) {
    return baseCount(quantity);
  }
  const boxes = count.div(factor).floor();
  const remainder = count.minus(boxes.mul(factor));
  const packed = `${plainDecimal(boxes.toString())}${mn.sales.deliveryPrint.boxSuffix} × ${baseCount(factor.toString())}`;
  return remainder.eq(0) ? packed : `${packed} + ${baseCount(remainder.toString())}`;
}

/** Base-unit prices, retaining each part's exact amount. Adjacent pack/remainder rows with
 * identical paid prices and discount rates may share a display row; free rows stay separate. */
export function deliveryParts(line: DeliveryLine): DeliveryPart[] {
  const parts = line.parts.length
    ? line.parts
    : [{ qty: line.qtyBase, uomName: line.baseUnitName, unitPrice: null, total: line.total }];
  const result: DeliveryPart[] = [];
  for (const part of parts) {
    const base = part.qtyBase === undefined ? null : new Decimal(part.qtyBase);
    const next =
      base?.gt(0) && !base.eq(part.qty)
        ? {
            ...part,
            qty: base.toString(),
            uomName: line.baseUnitName,
            unitPrice:
              part.unitPrice === null
                ? null
                : new Decimal(part.unitPrice).mul(part.qty).div(base).toDecimalPlaces(2).toFixed(2),
          }
        : { ...part };
    const last = result.at(-1);
    if (
      line.boxFactorSnapshot &&
      last &&
      last.uomName === next.uomName &&
      last.unitPrice !== null &&
      next.unitPrice !== null &&
      new Decimal(next.unitPrice).gt(0) &&
      new Decimal(last.unitPrice).eq(next.unitPrice) &&
      last.total !== null &&
      next.total !== null &&
      new Decimal(last.qty).gt(0) &&
      new Decimal(next.qty).gt(0) &&
      new Decimal(last.total).mul(next.qty).eq(new Decimal(next.total).mul(last.qty))
    ) {
      last.qty = new Decimal(last.qty).plus(next.qty).toString();
      last.qtyBase = last.qty;
      last.total = new Decimal(last.total).plus(next.total).toFixed(2);
    } else result.push(next);
  }
  return result;
}
