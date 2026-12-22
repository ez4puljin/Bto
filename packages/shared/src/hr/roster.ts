import { addDays } from '../time';
import { minutesOf, TIME_PATTERN, weekdayIndex } from './index';
import type { DayPlan, RequestGroup, WeekPlan } from './workforce';

/*
 * «Ээлжийн хуваарь» (ADR-0391): the shift a person works on one date, typed by the one who leads
 * them. A typed day stands over the person's weekly schedule on that date alone; two people swap
 * days by request. The api, the web and the staff app share these rules.
 */

export const ROSTER_LIMITS = {
  /** A page of the roster and one save cover at most this many days. */
  maxDays: 42,
  /** One save writes at most this many cells. */
  maxCells: 600,
  /** Days this old may still be corrected; older ones belong to closed months. */
  maxPastDays: 62,
  maxFutureDays: 92,
  maxShifts: 12,
  maxShiftName: 30,
  maxBreakMinutes: 180,
  maxNote: 300,
} as const;

/** The hours of a shift. */
export interface ShiftHours {
  start: string;
  end: string;
  breakMinutes: number;
}

/** A named shift the roster is painted with («Өглөө», «Орой»). */
export interface RosterShift extends ShiftHours {
  name: string;
}

/** The store's two shifts until someone changes them (owner 2026-12-22). */
export const DEFAULT_ROSTER_SHIFTS: readonly RosterShift[] = [
  { name: 'Өглөө', start: '09:00', end: '16:00', breakMinutes: 0 },
  { name: 'Орой', start: '16:00', end: '22:00', breakMinutes: 0 },
];

/** Where a day's plan comes from: typed on the roster, the person's own schedule, the company's. */
export const PLAN_SOURCES = ['ROSTER', 'OWN', 'COMPANY'] as const;
export type PlanSource = (typeof PLAN_SOURCES)[number];

/**
 * PENDING_PEER: waits for the colleague; PENDING_MANAGER: agreed, waits for the leader; APPROVED:
 * the two days changed hands; REJECTED by either; CANCELLED by the one who asked.
 */
export const SWAP_STATUSES = [
  'PENDING_PEER',
  'PENDING_MANAGER',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
] as const;
export type SwapStatus = (typeof SWAP_STATUSES)[number];

/** Why these hours cannot be a shift, or null when they can. */
export function shiftProblem(shift: ShiftHours): 'time' | 'afterStart' | 'break' | null {
  if (!TIME_PATTERN.test(shift.start) || !TIME_PATTERN.test(shift.end)) return 'time';
  const span = minutesOf(shift.end) - minutesOf(shift.start);
  if (span <= 0) return 'afterStart';
  if (
    !Number.isInteger(shift.breakMinutes) ||
    shift.breakMinutes < 0 ||
    shift.breakMinutes > ROSTER_LIMITS.maxBreakMinutes ||
    shift.breakMinutes >= span
  ) {
    return 'break';
  }
  return null;
}

/** A shift as the day's plan the attendance rules read. */
export function planOfShift(shift: ShiftHours): DayPlan {
  return {
    start: shift.start,
    end: shift.end,
    breakMinutes: shift.breakMinutes,
    minutes: minutesOf(shift.end) - minutesOf(shift.start) - shift.breakMinutes,
    flexible: false,
  };
}

/** The dates typed for one person: a plan, or null for a day off. */
export type RosterDays = ReadonlyMap<string, DayPlan | null>;

/** What a date asks of a person: the typed day when there is one, else the weekly schedule's. */
export function planOnDate(week: WeekPlan, roster: RosterDays, date: string): DayPlan | null {
  const typed = roster.get(date);
  return typed === undefined ? (week[weekdayIndex(date)] ?? null) : typed;
}

/** Monday of the week a date is in. */
export function weekStart(date: string): string {
  return addDays(date, -weekdayIndex(date));
}

export function sameDayPlan(a: DayPlan | null, b: DayPlan | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.start === b.start &&
    a.end === b.end &&
    a.breakMinutes === b.breakMinutes &&
    a.minutes === b.minutes
  );
}

/** An approved request on a day, for the hours the day misses. */
export interface CoverOnDay {
  group: RequestGroup;
  wholeDay: boolean;
  minutes: number;
  /** Hours of this type are paid: they are not taken off the salary. */
  paid: boolean;
}

/**
 * The minutes a planned day misses (ADR-0391): the whole plan when nobody came, else how late the
 * person was (after the grace); approved paid leave, trips and time off cover them, and unpaid
 * leave counts as missed even between punches. A day off misses nothing.
 */
export function missedMinutes(input: {
  plan: DayPlan | null;
  came: boolean;
  lateMinutes: number;
  requests: readonly CoverOnDay[];
}): number {
  const planned = input.plan?.minutes ?? 0;
  if (planned === 0) return 0;
  const away = input.requests.filter(
    (request) =>
      request.group === 'NOT_WORKED' ||
      request.group === 'OVERTIME_LEAVE' ||
      request.group === 'WORKED',
  );
  const covered = away
    .filter((request) => request.paid)
    .reduce((sum, request) => sum + (request.wholeDay ? planned : request.minutes), 0);
  const missing = input.came ? Math.min(input.lateMinutes, planned) : planned;
  // An unpaid whole day someone worked all the same is worked.
  const unpaid = away
    .filter((request) => !request.paid && !(request.wholeDay && input.came))
    .reduce((sum, request) => sum + (request.wholeDay ? planned : request.minutes), 0);
  return Math.min(planned, Math.max(missing - covered, unpaid, 0));
}
