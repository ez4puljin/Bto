import { describe, expect, it } from 'vitest';
import { priceOf, qtyOf } from './tones';

describe('store receiving inputs', () => {
  it('takes a quantity with a comma or a point, never zero', () => {
    expect(qtyOf('12')).toBe('12');
    expect(qtyOf('2,5')).toBe('2.5');
    expect(qtyOf('0')).toBeNull();
    expect(qtyOf('0.000')).toBeNull();
    expect(qtyOf('abc')).toBeNull();
  });

  it('takes a price with thousands commas', () => {
    expect(priceOf('2,500')).toBe('2500');
    expect(priceOf('1 250 000')).toBe('1250000');
    expect(priceOf('0')).toBe('0');
    expect(priceOf('-1')).toBeNull();
  });
});
