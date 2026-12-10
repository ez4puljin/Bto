import { describe, expect, it } from 'vitest';
import { boxesOf, periodRange, signedQty } from './rules';

describe('the stock screen’s rules', () => {
  it('counts a period back from the server’s today, both days inclusive', () => {
    expect(periodRange('TODAY', '2026-12-10')).toEqual({ from: '2026-12-10', to: '2026-12-10' });
    expect(periodRange('WEEK', '2026-12-10')).toEqual({ from: '2026-12-04', to: '2026-12-10' });
    expect(periodRange('MONTH', '2026-12-10')).toEqual({ from: '2026-11-11', to: '2026-12-10' });
  });

  it('always shows a movement’s sign', () => {
    expect(signedQty('24.000')).toEqual({ text: '+24', sign: 1 });
    expect(signedQty('-6.500')).toEqual({ text: '−6.5', sign: -1 });
    expect(signedQty('0.000')).toEqual({ text: '0', sign: 0 });
  });

  it('tells a balance in whole boxes and the rest only when there is a box to tell', () => {
    expect(boxesOf('42.000', '12.000000')).toEqual({ boxes: '3', rest: '6' });
    expect(boxesOf('24.000', '12.000000')).toEqual({ boxes: '2', rest: '0' });
    expect(boxesOf('5.000', '12.000000')).toBeNull();
    expect(boxesOf('42.000', null)).toBeNull();
    expect(boxesOf('42.000', '1.000000')).toBeNull();
    expect(boxesOf('-3.000', '12.000000')).toBeNull();
  });
});
