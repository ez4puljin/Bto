import type { KpiRatingOutcome } from '@tugeel/shared/payroll';
import type { Tone } from '../ui/staff-kit';
import type { RatingEntry } from './ratings-api';

// «KPI-ийн үнэлгээ» (ADR-0385): the pure parts, tested without a phone.

export const OUTCOME_TONE: Record<KpiRatingOutcome, Tone> = {
  GOOD: 'ok',
  FAIR: 'warn',
  POOR: 'bad',
  NOT_WORKED: 'neutral',
};

/** One entry's address inside the app and its React key. */
export const ratingKey = (entry: Pick<RatingEntry, 'userId' | 'itemKey' | 'date'>): string =>
  `${entry.userId}:${entry.itemKey}:${entry.date}`;

export interface RatingGroup {
  key: string;
  first: RatingEntry;
  entries: RatingEntry[];
}

/** The entries by period and item, in the server's order (newest first). */
export function ratingGroups(entries: readonly RatingEntry[], onlyDue: boolean): RatingGroup[] {
  const groups = new Map<string, RatingGroup>();
  for (const entry of entries) {
    if (onlyDue && !entry.due) continue;
    const key = `${entry.date}:${entry.frequency}:${entry.itemName}`;
    const group = groups.get(key);
    if (group) group.entries.push(entry);
    else groups.set(key, { key, first: entry, entries: [entry] });
  }
  return [...groups.values()];
}

const dotted = (date: string): string => date.replaceAll('-', '.');

/** The i18n key and values that say which days an entry covers. */
export function periodText(entry: Pick<RatingEntry, 'frequency' | 'from' | 'date'>) {
  const values = { from: dotted(entry.from), date: dotted(entry.date) };
  if (entry.frequency === 'DAILY') return { key: 'payroll.ratings.dayPeriod', values } as const;
  return entry.frequency === 'WEEKLY'
    ? ({ key: 'payroll.ratings.weekPeriod', values } as const)
    : ({ key: 'payroll.ratings.biweekPeriod', values } as const);
}

/** «2026-12» one month earlier or later. */
export function shiftMonth(month: string, by: -1 | 1): string {
  const [year = 0, number = 1] = month.split('-').map((part) => Number.parseInt(part, 10));
  const index = year * 12 + (number - 1) + by;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}
