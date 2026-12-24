/**
 * A turn's pay (ADR-0402): the holders of a position paid outside the month (ADR-0400) work in turns
 * that a handover stocktake closes, and are paid when the turn ends. Owner 2026-12-25: one turn pays
 * the whole fixed salary and the whole KPI amount, however many days it had.
 */
import { daysBetween } from '../finance';
import { Decimal, type DecimalInput, toMoney } from '../money';
import type { KpiCountedSpan } from './ratings';

/** A month's run holds everybody; a turn's run holds one person. */
export const PAYROLL_RUN_KINDS = ['MONTH', 'TURN'] as const;
export type PayrollRunKind = (typeof PAYROLL_RUN_KINDS)[number];

export const PAYROLL_TURN_LIMITS = {
  /** The longest turn, as long as a time report reads: a mistyped month is caught. */
  maxDays: 62,
  /** Days without a punch that part two turns when Bto suggests where one began. */
  gapDays: 4,
  /** How far back the suggestion looks for a person who was never paid by the turn. */
  lookBackDays: 60,
} as const;

/** The days a turn had, both ends counted. */
export const turnDays = (from: string, to: string): number => daysBetween(from, to) + 1;

/** The month a turn's pay, insurance and tax belong to: the one its last day is in. */
export const turnMonth = (to: string): string => to.slice(0, 7);

/**
 * The days of a turn KPI results are counted for, as `kpiCountedSpan` does for a month: the days
 * before the company began counting are earned whole, and `monthDays` is the turn's length.
 */
export function kpiTurnSpan(from: string, to: string, kpiFrom: string | null): KpiCountedSpan {
  const monthDays = turnDays(from, to);
  if (kpiFrom === null || kpiFrom <= from) return { from, to, fullDays: 0, monthDays };
  if (kpiFrom > to) return { from: null, to, fullDays: monthDays, monthDays };
  return { from: kpiFrom, to, fullDays: daysBetween(from, kpiFrom), monthDays };
}

/** A sales plan as a turn reads it: its days and its amount. */
export interface TurnPlan {
  from: string;
  to: string;
  amount: DecimalInput;
}

/**
 * What the approved plans ask of some days: each plan's amount by the share of its days that fall
 * inside. Null when a day has no plan, because the turn cannot be judged by it.
 */
export function turnPlanTarget(
  plans: readonly TurnPlan[],
  from: string,
  to: string,
): { amount: Decimal; parts: { from: string; to: string }[] } | null {
  let covered = 0;
  let amount = new Decimal(0);
  const parts: { from: string; to: string }[] = [];
  for (const plan of [...plans].sort((a, b) => a.from.localeCompare(b.from))) {
    const first = plan.from > from ? plan.from : from;
    const last = plan.to < to ? plan.to : to;
    if (first > last) continue;
    const days = turnDays(first, last);
    covered += days;
    amount = amount.plus(new Decimal(plan.amount).times(days).div(turnDays(plan.from, plan.to)));
    parts.push({ from: first, to: last });
  }
  return covered < turnDays(from, to) ? null : { amount: toMoney(amount), parts };
}

/** The unbroken stretches of the days a person worked, oldest first: each reads as one turn. */
export function workedStretches(
  days: readonly string[],
  gapDays: number = PAYROLL_TURN_LIMITS.gapDays,
): { from: string; to: string; days: number }[] {
  const stretches: { from: string; to: string; days: number }[] = [];
  for (const day of [...new Set(days)].sort()) {
    const last = stretches.at(-1);
    if (last && daysBetween(last.to, day) <= gapDays) {
      last.to = day;
      last.days += 1;
    } else stretches.push({ from: day, to: day, days: 1 });
  }
  return stretches;
}
