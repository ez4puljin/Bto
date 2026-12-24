import type { KpiRatingOutcome } from '@tugeel/shared/payroll';
import type { Me } from '../api/session';
import { weekdayOf } from '../dates/dates';
import type { Tone } from '../ui/staff-kit';
import { mayRateEveryone } from './logic';
import type { RatingEntry, RatingInput, RatingsMonth } from './ratings-api';

// «KPI-ийн үнэлгээ» (ADR-0385): the pure parts, tested without a phone.

export const OUTCOME_TONE: Record<KpiRatingOutcome, Tone> = {
  GOOD: 'ok',
  FAIR: 'warn',
  POOR: 'bad',
  NOT_WORKED: 'neutral',
};

/** Whose ratings a list holds: what this person rates, or everyone's (HR). */
export type RatingsScope = 'MINE' | 'ALL';

/** Whether this person gives this rating: its evaluator or HR, and nobody about themselves. */
export function mayRate(
  me: Pick<Me, 'id' | 'permissions'>,
  entry: Pick<RatingEntry, 'userId' | 'evaluatorUserId'>,
): boolean {
  return entry.userId !== me.id && (entry.evaluatorUserId === me.id || mayRateEveryone(me));
}

/** One entry's address inside the app and its React key. */
export const ratingKey = (entry: Pick<RatingEntry, 'userId' | 'itemKey' | 'date'>): string =>
  `${entry.userId}:${entry.itemKey}:${entry.date}`;

export interface RatingGroup {
  key: string;
  first: RatingEntry;
  entries: RatingEntry[];
}

/** A day (or a week) with its items, each with the people it is rated for. */
export interface RatingPeriod {
  key: string;
  first: RatingEntry;
  groups: RatingGroup[];
}

/** The entries by period, then by item, in the server's order (newest first). */
export function ratingPeriods(entries: readonly RatingEntry[]): RatingPeriod[] {
  const periods = new Map<string, RatingPeriod>();
  for (const entry of entries) {
    const at = `${entry.date}:${entry.frequency}`;
    const period = periods.get(at) ?? { key: at, first: entry, groups: [] };
    periods.set(at, period);
    const key = `${at}:${entry.itemName}`;
    const group = period.groups.find((one) => one.key === key);
    if (group) group.entries.push(entry);
    else period.groups.push({ key, first: entry, entries: [entry] });
  }
  return [...periods.values()];
}

/**
 * How far each item of each period is rated, by the group's key: out of those who worked (or were
 * rated all the same), whatever the list shows at the moment.
 */
export function ratingProgress(
  entries: readonly RatingEntry[],
): ReadonlyMap<string, { rated: number; total: number }> {
  return new Map(
    ratingPeriods(entries).flatMap((period) =>
      period.groups.map((group) => {
        const rated = group.entries.filter((entry) => entry.rating !== null).length;
        const waiting = group.entries.filter((entry) => entry.due).length;
        return [group.key, { rated, total: rated + waiting }] as const;
      }),
    ),
  );
}

/** The people whose name or position holds what was typed; nothing typed keeps everyone. */
export function searchedRatings(entries: readonly RatingEntry[], search: string): RatingEntry[] {
  const words = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...entries];
  return entries.filter((entry) => {
    const text = `${entry.fullName} ${entry.position}`.toLocaleLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/**
 * A month as it stands once these ratings are saved, drawn before the server has answered: the
 * button pressed on a slow line is filled at once.
 */
export function withRatings(
  month: RatingsMonth,
  inputs: readonly RatingInput[],
  by: { name: string; at: string },
): RatingsMonth {
  const given = new Map(inputs.map((input) => [ratingKey(input), input]));
  const entries = month.entries.map((entry): RatingEntry => {
    const input = given.get(ratingKey(entry));
    if (!input) return entry;
    return {
      ...entry,
      due: false,
      rating: {
        id: entry.rating?.id ?? 0,
        userId: entry.userId,
        itemKey: entry.itemKey,
        date: entry.date,
        outcome: input.outcome,
        comment: input.comment ?? null,
        ratedByName: by.name,
        ratedAt: by.at,
        photos: entry.rating?.photos ?? [],
        history: entry.rating?.history ?? [],
      },
    };
  });
  return {
    ...month,
    entries,
    pending: month.closed ? 0 : entries.filter((entry) => entry.due).length,
  };
}

const dotted = (date: string): string => date.replaceAll('-', '.');
const part = (date: string, at: 1 | 2): number => Number.parseInt(date.split('-')[at] ?? '', 10);

/** The i18n key and values that say which days an entry covers. */
export function periodText(entry: Pick<RatingEntry, 'frequency' | 'from' | 'date'>) {
  const values = { from: dotted(entry.from), date: dotted(entry.date) };
  if (entry.frequency === 'DAILY') return { key: 'payroll.ratings.dayPeriod', values } as const;
  return entry.frequency === 'WEEKLY'
    ? ({ key: 'payroll.ratings.weekPeriod', values } as const)
    : ({ key: 'payroll.ratings.biweekPeriod', values } as const);
}

/** 0 = Sunday … 6 = Saturday, as `weekdaysLong` has them. */
type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** A day as a person says it: the month, the day and the weekday's place in `weekdaysLong`. */
export function dayParts(date: string): { month: number; day: number; weekday: Weekday } {
  return { month: part(date, 1), day: part(date, 2), weekday: weekdayOf(date) as Weekday };
}

/** «2026-12» one month earlier or later. */
export function shiftMonth(month: string, by: -1 | 1): string {
  const [year = 0, number = 1] = month.split('-').map((one) => Number.parseInt(one, 10));
  const index = year * 12 + (number - 1) + by;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}
