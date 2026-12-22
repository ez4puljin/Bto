import { daysBetween } from '@tugeel/shared/finance';
import { Decimal } from '@tugeel/shared/money';
import type { DaySales } from '@tugeel/shared/payroll';
import {
  SALES_PLAN_LIMITS,
  type SalesProgressPeriod,
  type SalesProgressState,
} from '@tugeel/shared/pos';
import { addDays, addMonths } from '@tugeel/shared/time';
import type { TillDaySales } from '../pos';

/** A till's days, or one cashier's at it, by day. */
export function salesByDay(
  rows: readonly TillDaySales[],
  tillId: number,
  userId: number | null,
): Map<string, Decimal> {
  const days = new Map<string, Decimal>();
  for (const row of rows) {
    if (row.tillId !== tillId || (userId !== null && row.cashierUserId !== userId)) continue;
    days.set(row.day, (days.get(row.day) ?? new Decimal(0)).plus(row.net));
  }
  return days;
}

export function salesBetween(
  days: ReadonlyMap<string, Decimal>,
  from: string,
  to: string,
): Decimal {
  let sum = new Decimal(0);
  for (const [day, net] of days) if (day >= from && day <= to) sum = sum.plus(net);
  return sum;
}

/**
 * The past days a suggestion reads: up to `pastDays` whole days ending with `until`, from the first
 * day anything was sold (a till opened last week has no quiet month behind it).
 */
export function pastDays(days: ReadonlyMap<string, Decimal>, until: string): DaySales[] {
  const earliest = addDays(until, 1 - SALES_PLAN_LIMITS.pastDays);
  const sold = [...days.keys()].filter((day) => day >= earliest && day <= until).sort();
  const first = sold[0];
  if (first === undefined) return [];
  const past: DaySales[] = [];
  for (let day = first; day <= until; day = addDays(day, 1)) {
    past.push({ day, net: days.get(day) ?? new Decimal(0) });
  }
  return past;
}

/** The days a period covers; WEEK is the last seven with today. */
export function progressRange(
  period: SalesProgressPeriod,
  today: string,
): { from: string; to: string } {
  const monthStart = `${today.slice(0, 7)}-01`;
  switch (period) {
    case 'TODAY':
      return { from: today, to: today };
    case 'WEEK':
      return { from: addDays(today, -6), to: today };
    case 'MONTH':
      return { from: monthStart, to: today };
    case 'LAST_MONTH':
      return { from: addMonths(monthStart, -1), to: addDays(monthStart, -1) };
  }
}

/** What a plan's finished days should have brought by an even pace, today not counted. */
export function expectedByNow(
  plan: { from: string; to: string; amount: Decimal },
  today: string,
): Decimal {
  if (today <= plan.from) return new Decimal(0);
  if (today > plan.to) return plan.amount;
  const passed = daysBetween(plan.from, today);
  return plan.amount
    .times(passed)
    .div(daysBetween(plan.from, plan.to) + 1)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

export function progressState(
  plan: { from: string; to: string; amount: Decimal },
  actual: Decimal,
  today: string,
): SalesProgressState {
  if (actual.gte(plan.amount)) return 'MET';
  if (today > plan.to) return 'MISSED';
  if (today < plan.from) return 'WAITING';
  return actual.gte(expectedByNow(plan, today)) ? 'ON_TRACK' : 'BEHIND';
}
