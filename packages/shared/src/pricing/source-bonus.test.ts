import { describe, expect, it } from 'vitest';
import { Decimal } from '../money';
import { bonusTotalFromPaid, lineBonuses } from './bonus';
import {
  type QuoteContext,
  type QuoteLineInput,
  resolveQuote,
  ordinaryBaseUnitPrice,
} from './cart';

const d = (value: string | number) => new Decimal(value);
const context: QuoteContext = {
  list: 'RETAIL',
  products: new Map([
    [
      1,
      {
        categoryId: 1,
        units: [
          { unitId: 1, uomId: 1, factor: d(1), isBase: true },
          { unitId: 2, uomId: 2, factor: d(12), isBase: false },
        ],
        terms: null,
      },
    ],
  ]),
  programs: [],
  coupons: [{ code: 'ALL', name: 'All', effect: 'PERCENT', value: d(100) }],
};
const source = (qty: string | number): QuoteLineInput => ({
  productId: 1,
  unitId: 1,
  qty: d(qty),
  qtyBase: d(qty),
  fixedBaseUnitPrice: d(700),
  fixedBonus: { n: d(2), m: d(1) },
});

describe('approved source buy/get bonus', () => {
  it('resolves current ordinary base prices without ordinary programs or coupons and fails closed without a price', () => {
    const product = context.products.get(1);
    if (!product) throw new Error('fixture product missing');
    const products = new Map([
      [
        1,
        {
          ...product,
          terms: {
            warehousePrice: d(1000),
            wholeUomId: null,
            profile: {
              looseMarkupPct: d(0),
              retailMarkupPct: d(30),
              retailBulkMinQty: d(24),
              retailBulkMarkupPct: d(20),
              rounding: 'WHOLE' as const,
            },
          },
        },
      ],
    ]);
    const own: QuoteContext = {
      ...context,
      products,
      programs: [
        {
          id: 1,
          name: 'Other bonus',
          scope: 'PRODUCT',
          effect: 'PERCENT',
          measure: 'QTY',
          productId: 1,
          productUnitId: null,
          categoryIds: null,
          countUomId: null,
          steps: [{ threshold: d(1), value: d(100) }],
        },
      ],
    };
    expect(ordinaryBaseUnitPrice(source(3), own)?.toFixed()).toBe('1300');
    products.set(1, {
      ...products.get(1)!,
      terms: { ...products.get(1)!.terms, warehousePrice: d(2000) },
    });
    expect(ordinaryBaseUnitPrice(source(3), own)?.toFixed()).toBe('2600');
    expect(ordinaryBaseUnitPrice(source(3), context)).toBeNull();
  });
  it.each([
    ['1', '0', '700'],
    ['2', '0', '1400'],
    ['3', '1', '1400'],
    ['4', '1', '2100'],
    ['6', '2', '2800'],
    ['20', '6', '9800'],
  ])(
    'prices %s physical units with %s free, total %s, without normal price terms/coupons',
    (qty, free, total) => {
      const line = source(qty);
      const result = resolveQuote([line], context);
      const bonus = lineBonuses([line], result, context.programs, context.products)[0];
      expect(result.total.toFixed()).toBe(total);
      expect(bonus?.freeQtyBase.toFixed()).toBe(free);
      expect(bonus?.paidQty.plus(bonus.freeQty).eq(qty)).toBe(true);
      expect(result.lines[0]).toMatchObject({ priced: true, parts: [{ qtyBase: d(qty) }] });
      expect(bonus?.paidEntry).toBe(true);
    },
  );

  it('supports cashier paid-entry conversion and keeps base quantities for a box', () => {
    expect(bonusTotalFromPaid(d(4), d(2), d(1)).toFixed()).toBe('6');
    const line = { ...source(12), unitId: 2, qty: d(1) };
    const result = resolveQuote([line], context);
    const bonus = lineBonuses([line], result, [], context.products)[0];
    expect(result.total.toFixed()).toBe('5600');
    expect(bonus?.freeQtyBase.toFixed()).toBe('4');
    expect(bonus?.paidEntry).toBe(false);
  });

  it('does not borrow units across separate labels or source lines', () => {
    const lines = [source(2), source(1)];
    expect(resolveQuote(lines, context).total.toFixed()).toBe('2100');
  });

  it('rounds paid money once at the channel precision and retains the free discount', () => {
    const line = { ...source(3), fixedBaseUnitPrice: d('55.25') };
    const retail = resolveQuote([line], context);
    const wholesale = resolveQuote([line], { ...context, list: 'WHOLESALE' });
    expect(retail.total.toFixed(2)).toBe('110.50');
    expect(retail.discountTotal.toFixed(2)).toBe('55.25');
    expect(wholesale.total.toFixed()).toBe('111');
    expect(wholesale.discountTotal.toFixed()).toBe('55');
  });
});
