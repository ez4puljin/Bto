import type { PlanSource } from '../hr';
import { Decimal, type DecimalInput, toMoney, toWholeMnt } from '../money';

/*
 * «Ирцийн суутгал» (ADR-0391): the salary of the planned hours a person missed. The hourly pay is the
 * month's salary over the hours the month plans for them, so a missed shift costs its own hours.
 */

/** ABSENT: nobody came; LATE: came after the grace; UNPAID: an approved unpaid leave. */
export const ATTENDANCE_CUT_KINDS = ['ABSENT', 'LATE', 'UNPAID'] as const;
export type AttendanceCutKind = (typeof ATTENDANCE_CUT_KINDS)[number];

/** A planned day that missed hours. */
export interface AttendanceCutDay {
  date: string;
  kind: AttendanceCutKind;
  minutes: number;
}

/** What a line's cut was computed from, kept on the line. */
export interface AttendanceCutBasis {
  /** The days counted, both included; null when none is counted yet. */
  from: string | null;
  to: string | null;
  /** The minutes the whole month plans for the person. */
  monthMinutes: number;
  missedMinutes: number;
  days: AttendanceCutDay[];
  /** Counted days that follow only the company's general hours: nothing is taken off for them. */
  unplannedDays: number;
}

/**
 * The minutes a month plans for a person. A working day nobody gave a shift counts as the person's
 * usual shift — the average of the typed ones — so an hour costs the same however late the roster
 * was typed. 0 when no day is typed: nothing is taken off then.
 */
export function monthPlanMinutes(days: readonly { source: PlanSource; minutes: number }[]): number {
  const working = days.filter((day) => day.minutes > 0);
  const typed = working.filter((day) => day.source !== 'COMPANY');
  if (typed.length === 0) return 0;
  const minutes = typed.reduce((sum, day) => sum + day.minutes, 0);
  const others = working.length - typed.length;
  return minutes + Math.round((minutes * others) / typed.length);
}

/** What some missed minutes cost: salary × minutes ÷ the month's planned minutes, in whole MNT. */
export function missedPay(
  baseSalary: DecimalInput,
  monthMinutes: number,
  minutes: number,
): Decimal {
  if (monthMinutes <= 0 || minutes <= 0) return new Decimal(0);
  return toWholeMnt(new Decimal(baseSalary).times(minutes).div(monthMinutes));
}

/** The missed days' pay added up, never more than what is paid of the salary. */
export function attendanceCut(
  baseSalary: DecimalInput,
  salaryPaid: DecimalInput,
  basis: Pick<AttendanceCutBasis, 'monthMinutes' | 'days'>,
): Decimal {
  const cut = basis.days.reduce(
    (sum, day) => sum.plus(missedPay(baseSalary, basis.monthMinutes, day.minutes)),
    new Decimal(0),
  );
  return toMoney(Decimal.min(cut, salaryPaid));
}

/** One hour's pay of the month, for the reader. */
export function hourlyPay(baseSalary: DecimalInput, monthMinutes: number): Decimal | null {
  if (monthMinutes <= 0) return null;
  return toMoney(new Decimal(baseSalary).times(60).div(monthMinutes));
}
