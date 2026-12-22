import { describe, expect, it } from 'vitest';
import { attendanceCut, hourlyPay, missedPay, monthPlanMinutes } from './index';

describe('the attendance cut (ADR-0391)', () => {
  // 182 planned hours in the month.
  const month = { monthMinutes: 182 * 60 };

  const missing = (...minutes: number[]) => ({
    ...month,
    days: minutes.map((each, index) => ({
      date: `2026-12-0${index + 1}`,
      kind: 'ABSENT' as const,
      minutes: each,
    })),
  });

  it('takes the missed hours at the month’s hourly pay, each day in whole MNT', () => {
    expect(hourlyPay('910000', month.monthMinutes)?.toFixed(2)).toBe('5000.00');
    expect(attendanceCut('910000', '910000', missing(420)).toFixed(2)).toBe('35000.00');
    expect(attendanceCut('910000', '910000', missing(30)).toFixed(2)).toBe('2500.00');
    expect(missedPay('1000000', month.monthMinutes, 420).toFixed(2)).toBe('38462.00');
    // The days a reader adds up are the total they see.
    expect(attendanceCut('1000000', '1000000', missing(420, 420, 420)).toFixed(2)).toBe(
      '115386.00',
    );
  });

  it('counts a working day without a shift as the usual shift', () => {
    const shift = (minutes: number) => ({ source: 'ROSTER' as const, minutes });
    const general = { source: 'COMPANY' as const, minutes: 540 };
    expect(monthPlanMinutes([shift(420), shift(420), shift(0)])).toBe(840);
    expect(monthPlanMinutes([general, general, shift(420), shift(360), shift(0)])).toBe(1560);
    expect(monthPlanMinutes([{ source: 'OWN', minutes: 480 }, general])).toBe(960);
    expect(monthPlanMinutes([general, general])).toBe(0);
  });

  it('never takes more than the salary paid, nor anything without a plan', () => {
    expect(attendanceCut('910000', '20000', missing(420)).toFixed(2)).toBe('20000.00');
    expect(attendanceCut('910000', '910000', { ...missing(420), monthMinutes: 0 }).isZero()).toBe(
      true,
    );
    expect(attendanceCut('910000', '910000', missing()).isZero()).toBe(true);
    expect(hourlyPay('910000', 0)).toBeNull();
  });
});
