import { describe, expect, it } from 'vitest';
import type { RatingEntry, RatingsMonth } from './ratings-api';
import {
  dayParts,
  mayRate,
  periodText,
  ratingKey,
  ratingPeriods,
  ratingProgress,
  searchedRatings,
  shiftMonth,
  withRatings,
} from './ratings-logic';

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
  it('gathers a period’s items, and people under one item across positions', () => {
    const entries = [
      entry({ userId: 1 }),
      // The same item on another position has its own key.
      entry({ userId: 2, itemKey: 'clean-2', due: false }),
      entry({ userId: 1, date: '2026-12-25', from: '2026-12-25' }),
      entry({ userId: 1, itemKey: 'orders', itemName: 'Даалгавар', frequency: 'WEEKLY' }),
    ];
    const periods = ratingPeriods(entries);
    // The day, the day before, and the week the day closes: a week is its own period.
    expect(periods.map((period) => [period.first.date, period.first.frequency])).toEqual([
      ['2026-12-26', 'DAILY'],
      ['2026-12-25', 'DAILY'],
      ['2026-12-26', 'WEEKLY'],
    ]);
    expect(periods.map((period) => period.groups.map((group) => group.entries.length))).toEqual([
      [2],
      [1],
      [1],
    ]);
    expect(ratingKey(entry({}))).toBe('1:clean:2026-12-26');
  });

  it('counts an item’s progress over who worked, not over what the list shows', () => {
    const rating = {
      id: 1,
      userId: 2,
      itemKey: 'clean',
      date: '2026-12-26',
      outcome: 'GOOD' as const,
      comment: null,
      ratedByName: null,
      ratedAt: '2026-12-26T08:00:00.000Z',
      photos: [],
      history: [],
    };
    const progress = ratingProgress([
      entry({}),
      entry({ userId: 2, due: false, rating }),
      entry({ userId: 3, worked: false, due: false }),
    ]);
    expect([...progress.values()]).toEqual([{ rated: 1, total: 2 }]);
  });

  it('lets the evaluator and HR rate, and nobody themselves', () => {
    const me = (id: number, permissions: string[]) =>
      ({ id, permissions }) as unknown as Parameters<typeof mayRate>[0];
    expect(mayRate(me(9, []), entry({}))).toBe(true);
    expect(mayRate(me(8, []), entry({}))).toBe(false);
    expect(mayRate(me(8, ['hr.payroll.manage']), entry({}))).toBe(true);
    // Seeing or scoring the payroll is not rating in another's place.
    expect(mayRate(me(8, ['hr.payroll.view', 'hr.payroll.score']), entry({}))).toBe(false);
    expect(mayRate(me(1, ['hr.payroll.manage']), entry({ userId: 1 }))).toBe(false);
  });

  it('finds a person by any part of the name or the position', () => {
    const people = [entry({}), entry({ userId: 2, fullName: 'Бат Дорж', position: 'Касс' })];
    const found = (search: string) => searchedRatings(people, search).map((one) => one.userId);
    expect(found('')).toEqual([1, 2]);
    expect(found('  дорж бат ')).toEqual([2]);
    expect(found('КАСС')).toEqual([2]);
    expect(found('байхгүй')).toEqual([]);
  });

  it('shows a rating before the server has answered, and leaves the others', () => {
    const month: RatingsMonth = {
      month: '2026-12',
      today: '2026-12-26',
      kpiFrom: null,
      closed: false,
      pending: 2,
      entries: [entry({}), entry({ userId: 2 })],
    };
    const by = { name: 'Дулмаа', at: '2026-12-26T08:00:00.000Z' };
    const next = withRatings(
      month,
      [{ userId: 1, itemKey: 'clean', date: '2026-12-26', outcome: 'FAIR', comment: 'Тоостой' }],
      by,
    );
    expect(next.pending).toBe(1);
    expect(next.entries[0]).toMatchObject({
      due: false,
      rating: { outcome: 'FAIR', comment: 'Тоостой', ratedByName: 'Дулмаа', photos: [] },
    });
    expect(next.entries[1]).toBe(month.entries[1]);
    // The list on the screen is untouched until it is replaced: a refusal puts it back.
    expect(month.entries[0]?.rating).toBeNull();
  });

  it('says a day by its month, day and weekday', () => {
    expect(dayParts('2026-12-24')).toEqual({ month: 12, day: 24, weekday: 4 });
    expect(dayParts('2026-12-27').weekday).toBe(0);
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
