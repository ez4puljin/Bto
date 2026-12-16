import { Decimal } from '@tugeel/shared/money';
import type { ErkhetStockBalance } from '../../../integrations/erkhet';
import { listedRows, planStockTieOut, type StockProduct } from './erkhet-stock-plan';

const balance = (
  location: string,
  itemCode: string,
  qty: string,
  amount = '0.00',
  itemName = `item ${itemCode}`,
): ErkhetStockBalance => ({ location, itemCode, itemName, qty, amount });

const product = (id: number, fractional = false): StockProduct => ({
  id,
  sku: `${id}`,
  name: `product ${id}`,
  fractional,
});

const plan = (input: {
  balances: ErkhetStockBalance[];
  openings?: { warehouseId: number; productId: number; qty: string; binId?: number }[];
  products?: StockProduct[];
  pairs?: Record<string, number>;
}) =>
  planStockTieOut({
    balances: input.balances,
    warehouseOf: new Map<string, number | null>([
      ['01', 4],
      ['03', 10],
      ['13', null],
    ]),
    productOf: (row) => input.pairs?.[row.itemCode] ?? null,
    products: new Map((input.products ?? []).map((row) => [row.id, row])),
    openings: (input.openings ?? []).map((row) => ({
      warehouseId: row.warehouseId,
      productId: row.productId,
      qtyBase: new Decimal(row.qty),
      binId: row.binId ?? 77,
    })),
  });

describe('planStockTieOut', () => {
  it('corrects only what differs, up at Erkhet’s cost and down to Erkhet’s count', () => {
    const result = plan({
      balances: [
        balance('01', 'A', '10.00', '1000.00'),
        balance('01', 'B', '4.00', '400.00'),
        balance('03', 'C', '7.00', '70.00'),
      ],
      openings: [
        { warehouseId: 4, productId: 1, qty: '6' },
        { warehouseId: 4, productId: 2, qty: '4' },
        { warehouseId: 10, productId: 3, qty: '9', binId: 5 },
      ],
      products: [product(1), product(2), product(3)],
      pairs: { A: 1, B: 2, C: 3 },
    });
    expect(result.rows.map((row) => [row.itemCodes[0], row.state, row.diff])).toEqual([
      ['A', 'FOUND', '4.000'],
      ['B', 'AGREED', '0.000'],
      ['C', 'FOUND', '-2.000'],
    ]);
    expect(
      result.corrections.map((row) => ({
        warehouseId: row.warehouseId,
        productId: row.productId,
        delta: row.delta.toFixed(3),
        unitCost: row.unitCost?.toFixed(4) ?? null,
        binId: row.binId,
      })),
    ).toEqual([
      { warehouseId: 4, productId: 1, delta: '4.000', unitCost: '100.0000', binId: 77 },
      { warehouseId: 10, productId: 3, delta: '-2.000', unitCost: null, binId: 5 },
    ]);
  });

  it('sums two Erkhet codes of one product at one location', () => {
    const result = plan({
      balances: [balance('01', 'OLD', '2.00'), balance('01', 'NEW', '3.00')],
      openings: [{ warehouseId: 4, productId: 1, qty: '5' }],
      products: [product(1)],
      pairs: { OLD: 1, NEW: 1 },
    });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.itemCodes).toEqual(['OLD', 'NEW']);
    expect(result.rows[0]?.state).toBe('AGREED');
    expect(result.corrections).toEqual([]);
  });

  it('never posts what it cannot place: no product, no warehouse, a fraction of a piece, Bto alone', () => {
    const result = plan({
      balances: [
        balance('01', 'X', '3.00'),
        balance('13', 'Y', '-8.00'),
        balance('01', 'P', '2.50'),
        balance('01', 'K', '2.50'),
      ],
      openings: [
        { warehouseId: 4, productId: 1, qty: '2' },
        { warehouseId: 4, productId: 2, qty: '2' },
        { warehouseId: 10, productId: 9, qty: '12' },
      ],
      products: [product(1), product(2, true), product(9)],
      pairs: { P: 1, K: 2 },
    });
    expect(result.rows.map((row) => [row.itemCodes[0] ?? '-', row.state])).toEqual([
      ['X', 'NO_PRODUCT'],
      ['Y', 'NO_WAREHOUSE'],
      ['P', 'INEXACT'],
      ['K', 'FOUND'],
      ['-', 'BTO_ONLY'],
    ]);
    expect(result.corrections.map((row) => row.productId)).toEqual([2]);
    expect(result.corrections[0]?.delta.toFixed(3)).toBe('0.500');
  });

  it('lists the differences first, largest first', () => {
    const result = plan({
      balances: [
        balance('01', 'A', '1.00'),
        balance('01', 'B', '9.00'),
        balance('01', 'C', '0.00'),
      ],
      openings: [
        { warehouseId: 4, productId: 1, qty: '0' },
        { warehouseId: 4, productId: 2, qty: '1' },
      ],
      products: [product(1), product(2), product(3)],
      pairs: { A: 1, B: 2, C: 3 },
    });
    expect(listedRows(result.rows).rows.map((row) => row.itemCodes[0])).toEqual(['B', 'A', 'C']);
  });
});
