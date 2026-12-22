import { describe, expect, it } from 'vitest';
import { sumByProduct } from './supplier-sales-sums';

const row = (productId: number, name: string, qty: string, amount: string | null) => ({
  productId,
  sku: `2100${productId}`,
  name,
  unit: 'ш',
  qty,
  amount,
});

describe('sumByProduct', () => {
  it('adds the counts and amounts of one product, by name', () => {
    expect(
      sumByProduct([
        row(2, 'Чипс', '5.000', '10000.00'),
        row(1, 'Сүү', '1.500', '3000.50'),
        row(2, 'Чипс', '-1.000', '-2000.00'),
        row(2, 'Чипс', '2.000', '4001.00'),
      ]),
    ).toEqual([
      { ...row(1, 'Сүү', '1.500', '3000.50'), avgPrice: '2000.33' },
      { ...row(2, 'Чипс', '6.000', '12001.00'), avgPrice: '2000.17' },
    ]);
  });

  it('gives no amount when a row has none, and no average without a count', () => {
    expect(
      sumByProduct([
        row(1, 'Сүү', '1.000', '100.00'),
        row(1, 'Сүү', '1.000', null),
        row(2, 'Чипс', '1.000', '50.00'),
        row(2, 'Чипс', '-1.000', '-50.00'),
      ]).map(({ qty, amount, avgPrice }) => [qty, amount, avgPrice]),
    ).toEqual([
      ['2.000', null, null],
      ['0.000', '0.00', null],
    ]);
  });
});
