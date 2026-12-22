import { describe, expect, it } from 'vitest';
import {
  kpiCountedSpan,
  kpiMonthScore,
  kpiRatingAverage,
  kpiRatingNeedsComment,
  kpiRatingPeriods,
  kpiRatingsScore,
} from './index';

describe('the counted part of a month', () => {
  it('is the whole month without a start, and none of it before the start', () => {
    expect(kpiCountedSpan('2026-12', null)).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
      fullDays: 0,
      monthDays: 31,
    });
    expect(kpiCountedSpan('2027-01', '2026-12-23').fullDays).toBe(0);
    expect(kpiCountedSpan('2026-11', '2026-12-23')).toMatchObject({
      from: null,
      fullDays: 30,
      monthDays: 30,
    });
  });

  it('keeps the days before a start inside the month as full', () => {
    expect(kpiCountedSpan('2026-12', '2026-12-23')).toEqual({
      from: '2026-12-23',
      to: '2026-12-31',
      fullDays: 22,
      monthDays: 31,
    });
  });

  it('counts only the days the person was employed', () => {
    const joined = (from: string) => kpiCountedSpan('2026-12', '2026-12-23', { from, to: null });
    expect(joined('2026-12-11')).toMatchObject({ fullDays: 12, monthDays: 21 });
    // Came after the start: no day of theirs is full for nothing.
    expect(joined('2026-12-27')).toMatchObject({ from: '2026-12-27', fullDays: 0, monthDays: 5 });
    expect(joined('2024-01-01')).toMatchObject({ fullDays: 22, monthDays: 31 });
    const left = (to: string) => kpiCountedSpan('2026-12', '2026-12-23', { from: null, to });
    expect(left('2026-12-20')).toMatchObject({ from: null, fullDays: 20, monthDays: 20 });
    expect(left('2026-12-25')).toMatchObject({ from: '2026-12-23', to: '2026-12-25' });
  });
});

describe('the rating periods', () => {
  const dates = (frequency: 'DAILY' | 'WEEKLY' | 'BIWEEKLY', from: string, to: string) =>
    kpiRatingPeriods(frequency, from, to).map((period) => [period.from, period.date]);

  it('are the days, the Saturdays, and the second and fourth Saturday', () => {
    expect(dates('DAILY', '2026-12-30', '2026-12-31')).toEqual([
      ['2026-12-30', '2026-12-30'],
      ['2026-12-31', '2026-12-31'],
    ]);
    expect(dates('WEEKLY', '2026-12-23', '2026-12-31')).toEqual([['2026-12-20', '2026-12-26']]);
    expect(dates('WEEKLY', '2027-01-01', '2027-01-31').map(([, date]) => date)).toEqual([
      '2027-01-02',
      '2027-01-09',
      '2027-01-16',
      '2027-01-23',
      '2027-01-30',
    ]);
    expect(dates('BIWEEKLY', '2027-01-01', '2027-01-31')).toEqual([
      ['2026-12-27', '2027-01-09'],
      ['2027-01-10', '2027-01-23'],
    ]);
  });
});

describe('a rated item’s month score', () => {
  const whole = kpiCountedSpan('2027-01', null);
  const december = kpiCountedSpan('2026-12', '2026-12-23');
  const nothing = { outcomes: [], missing: 0, periods: 0, upcoming: 0 };

  it('averages good, fair and poor and leaves out the days away', () => {
    expect(kpiRatingAverage(['GOOD', 'FAIR', 'POOR'])?.toString()).toBe('50');
    expect(kpiRatingAverage(['GOOD', 'GOOD', 'FAIR'])?.toString()).toBe('83.33');
    expect(kpiRatingAverage(['GOOD', 'NOT_WORKED'])?.toString()).toBe('100');
    expect(kpiRatingAverage(['NOT_WORKED'])).toBeNull();
    expect(kpiRatingNeedsComment('GOOD')).toBe(false);
    expect(kpiRatingNeedsComment('FAIR')).toBe(true);
    expect(kpiRatingNeedsComment('POOR')).toBe(true);
  });

  it('blends the full days with the measured ones', () => {
    expect(kpiMonthScore('0', december).toString()).toBe('70.97');
    expect(kpiMonthScore('50', december).toString()).toBe('85.48');
    expect(kpiMonthScore('100', december).toString()).toBe('100');
    expect(kpiMonthScore('130', whole).toString()).toBe('100');
  });

  it('is unknown while nothing is rated and something still can be', () => {
    const waiting = kpiRatingsScore(whole, { ...nothing, missing: 2, periods: 5 });
    expect(waiting.scorePercent).toBeNull();
    expect(waiting.basis).toMatchObject({ missing: 2, measuredPercent: null });
    expect(kpiRatingsScore(whole, { ...nothing, periods: 5, upcoming: 5 }).scorePercent).toBeNull();
    // Every period has passed without a punch: a person says so, it is never 0 by itself.
    expect(kpiRatingsScore(whole, { ...nothing, periods: 5 }).scorePercent).toBeNull();
    expect(
      kpiRatingsScore(whole, {
        ...nothing,
        outcomes: ['NOT_WORKED'],
        periods: 5,
      }).scorePercent?.toString(),
    ).toBe('0');
    // No rating day in the counted days at all.
    expect(kpiRatingsScore(december, nothing).scorePercent?.toString()).toBe('100');
  });

  it('keeps what it was computed from', () => {
    const result = kpiRatingsScore(december, {
      outcomes: ['GOOD', 'POOR', 'NOT_WORKED'],
      missing: 1,
      periods: 9,
      upcoming: 5,
    });
    expect(result.scorePercent?.toString()).toBe('85.48');
    expect(result.basis).toEqual({
      kind: 'RATINGS',
      from: '2026-12-23',
      to: '2026-12-31',
      fullDays: 22,
      monthDays: 31,
      good: 1,
      fair: 0,
      poor: 1,
      notWorked: 1,
      missing: 1,
      measuredPercent: '50',
    });
    const before = kpiRatingsScore(kpiCountedSpan('2026-11', '2026-12-23'), nothing);
    expect(before.scorePercent?.toString()).toBe('100');
    expect(before.basis).toMatchObject({ from: null, missing: 0 });
  });
});
