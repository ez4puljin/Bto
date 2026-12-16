import { describe, expect, it } from 'vitest';
import { Decimal } from '../money';
import { type QuoteLineInput, type QuoteProduct, type QuoteUnit, resolveQuote } from './cart';
import type { QuoteProgram } from './discounts';
import { shelfDeal } from './shelf';

const d = (value: string | number) => new Decimal(value);

describe('shelfDeal', () => {
  const pcs: QuoteUnit = { unitId: 11, uomId: 1, factor: d(1), isBase: true };
  const products = new Map<number, QuoteProduct>([
    [
      1,
      {
        categoryId: 1,
        units: [pcs],
        terms: {
          warehousePrice: d(1000),
          wholeUomId: null,
          profile: {
            looseMarkupPct: d(0),
            retailMarkupPct: d(0),
            retailBulkMinQty: null,
            retailBulkMarkupPct: null,
            rounding: 'WHOLE',
          },
        },
      },
    ],
  ]);
  const program = (effect: QuoteProgram['effect'], threshold: number, value: number) =>
    ({
      id: effect === 'BONUS' ? 5 : 6,
      name: effect,
      scope: 'PRODUCT',
      measure: 'QTY',
      effect,
      productId: 1,
      productUnitId: null,
      categoryIds: null,
      countUomId: null,
      steps: [{ threshold: d(threshold), value: d(value) }],
    }) satisfies QuoteProgram;
  const one: QuoteLineInput = { productId: 1, unitId: 11, qty: d(1), qtyBase: d(1) };
  const deal = (programs: QuoteProgram[]) => {
    const context = { list: 'RETAIL' as const, products, programs };
    const found = shelfDeal(one, resolveQuote([one], context), context);
    return {
      regular: found.regularPrice?.toFixed() ?? null,
      percent: found.percent?.toFixed() ?? null,
      bonus: found.bonus ? `${found.bonus.n.toFixed()}+${found.bonus.m.toFixed()}` : null,
    };
  };

  it('says nothing without a program', () => {
    expect(deal([])).toEqual({ regular: null, percent: null, bonus: null });
  });

  it('strikes the price before a percent discount and names the percent', () => {
    expect(deal([program('PERCENT', 1, 10)])).toEqual({
      regular: '1000',
      percent: '10',
      bonus: null,
    });
  });

  it('names a 1+1 without striking a price', () => {
    expect(deal([program('BONUS', 1, 1)])).toEqual({ regular: null, percent: null, bonus: '1+1' });
  });
});
