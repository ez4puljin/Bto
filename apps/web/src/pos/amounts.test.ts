import { Decimal } from '@tugeel/shared/money';
import { describe, expect, it } from 'vitest';
import {
  barcodeInQty,
  groupedMoney,
  moneyOrZero,
  parseMoney,
  parseQty,
  quickCash,
} from './amounts';

describe('kiosk amounts', () => {
  it('tells a barcode left in a quantity box from a quantity (owner 2026-12-31)', () => {
    expect(barcodeInQty('4006381333931', '1')).toBe('4006381333931');
    // Typed beside the quantity the box held, before or after it.
    expect(barcodeInQty('14006381333931', '1')).toBe('4006381333931');
    expect(barcodeInQty('400638133393112', '12')).toBe('4006381333931');
    // A short internal code, and an EAN-8 whose zeros would read as a small number.
    expect(barcodeInQty('102600', '1')).toBe('102600');
    expect(barcodeInQty('00000017', '1')).toBe('00000017');
    for (const qty of ['1', '24', '9999', '0.532', '1200,5', '']) {
      expect(barcodeInQty(qty, '1'), qty).toBeNull();
    }
  });

  it('reads typed tugrik without floats', () => {
    expect(parseMoney('12,500')?.toFixed(2)).toBe('12500.00');
    expect(parseMoney(' 1250.5 ')?.toFixed(2)).toBe('1250.50');
    expect(parseMoney('12.345')).toBeNull();
    expect(parseMoney('')).toBeNull();
    expect(moneyOrZero('')?.toFixed(2)).toBe('0.00');
    expect(moneyOrZero('abc')).toBeNull();
  });

  it('reads a positive quantity, a comma as the point', () => {
    expect(parseQty('2')).toBe('2');
    expect(parseQty('0,5')).toBe('0.5');
    expect(parseQty('1.250')).toBe('1.25');
    expect(parseQty('0')).toBeNull();
    expect(parseQty('-1')).toBeNull();
    expect(parseQty('1.2345')).toBeNull();
  });

  it('offers the next notes above the amount due, without repeats', () => {
    expect(quickCash(new Decimal('12350')).map((amount) => amount.toFixed())).toEqual([
      '13000',
      '15000',
      '20000',
    ]);
    expect(quickCash(new Decimal('5000')).map((amount) => amount.toFixed())).toEqual([
      '10000',
      '20000',
    ]);
    expect(quickCash(new Decimal('0'))).toEqual([]);
  });
});

describe('groupedMoney', () => {
  it('shows thousands commas and keeps what is typed after the point', () => {
    expect(groupedMoney('9570')).toBe('9,570');
    expect(groupedMoney('1234567.5')).toBe('1,234,567.5');
    expect(groupedMoney('300')).toBe('300');
    expect(groupedMoney('12.')).toBe('12.');
    expect(groupedMoney('')).toBe('');
    expect(groupedMoney('12a')).toBe('12a');
  });
});
