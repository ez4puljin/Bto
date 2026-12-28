import { allocateReceiptDiscounts, ReceiptDiscountError } from '@tugeel/shared/inventory';
import { Decimal } from '@tugeel/shared/money';
import type { ReceiptDetail, ReceiptLine } from './api';
import { isQty } from './helpers';

const MONEY = /^\d{1,12}(\.\d{1,2})?$/;

export interface RevisionUnit {
  id: number;
  name: string;
  /** Base units in one. */
  factor: string;
}

/** One line of the «Засах» editor of a posted receipt (ADR-0336, ADR-0419). */
export interface RevisionRow {
  key: string;
  /** Names the line to the discounts: its id, or a negative number for an added one. */
  ref: number;
  lineId: number | null;
  productName: string;
  productSku: string;
  /** The line as the receipt holds it; null for an added one. */
  source: {
    unit: RevisionUnit;
    qty: string;
    /** Per entered unit and whole, VAT included; '' none yet, or no right to see it. */
    price: string;
    amount: string;
  } | null;
  /** What the line may be written in, base first. */
  units: RevisionUnit[];
  unit: RevisionUnit;
  qty: string;
  /** Which figure was typed: the other one follows it, and both follow the receipt when neither. */
  typed: 'price' | 'amount' | null;
  text: string;
  free: boolean;
  /** Where the line's goods lie; undefined on an added line (it goes to its product's home). */
  warehouseId?: number;
  initialWarehouseId?: number;
  /** The product's box, to show the typed quantity in boxes; null on an added line. */
  box: ReceiptLine['box'];
}

/** A typed number with "," taken as the decimal mark. */
export const cleanNumber = (value: string): string => value.trim().replace(',', '.');

const tugriks = (value: Decimal): string => value.toDecimalPlaces(2).toFixed();

function perUnit(amount: string, qty: Decimal): string {
  return amount === '' || qty.isZero() ? '' : tugriks(new Decimal(amount).dividedBy(qty));
}

/** A receipt line as a row; `withPrice`: the reader may see what it cost. */
export function rowOf(line: ReceiptLine, key: string, withPrice: boolean): RevisionRow {
  const free = line.freeGoods ?? false;
  const amount = withPrice && !free && line.docAmount ? tugriks(new Decimal(line.docAmount)) : '';
  const unit = { id: line.productUnitId, name: line.unitName, factor: line.factorSnapshot };
  const units = line.units ?? [];
  return {
    key,
    ref: line.id,
    lineId: line.id,
    productName: line.productName,
    productSku: line.productSku,
    source: {
      unit,
      qty: line.enteredQty,
      price:
        withPrice && !free && line.docUnitPrice
          ? tugriks(new Decimal(line.docUnitPrice))
          : perUnit(amount, new Decimal(line.enteredQty)),
      amount,
    },
    // A unit archived since stays the line's own until another is chosen.
    units: units.some((one) => one.id === unit.id) ? units : [unit, ...units],
    unit,
    qty: line.enteredQty,
    typed: null,
    text: '',
    free,
    warehouseId: line.warehouseId,
    initialWarehouseId: line.warehouseId,
    box: line.box ?? null,
  };
}

/** The typed quantity; null while it is not one. */
export function qtyOf(row: RevisionRow): Decimal | null {
  const qty = cleanNumber(row.qty);
  return isQty(qty) ? new Decimal(qty) : null;
}

/** The typed quantity in base units; null while it is not a number. */
export function baseOf(row: RevisionRow): Decimal | null {
  return qtyOf(row)?.times(row.unit.factor) ?? null;
}

export function sourceBaseOf(row: RevisionRow): Decimal | null {
  return row.source ? new Decimal(row.source.qty).times(row.source.unit.factor) : null;
}

export function moneyValid(row: RevisionRow): boolean {
  const text = cleanNumber(row.text);
  return row.typed === null || text === '' || MONEY.test(text);
}

/**
 * The line's price per unit and its amount as they would be saved (`ReceiptsService.revise` reckons
 * them the same way): the typed one and what follows from it; with neither typed, the receipt's own
 * amount while the goods or the number stay, else its price per base unit.
 */
export function figuresOf(row: RevisionRow): { price: string; amount: string } {
  if (row.free) return { price: '', amount: '' };
  const qty = qtyOf(row);
  if (row.typed !== null) {
    const text = cleanNumber(row.text);
    const other = MONEY.test(text) && qty ? new Decimal(text) : null;
    return row.typed === 'price'
      ? { price: row.text, amount: other && qty ? tugriks(other.times(qty)) : '' }
      : { price: other && qty ? tugriks(other.dividedBy(qty)) : '', amount: row.text };
  }
  const { source } = row;
  if (!source || source.price === '') return { price: '', amount: '' };
  if (!qty) return { price: source.price, amount: '' };
  const sameNumber = qty.eq(source.qty);
  if (row.unit.id === source.unit.id) {
    return {
      price: source.price,
      amount:
        sameNumber && source.amount !== ''
          ? source.amount
          : tugriks(new Decimal(source.price).times(qty)),
    };
  }
  if (source.amount !== '' && (sameNumber || baseOf(row)?.eq(sourceBaseOf(row) ?? 0))) {
    return { price: perUnit(source.amount, qty), amount: source.amount };
  }
  const price = new Decimal(source.price)
    .times(row.unit.factor)
    .dividedBy(source.unit.factor)
    .toDecimalPlaces(2);
  return { price: price.toFixed(), amount: tugriks(price.times(qty)) };
}

/** The price is per another unit now: what the line comes to is kept as its amount. */
function keepAmount(row: RevisionRow): Pick<RevisionRow, 'typed' | 'text'> {
  if (row.typed !== 'price') return { typed: row.typed, text: row.text };
  const { amount } = figuresOf(row);
  return amount === '' ? { typed: null, text: '' } : { typed: 'amount', text: amount };
}

const inUnit = (base: Decimal, unit: RevisionUnit): string | null => {
  const qty = base.dividedBy(unit.factor);
  return qty.eq(qty.toDecimalPlaces(3)) ? qty.toFixed() : null;
};

/**
 * Another unit chosen for a line: the same goods, so 20 boxes become 600 pieces and the amount
 * stays. A count that does not come out in the new unit, and an added line's, keeps its number.
 */
export function withUnit(row: RevisionRow, unitId: number): RevisionRow {
  const unit = row.units.find((one) => one.id === unitId);
  if (!unit || unit.id === row.unit.id) return row;
  if (!row.source) {
    const text = cleanNumber(row.text);
    return row.typed === 'price' && MONEY.test(text)
      ? {
          ...row,
          unit,
          text: tugriks(new Decimal(text).times(unit.factor).dividedBy(row.unit.factor)),
        }
      : { ...row, unit };
  }
  const base = baseOf(row);
  const qty = base ? inUnit(base, unit) : null;
  return { ...row, ...keepAmount(row), unit, qty: qty ?? row.qty };
}

/**
 * What another unit does to a line's stock: the same goods counted otherwise, or another quantity
 * of them; and the two counts one tap away, «same goods» and «only the unit was wrong».
 */
export function unitChangeOf(row: RevisionRow): {
  sameGoods: boolean;
  sourceBase: string;
  base: string;
  /** The count that keeps the goods; null when it does not come out in this unit. */
  asGoods: string | null;
  /** The number the receipt had, taken as this unit. */
  asNumber: string;
} | null {
  const base = baseOf(row);
  const sourceBase = sourceBaseOf(row);
  if (!row.source || row.source.unit.id === row.unit.id || !base || !sourceBase) return null;
  return {
    sameGoods: base.eq(sourceBase),
    sourceBase: sourceBase.toFixed(),
    base: base.toFixed(),
    asGoods: inUnit(sourceBase, row.unit),
    asNumber: new Decimal(row.source.qty).toFixed(),
  };
}

/** The count set by a tap; a typed price turns into the line's amount, which stays. */
export function withQty(row: RevisionRow, qty: string): RevisionRow {
  return { ...row, ...keepAmount(row), qty };
}

/** The figure to send, if one was typed and says something else than the receipt. */
export function typedFigure(row: RevisionRow): { unitPrice?: string; amount?: string } {
  const text = cleanNumber(row.text);
  if (row.free || row.typed === null || text === '') return {};
  if (row.typed === 'amount') return { amount: text };
  const { source } = row;
  const untouched =
    source !== null &&
    source.unit.id === row.unit.id &&
    source.price !== '' &&
    new Decimal(source.price).eq(text);
  return untouched ? {} : { unitPrice: text };
}

/** The foot of the editor, reckoned as the lines are typed: what the receipt would come to. */
export function revisionTotals(
  rows: readonly RevisionRow[],
  discounts: ReceiptDetail['discounts'],
): { qty: Decimal; amount: Decimal; discount: Decimal | null; payable: Decimal | null } {
  const lines = rows.map((row) => {
    const { amount } = figuresOf(row);
    const text = cleanNumber(amount);
    return { id: row.ref, amount: MONEY.test(text) ? new Decimal(text) : null };
  });
  const amount = lines.reduce((sum, line) => sum.plus(line.amount ?? 0), new Decimal(0));
  const qty = rows.reduce((sum, row) => sum.plus(baseOf(row) ?? 0), new Decimal(0));
  const present = new Set(lines.map((line) => line.id));
  // A discount whose every line is taken out goes with them.
  const standing = (discounts ?? []).filter(
    (one) => one.kind === 'NOTE' || one.lineIds.some((id) => present.has(id)),
  );
  try {
    const { totals } = allocateReceiptDiscounts(lines, standing);
    const discount = totals.reduce((sum, one) => sum.plus(one), new Decimal(0));
    return { qty, amount, discount, payable: amount.minus(discount) };
  } catch (error) {
    if (!(error instanceof ReceiptDiscountError)) throw error;
    return { qty, amount, discount: null, payable: null };
  }
}
