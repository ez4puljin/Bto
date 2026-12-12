import { describe, expect, it } from 'vitest';
import { mergePrintedLines } from './supplier-return-print';
import type { SupplierReturnLine } from './supplier-returns-api';

function line(over: Partial<SupplierReturnLine>): SupplierReturnLine {
  return {
    id: 1,
    productId: 1,
    productSku: '801163',
    productName: 'Tea 150g',
    productUnitId: 10,
    unitName: 'pc',
    enteredQty: '1',
    qtyBase: '1',
    warehouseId: 1,
    warehouseName: 'A',
    unitPrice: '2800.00',
    amount: '2800.00',
    lastReceiptPrice: null,
    createdById: null,
    createdByName: null,
    createdAt: '2026-12-12T00:00:00Z',
    ...over,
  };
}

describe('mergePrintedLines', () => {
  it('sums the same product, unit and price from different locations', () => {
    const merged = mergePrintedLines([
      line({ id: 1, enteredQty: '20.000', amount: '56000.00', warehouseId: 1 }),
      line({
        id: 2,
        productUnitId: 11,
        productSku: '801032',
        unitPrice: '2200.00',
        enteredQty: '4',
        amount: '8800.00',
      }),
      line({
        id: 3,
        enteredQty: '185.000',
        amount: '518000.00',
        warehouseId: 2,
        unitPrice: '2800',
      }),
    ]);
    expect(merged.map((m) => [m.productSku, m.qty, m.amount])).toEqual([
      ['801163', '205', '574000'],
      ['801032', '4', '8800.00'],
    ]);
  });

  it('keeps a different price on its own line', () => {
    const merged = mergePrintedLines([
      line({ id: 1, enteredQty: '2', amount: '5600.00' }),
      line({ id: 2, enteredQty: '1', unitPrice: '3000.00', amount: '3000.00' }),
    ]);
    expect(merged).toHaveLength(2);
  });
});
