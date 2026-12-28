import type { SalesProgressPeriod } from '@tugeel/shared/pos';
import { addDays, addMonths } from '@tugeel/shared/time';
import { type DateRange, daysIn, monthEnd } from './report-periods';

/** What a period's sales are measured against. */
export interface ProgressComparison {
  /** The days of the period that have a counterpart: the whole period, or its later part. */
  current: DateRange;
  previous: DateRange;
  /** While the period still runs its last day is compared up to the same hour. */
  sameHour: boolean;
}

/** The days a period covers; WEEK is the last seven with today. */
export function progressDays(period: SalesProgressPeriod, today: string): DateRange {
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

/** Where the earlier period begins: a week before a day or a week, a month before a month. */
export function earlierStart(period: SalesProgressPeriod, from: string): string {
  return period === 'TODAY' || period === 'WEEK' ? addDays(from, -7) : addMonths(from, -1);
}

/**
 * The same days a week earlier (a day or a week, so weekday stands against weekday) or a month
 * earlier. Bto's own sales begin on `since`: where the earlier days start before it, both sides
 * lose the same first days; null when nothing of the earlier period is known.
 */
export function progressComparison(
  period: SalesProgressPeriod,
  today: string,
  since: string | null,
): ProgressComparison | null {
  const current = progressDays(period, today);
  const running = current.to === today;
  const from = earlierStart(period, current.from);
  let previous: DateRange;
  let sameHour = running;
  if (period === 'TODAY' || period === 'WEEK') {
    previous = { from, to: addDays(current.to, -7) };
  } else {
    const end = monthEnd(from);
    const day = `${from.slice(0, 8)}${current.to.slice(8)}`;
    // The 31st against a month of 30 days: that whole month.
    previous = { from, to: running && day <= end ? day : end };
    sameHour = running && day <= end;
  }
  if (since === null || since > previous.to) return null;
  if (since <= previous.from) return { current, previous, sameHour };
  const missing = daysIn({ from: previous.from, to: since }) - 1;
  const compared = addDays(current.from, missing);
  if (compared > current.to) return null;
  return {
    current: { from: compared, to: current.to },
    previous: { from: since, to: previous.to },
    sameHour,
  };
}
