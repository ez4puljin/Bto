import { lineView } from './sales-order-query.service';
import { Decimal } from '@tugeel/shared/money';

describe('delivery barcode in the order-line response', () => {
  const response = (barcodes: ReadonlyMap<number, string>, expiryBarcode: string | null = null) =>
    lineView(
      { id: 1, productId: 1, productUnitId: 12, expiryBarcode } as Parameters<typeof lineView>[0],
      new Map([
        [
          1,
          {
            id: 1,
            sku: 'INTERNAL-1',
            name: 'Product',
            categoryId: 1,
            status: 'ACTIVE',
            saleReadyAt: null,
            vatType: 'VAT_ABLE',
            cityTax: false,
            thumbUrl: null,
            weightKg: null,
            baseUnit: { id: 10, uomId: 1, uomName: 'piece' },
          },
        ],
      ]),
      new Map(),
      [],
      new Map(),
      barcodes,
    );

  it('returns the selected-unit barcode, ahead of the base barcode', () => {
    expect(
      response(
        new Map([
          [10, '5901234123457'],
          [12, '4901234567894'],
        ]),
      ).barcode,
    ).toBe('4901234567894');
  });

  it('preserves a scanned expiry variant ahead of catalog barcodes', () => {
    expect(response(new Map([[12, '4901234567894']]), 'BTOEXP-123').barcode).toBe('BTOEXP-123');
  });

  it('falls back to an actual base barcode, never the internal SKU', () => {
    expect(response(new Map([[10, '5901234123457']])).barcode).toBe('5901234123457');
    expect(response(new Map()).barcode).toBeNull();
    expect(response(new Map()).productSku).toBe('INTERNAL-1');
  });
});

describe('historical box identity on the order-line response', () => {
  const response = (
    code: string | null,
    factor: string,
    parts: Parameters<typeof lineView>[3] = [],
  ) =>
    lineView(
      { id: 1, productId: 1, productUnitId: 12, factorSnapshot: new Decimal(factor) } as Parameters<
        typeof lineView
      >[0],
      new Map(),
      new Map([
        [12, { uomName: 'Renamed unit', uomCode: code, factorToBase: new Decimal(99) }],
        [13, { uomName: 'Carton', uomCode: 'BOX', factorToBase: new Decimal(99) }],
      ]),
      parts,
      new Map(),
      new Map(),
    );

  it('uses the sold BOX snapshot rather than its current factor or display name', () => {
    expect(response('BOX', '12').boxFactorSnapshot?.toString()).toBe('12');
    expect(response('BLOCK', '12').boxFactorSnapshot).toBeNull();
    expect(response(null, '12').boxFactorSnapshot).toBeNull();
  });

  it('supports a piece-entered sale with frozen BOX-priced parts, but rejects ambiguity', () => {
    const part = { lineId: 1, productUnitId: 13, factorSnapshot: new Decimal(12) } as Parameters<
      typeof lineView
    >[3][number];
    expect(response('PCS', '1', [part]).boxFactorSnapshot?.toString()).toBe('12');
    expect(response('PCS', '1').boxFactorSnapshot).toBeNull();
    expect(
      response('PCS', '1', [part, { ...part, factorSnapshot: new Decimal(24) }]).boxFactorSnapshot,
    ).toBeNull();
  });
});
