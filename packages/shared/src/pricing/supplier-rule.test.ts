import { describe, expect, it } from 'vitest';
import { Decimal } from '../money';
import { pickSupplierRule, supplierRulePrices, type SupplierRuleScope } from './supplier-rule';

const d = (v: string | number) => new Decimal(v);

describe('supplierRulePrices', () => {
  it('adds nothing for a zero line and keeps the supermarket empty without a profile', () => {
    const prices = supplierRulePrices(d(1000), d(1), {
      markupPct: d(0),
      markupAmount: d(0),
      rounding: 'WHOLE',
      retail: null,
    });
    expect(prices.warehouse.toFixed(0)).toBe('1000');
    expect(prices.retail).toBeNull();
  });

  it('prices the warehouse, the supermarket and its bulk quantity from a box price', () => {
    // A box of 24 for 24,000₮: 1,000₮ a piece; +10 % → 1,100; supermarket +20 % → 1,320 → 1,350.
    const prices = supplierRulePrices(d(24000), d(24), {
      markupPct: d(10),
      markupAmount: d(0),
      rounding: 'UP_10',
      retail: {
        markupPct: d(20),
        markupAmount: d(0),
        rounding: 'UP_50',
        bulkMinQty: d(5),
        bulkMarkupPct: d(15),
      },
    });
    expect(prices.warehouse.toFixed(0)).toBe('1100');
    expect(prices.retail?.toFixed(0)).toBe('1350');
    expect(prices.retailBulk?.toFixed(0)).toBe('1300');
  });
});

describe('pickSupplierRule', () => {
  type Line = { scope: SupplierRuleScope; id: number };
  const all: Line = { scope: 'ALL', id: 1 };
  const drinks: Line = { scope: 'CATEGORY', id: 2 };
  const cola: Line = { scope: 'PRODUCT', id: 3 };
  const parentOf = new Map<number, number | null>([
    [10, null],
    [11, 10],
    [20, null],
  ]);
  const rules = {
    all,
    byCategory: new Map([[10, drinks]]),
    byProduct: new Map([[100, cola]]),
  };

  it('takes the product line, then the nearest category, then all', () => {
    expect(pickSupplierRule(rules, 100, 11, parentOf)).toBe(cola);
    expect(pickSupplierRule(rules, 101, 11, parentOf)).toBe(drinks);
    expect(pickSupplierRule(rules, 102, 20, parentOf)).toBe(all);
  });

  it('answers null when nothing covers the product', () => {
    expect(pickSupplierRule({ ...rules, all: null }, 102, 20, parentOf)).toBeNull();
  });
});
