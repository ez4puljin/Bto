import { describe, expect, it } from 'vitest';
import {
  countRefreshExpected,
  countRefreshTakesByDefault,
  countShareNet,
  countSharesComplete,
  splitByPercent,
} from './index';

describe('count shares (ADR-0369)', () => {
  it('splits whole tögrög that add up to the total', () => {
    const parts = splitByPercent(100_001, ['33.33', '33.33', '33.34']);
    expect(parts.map(String)).toEqual(['33330', '33330', '33341']);
    expect(parts.reduce((a, b) => a.plus(b)).toString()).toBe('100001');
  });

  it('gives the leftover tögrög to the earlier person on a tie', () => {
    expect(splitByPercent(10, ['50', '50']).map(String)).toEqual(['5', '5']);
    expect(splitByPercent(11, ['50', '50']).map(String)).toEqual(['6', '5']);
    expect(splitByPercent(1, ['25', '25', '25', '25']).map(String)).toEqual(['1', '0', '0', '0']);
  });

  it('nets a surplus against the shortage, never below zero', () => {
    expect(countShareNet(10_000, 4_000).toString()).toBe('6000');
    expect(countShareNet(3_000, 4_000).toString()).toBe('0');
  });

  it('wants positive percents that make exactly 100', () => {
    expect(countSharesComplete(['60', '40'])).toBe(true);
    expect(countSharesComplete(['33.33', '33.33', '33.34'])).toBe(true);
    expect(countSharesComplete(['60', '30'])).toBe(false);
    expect(countSharesComplete(['100', '0'])).toBe(false);
    expect(countSharesComplete(['60.001', '39.999'])).toBe(false);
    expect(countSharesComplete([])).toBe(false);
  });

  it('refuses a fractional amount', () => {
    expect(() => splitByPercent('10.5', ['100'])).toThrow(RangeError);
  });
});

describe('count refresh (ADR-0372)', () => {
  it('takes fixes by default, never the selling flow', () => {
    expect(countRefreshTakesByDefault('TR', null, '2026-12-10')).toBe(true);
    expect(countRefreshTakesByDefault('ADJ', null, '2026-12-10')).toBe(true);
    expect(countRefreshTakesByDefault('POS', null, '2026-12-10')).toBe(false);
    expect(countRefreshTakesByDefault('SO', null, '2026-12-10')).toBe(false);
  });

  it('takes a receipt only when its delivery note is not after the count day', () => {
    expect(countRefreshTakesByDefault('GR', '2026-12-09', '2026-12-10')).toBe(true);
    expect(countRefreshTakesByDefault('GR', '2026-12-10', '2026-12-10')).toBe(true);
    expect(countRefreshTakesByDefault('GR', '2026-12-11', '2026-12-10')).toBe(false);
    expect(countRefreshTakesByDefault('GR', null, '2026-12-10')).toBe(false);
  });

  it('moves the expected quantity, below zero when the stock was', () => {
    expect(countRefreshExpected('10', '-4').toFixed()).toBe('6');
    expect(countRefreshExpected('3', '-5').toFixed()).toBe('-2');
  });
});
