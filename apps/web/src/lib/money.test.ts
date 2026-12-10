import { describe, expect, it } from 'vitest';
import { markupPercent, priceFromMarkup } from './money';

describe('markupPercent', () => {
  it('reads the percent a price stands above its cost', () => {
    expect(markupPercent('5000.0000', '5500.00')).toBe('+10%');
    expect(markupPercent('1200', '1400')).toBe('+16.7%');
    expect(markupPercent('3300', '6650')).toBe('+101.5%');
  });

  it('keeps the sign of a price at or under the cost', () => {
    expect(markupPercent('5800', '5800')).toBe('0%');
    expect(markupPercent('3300', '3000')).toBe('-9.1%');
  });

  it('is silent without a cost or a price', () => {
    expect(markupPercent(null, '5500')).toBeNull();
    expect(markupPercent('5000', null)).toBeNull();
    expect(markupPercent('0', '5500')).toBeNull();
  });
});

describe('priceFromMarkup', () => {
  it('raises a cost by a percent to whole tugrik', () => {
    expect(priceFromMarkup('4000.0000', '15')).toBe('4600');
    expect(priceFromMarkup('1200', '12.5')).toBe('1350');
    expect(priceFromMarkup('3300', '7')).toBe('3531');
  });

  it('is silent without a cost or a usable percent', () => {
    expect(priceFromMarkup(null, '10')).toBeNull();
    expect(priceFromMarkup('0', '10')).toBeNull();
    expect(priceFromMarkup('4000', '')).toBeNull();
    expect(priceFromMarkup('4000', '1.')).toBeNull();
  });
});
