import { Decimal } from '@tugeel/shared/money';
import type { ReceiptBookFacts } from '../../inventory';
import type { SupplierTermsDto } from '../dto/supplier-terms.dto';
import { calculateTerms } from './supplier-terms.service';

const rules: SupplierTermsDto = {
  enabled: true,
  start: '2026-12-01',
  end: '2026-12-31',
  rate: '3',
  revision: 1,
  groups: [
    { name: 'Food', rate: '12' },
    { name: 'Other', rate: '7' },
  ],
  products: [
    { productId: 1, group: 1, rate: '' },
    { productId: 2, group: 2, rate: '' },
    { productId: 4, group: 2, rate: '15' },
    { productId: 5, group: 1, rate: '0' },
  ],
};
const zero = new Decimal(0);
const facts: ReceiptBookFacts = {
  date: rules.start,
  manualDiscount: false,
  purchaseLines: ['1000000', '500000', '2000000', '1000000', '500000'].map((value, i) => ({
    lineId: i + 1,
    productId: i + 1,
    gross: new Decimal(value),
    vatRate: zero,
  })),
  receiptId: 1,
  number: 'R1',
  supplierId: 1,
  version: 1,
  totals: {
    payable: new Decimal('5000000'),
    vat: zero,
    vatBase: zero,
    stock: new Decimal('5000000'),
  },
  previous: null,
  counterAccountCode: null,
  warehouseIds: [1],
};

describe('supplier terms', () => {
  it('uses a single rate per line, with zero and product overrides ahead of groups and the default', () => {
    expect(calculateTerms(rules, facts).discount.toFixed(2)).toBe('365000.00');
    expect(calculateTerms(rules, { ...facts, date: rules.end }).discount.toFixed(2)).toBe(
      '365000.00',
    );
  });
  it('skips the whole bill for any manual discount, disabled or out of range', () => {
    for (const change of [
      { manualDiscount: true },
      { date: '2026-11-30' },
      { date: '2027-01-01' },
    ]) {
      expect(calculateTerms(rules, { ...facts, ...change }).discount.isZero()).toBe(true);
    }
    expect(calculateTerms({ ...rules, enabled: false }, facts).discount.isZero()).toBe(true);
  });
  it('uses VAT before less VAT after, for taxable items only', () => {
    const saving = calculateTerms(
      { ...rules, rate: '10' },
      {
        ...facts,
        purchaseLines: [
          { lineId: 1, productId: 3, gross: new Decimal('1100'), vatRate: new Decimal(10) },
          { lineId: 2, productId: 3, gross: new Decimal(500), vatRate: zero },
        ],
      },
    );
    expect(saving.discount.toFixed()).toBe('160');
    expect(saving.vat.toFixed()).toBe('10');
    expect(saving.vatBase.toFixed()).toBe('100');
  });
});
