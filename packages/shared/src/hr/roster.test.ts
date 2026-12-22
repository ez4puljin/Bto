import { describe, expect, it } from 'vitest';
import {
  type CoverOnDay,
  type DayPlan,
  missedMinutes,
  planOfSchedule,
  planOfShift,
  planOnDate,
  sameDayPlan,
  shiftProblem,
  weekStart,
} from './index';

const MORNING = { start: '09:00', end: '16:00', breakMinutes: 0 };
const EVENING = { start: '16:00', end: '22:00', breakMinutes: 0 };
const plan = planOfShift(MORNING);
const leave = (over: Partial<CoverOnDay>): CoverOnDay => ({
  group: 'NOT_WORKED',
  wholeDay: false,
  minutes: 0,
  paid: true,
  ...over,
});
const missed = (over: Partial<Parameters<typeof missedMinutes>[0]>) =>
  missedMinutes({ plan, came: true, lateMinutes: 0, requests: [], ...over });

describe('the shift roster (ADR-0391)', () => {
  it('checks a shift', () => {
    expect(shiftProblem(MORNING)).toBeNull();
    expect(shiftProblem({ ...MORNING, start: '9:00' })).toBe('time');
    expect(shiftProblem({ ...MORNING, end: '09:00' })).toBe('afterStart');
    expect(shiftProblem({ ...MORNING, breakMinutes: 420 })).toBe('break');
    expect(planOfShift({ ...MORNING, breakMinutes: 30 }).minutes).toBe(390);
  });

  it('puts a typed day over the weekly schedule on that date alone', () => {
    const week = planOfSchedule({
      workStart: '09:00',
      workEnd: '18:00',
      graceMinutes: 10,
      workdays: '1111100',
    });
    const evening = planOfShift(EVENING);
    const roster = new Map<string, DayPlan | null>([
      ['2030-01-05', evening],
      ['2030-01-07', null],
    ]);
    // 2030-01-05 is a Saturday, 2030-01-07 a Monday.
    expect(planOnDate(week, roster, '2030-01-05')).toEqual(evening);
    expect(planOnDate(week, roster, '2030-01-07')).toBeNull();
    expect(planOnDate(week, roster, '2030-01-08')?.start).toBe('09:00');
    expect(planOnDate(week, roster, '2030-01-06')).toBeNull();
    expect(weekStart('2030-01-06')).toBe('2029-12-31');
    expect(weekStart('2030-01-07')).toBe('2030-01-07');
    expect(sameDayPlan(evening, planOfShift(EVENING))).toBe(true);
    expect(sameDayPlan(evening, null)).toBe(false);
  });

  it('counts the hours a day misses', () => {
    expect(missed({})).toBe(0);
    expect(missed({ lateMinutes: 30 })).toBe(30);
    expect(missed({ came: false })).toBe(420);
    expect(missed({ plan: null, came: false })).toBe(0);
  });

  it('does not count approved paid leave, a trip or time off for overtime', () => {
    expect(missed({ came: false, requests: [leave({ wholeDay: true })] })).toBe(0);
    expect(missed({ came: false, requests: [leave({ group: 'WORKED', wholeDay: true })] })).toBe(0);
    expect(missed({ came: false, requests: [leave({ minutes: 120 })] })).toBe(300);
    expect(
      missed({ lateMinutes: 110, requests: [leave({ group: 'OVERTIME_LEAVE', minutes: 120 })] }),
    ).toBe(0);
    // Overtime is no cover for an absence.
    expect(missed({ came: false, requests: [leave({ group: 'OVERTIME', minutes: 420 })] })).toBe(
      420,
    );
  });

  it('counts unpaid leave as missed', () => {
    expect(missed({ came: false, requests: [leave({ wholeDay: true, paid: false })] })).toBe(420);
    expect(missed({ requests: [leave({ minutes: 60, paid: false })] })).toBe(60);
    expect(missed({ lateMinutes: 50, requests: [leave({ minutes: 60, paid: false })] })).toBe(60);
    // Someone who came on their unpaid day off is paid for the day.
    expect(missed({ requests: [leave({ wholeDay: true, paid: false })] })).toBe(0);
  });
});
