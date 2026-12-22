import { Decimal } from '@tugeel/shared/money';
import type { DaySales } from '@tugeel/shared/payroll';
import { SALES_PLAN_LIMITS } from '@tugeel/shared/pos';
import { addDays } from '@tugeel/shared/time';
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
