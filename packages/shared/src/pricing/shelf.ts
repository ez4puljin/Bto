import { Decimal, roundHalfUp } from '../money';
import { lineBonuses } from './bonus';
import {
  ordinaryBaseUnitPrice,
  type QuoteContext,
  type QuoteLineInput,
  type QuoteResult,
} from './cart';

/**
 * What a shelf price label says about the offer behind one base unit's price (owner 2026-12-16:
 * «хямдраад хэдэн төгрөгөөр зарагдаж буй, зарагдаж буй үнэ + (1+1 урамшуулалтай)»): the price
 * before the programs, struck through, the percent they take off, and the product's N+M. Display
 * only: it prices nothing. The till's «Үнэ шалгах» and the office's and staff app's labels read it
 * from the same resolver, so a label never says what the till does not charge.
 */
export interface ShelfDeal {
  /** One base unit without any program, whole MNT; null when the programs take nothing off. */
  regularPrice: Decimal | null;
  /** Whole percent taken off; null below 1 % or without a discount. */
  percent: Decimal | null;
  /** The product's N+M in base units; null without one. */
  bonus: { n: Decimal; m: Decimal } | null;
}

const HUNDRED = new Decimal(100);

/**
 * The deal of one base unit, from `result`, the quote of `line` (qty 1 of the base unit) alone
 * in `context`.
 */
export function shelfDeal(
  line: QuoteLineInput,
  result: QuoteResult,
  context: QuoteContext,
): ShelfDeal {
  const priced = result.lines[0];
  const none: ShelfDeal = { regularPrice: null, percent: null, bonus: null };
  if (!priced?.priced || !line.qtyBase.gt(0)) return none;
  const price = roundHalfUp(priced.total.div(line.qtyBase), 0);
  const ordinary = ordinaryBaseUnitPrice(line, context);
  const regular = ordinary === null ? null : roundHalfUp(ordinary, 0);
  let regularPrice: Decimal | null = null;
  let percent: Decimal | null = null;
  if (regular !== null && regular.gt(price) && regular.gt(0)) {
    regularPrice = regular;
    const off = roundHalfUp(regular.minus(price).div(regular).times(HUNDRED), 0);
    percent = off.gte(1) ? off : null;
  }
  const bonus = lineBonuses([line], result, context.programs, context.products)[0] ?? null;
  return {
    regularPrice,
    percent,
    bonus: bonus ? { n: bonus.n, m: bonus.m } : null,
  };
}
