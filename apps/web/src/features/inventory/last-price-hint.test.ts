import { describe, expect, it } from 'vitest';
import { type ErkhetLastReceiptPrice, type LastReceiptPrice, newerLastPrice } from './api';

const bto = (date: string): LastReceiptPrice => ({
  productId: 1,
  receiptId: 4,
  receiptNumber: 'GR-2026-000004',
  date,
  supplierName: 'Нийлүүлэгч',
  unitName: 'ш',
  unitPrice: '1100.00',
  basePrice: '1100.00',
});
const erkhet = (date: string): ErkhetLastReceiptPrice => ({
  productId: 1,
  erkhetCode: '26Q1',
  docNumber: 'ББ-1',
  date,
  partnerName: 'Эрхэт нийлүүлэгч',
  locationName: null,
  basePrice: '1850.48',
});

/** ADR-0353: the newer of Bto's last receipt price and Erkhet's, Bto's on the same day. */
describe('newerLastPrice', () => {
  it('shows the newer of the two by date', () => {
    expect(newerLastPrice(bto('2026-12-01'), erkhet('2026-11-20'))?.source).toBe('BTO');
    expect(newerLastPrice(bto('2026-10-01'), erkhet('2026-11-20'))?.source).toBe('ERKHET');
  });
  it('keeps Bto’s on the same day', () => {
    expect(newerLastPrice(bto('2026-11-20'), erkhet('2026-11-20'))?.source).toBe('BTO');
  });
  it('shows the one there is, or none', () => {
    expect(newerLastPrice(bto('2026-11-20'), null)?.source).toBe('BTO');
    expect(newerLastPrice(null, erkhet('2026-11-20'))).toEqual({
      source: 'ERKHET',
      price: erkhet('2026-11-20'),
    });
    expect(newerLastPrice(null, null)).toBeNull();
  });
});
