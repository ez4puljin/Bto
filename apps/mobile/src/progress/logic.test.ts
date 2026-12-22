import { describe, expect, it } from 'vitest';
import { chartColumns, labelled, ownFirst, percentText, shareOf } from './logic';

describe('the sales progress screen', () => {
  it('reads percents and shares', () => {
    expect(percentText('62.50')).toBe('62.5%');
    expect(percentText('100.00')).toBe('100%');
    expect(shareOf('50', '200')).toBe(0.25);
    expect(shareOf('300', '200')).toBe(1);
    expect(shareOf('-5', '200')).toBe(0);
    expect(shareOf('5', '0')).toBe(0);
  });

  it('stacks the tills against the tallest column, a net return drawn as nothing', () => {
    expect(
      chartColumns(['09', '10'], [{ nets: ['300.00', '50.00'] }, { nets: ['100.00', '-10.00'] }]),
    ).toEqual([
      { point: '09', total: '400.00', shares: [0.75, 0.25] },
      { point: '10', total: '40.00', shares: [0.125, 0] },
    ]);
    expect(chartColumns(['09'], [{ nets: ['0.00'] }])[0]?.shares).toEqual([0]);
  });

  it('labels every column of a week and every fifth of a month', () => {
    expect([0, 1, 6].map((index) => labelled(index, 7))).toEqual([true, true, true]);
    expect([0, 1, 5].map((index) => labelled(index, 31))).toEqual([true, false, true]);
  });

  it('puts the person’s own hall first', () => {
    const rows = [
      { id: 1, mine: false },
      { id: 2, mine: true },
    ];
    expect(ownFirst(rows).map((row) => row.id)).toEqual([2, 1]);
  });
});
