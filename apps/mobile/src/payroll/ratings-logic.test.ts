import { describe, expect, it } from 'vitest';
import type { RatingEntry } from './ratings-api';
import { periodText, ratingGroups, ratingKey, shiftMonth } from './ratings-logic';

const entry = (over: Partial<RatingEntry>): RatingEntry => ({
  userId: 1,
  fullName: 'Сараа',
  positionId: 1,
  position: 'Худалдагч',
  itemKey: 'clean',
  itemName: 'Цэвэр байдал',
  frequency: 'DAILY',
  evaluatorUserId: 9,
  evaluatorName: null,
  date: '2026-12-26',
  from: '2026-12-26',
  worked: true,
  due: true,
  rating: null,
  ...over,
});

describe('the ratings on the phone', () => {
  it('gathers people under one period and item, across positions', () => {
    const entries = [
      entry({ userId: 1 }),
      // The same item on another position has its own key.
      entry({ userId: 2, itemKey: 'clean-2', due: false }),
      entry({ userId: 1, date: '2026-12-25', from: '2026-12-25' }),
      entry({ userId: 1, itemKey: 'orders', itemName: 'Даалгавар', frequency: 'WEEKLY' }),
    ];
    expect(ratingGroups(entries, false).map((group) => group.entries.length)).toEqual([2, 1, 1]);
    expect(ratingGroups(entries, true).map((group) => group.entries.length)).toEqual([1, 1, 1]);
    expect(ratingKey(entry({}))).toBe('1:clean:2026-12-26');
  });

  it('says which days a rating covers', () => {
    expect(periodText(entry({}))).toEqual({
      key: 'payroll.ratings.dayPeriod',
      values: { from: '2026.12.26', date: '2026.12.26' },
    });
    expect(periodText(entry({ frequency: 'WEEKLY', from: '2026-12-20' }))).toMatchObject({
      key: 'payroll.ratings.weekPeriod',
      values: { from: '2026.12.20' },
    });
    expect(periodText(entry({ frequency: 'BIWEEKLY' })).key).toBe('payroll.ratings.biweekPeriod');
  });

  it('moves over a year’s end', () => {
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2027-01', -1)).toBe('2026-12');
    expect(shiftMonth('2026-12', -1)).toBe('2026-11');
  });
});
