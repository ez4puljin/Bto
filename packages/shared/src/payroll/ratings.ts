/**
 * «KPI-ийн үнэлгээ» (ADR-0385): a KPI item a person scores daily, weekly or every two weeks is rated
 * «Сайн», «Дунд» or «Муу» once per period, and the month's score is the average of those ratings.
 * The days of a month before the company began counting KPI results count as fully earned.
 */
import { weekdayIndex } from '../hr';
import { Decimal, type DecimalInput, roundHalfUp } from '../money';
import { addDays, daysInMonth } from '../time';

/** The frequencies rated period by period; a longer one is scored once, on the month's run. */
export const KPI_RATED_FREQUENCIES = ['DAILY', 'WEEKLY', 'BIWEEKLY'] as const;
export type KpiRatedFrequency = (typeof KPI_RATED_FREQUENCIES)[number];

export const isRatedFrequency = (frequency: string): frequency is KpiRatedFrequency =>
  (KPI_RATED_FREQUENCIES as readonly string[]).includes(frequency);

/** What an evaluator presses. `NOT_WORKED`: the person was away that period, so it counts nowhere. */
export const KPI_RATING_OUTCOMES = ['GOOD', 'FAIR', 'POOR', 'NOT_WORKED'] as const;
export type KpiRatingOutcome = (typeof KPI_RATING_OUTCOMES)[number];

/** Owner 2026-12-22: «Сайн» pays the whole, «Дунд» half, «Муу» nothing. */
export const KPI_RATING_PERCENT: Record<Exclude<KpiRatingOutcome, 'NOT_WORKED'>, number> = {
  GOOD: 100,
  FAIR: 50,
  POOR: 0,
};

/** «Дунд» and «Муу» say why; the employee reads it. */
export const kpiRatingNeedsComment = (outcome: KpiRatingOutcome): boolean =>
  outcome === 'FAIR' || outcome === 'POOR';

export const KPI_RATING_LIMITS = {
  maxComment: 500,
  /** Photos on one rating. */
  maxPhotos: 5,
  /** Ratings saved by one request («Бүгд Сайн»). */
  maxBatch: 100,
  /** The long side of a rating's photo, pixels. */
  photoSide: 1024,
} as const;

/** The weekly rating's day: Saturday (Monday = 0). */
const RATING_WEEKDAY = 5;

/**
 * The part of a month KPI results are counted for: from `kpiFrom` (the day the company began) to the
 * month's last day; `fullDays` before it are earned whole. Only the days of the person's employment
 * are in either. A month wholly before `kpiFrom` has no counted day.
 */
export interface KpiCountedSpan {
  /** Null when no day of the month is counted. */
  from: string | null;
  to: string;
  fullDays: number;
  /** The month's days the person was employed: `fullDays` and the counted ones. */
  monthDays: number;
}

const dayOf = (date: string): number => Number.parseInt(date.slice(8, 10), 10);

export function kpiCountedSpan(
  month: string,
  kpiFrom: string | null,
  employment: { from: string | null; to: string | null } = { from: null, to: null },
): KpiCountedSpan {
  let first = `${month}-01`;
  let to = `${month}-${String(daysInMonth(month)).padStart(2, '0')}`;
  if (employment.from !== null && employment.from > first && employment.from <= to) {
    first = employment.from;
  }
  if (employment.to !== null && employment.to < to && employment.to >= first) to = employment.to;
  const monthDays = dayOf(to) - dayOf(first) + 1;
  if (kpiFrom === null || kpiFrom <= first) return { from: first, to, fullDays: 0, monthDays };
  if (kpiFrom > to) return { from: null, to, fullDays: monthDays, monthDays };
  return { from: kpiFrom, to, fullDays: dayOf(kpiFrom) - dayOf(first), monthDays };
}

/** One period to rate: the days it covers and the day it is rated on (its key). */
export interface KpiRatingPeriod {
  /** The day the rating is due and stored under: the day itself, or the Saturday closing the week. */
  date: string;
  /** The first day the period covers (a week: the Sunday before it). */
  from: string;
}

/**
 * The periods of a frequency whose rating day lies between two dates, both included, oldest first. A
 * week runs from Sunday to the Saturday it is rated on and belongs to that Saturday's month; every
 * two weeks = the month's second and fourth Saturday.
 */
export function kpiRatingPeriods(
  frequency: KpiRatedFrequency,
  from: string,
  to: string,
): KpiRatingPeriod[] {
  const periods: KpiRatingPeriod[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    if (frequency === 'DAILY') {
      periods.push({ date, from: date });
      continue;
    }
    if (weekdayIndex(date) !== RATING_WEEKDAY) continue;
    if (frequency === 'WEEKLY') {
      periods.push({ date, from: addDays(date, -6) });
      continue;
    }
    const nth = Math.ceil(Number.parseInt(date.slice(8, 10), 10) / 7);
    if (nth === 2 || nth === 4) periods.push({ date, from: addDays(date, -13) });
  }
  return periods;
}

/** The average of the ratings given, two decimals; null when none counts. */
export function kpiRatingAverage(outcomes: readonly KpiRatingOutcome[]): Decimal | null {
  const counted = outcomes.filter((outcome) => outcome !== 'NOT_WORKED');
  if (counted.length === 0) return null;
  const sum = counted.reduce((total, outcome) => total + KPI_RATING_PERCENT[outcome], 0);
  return roundHalfUp(new Decimal(sum).div(counted.length), 2);
}

/**
 * The month's score from what was measured over its counted days: the days before the company began
 * counting are worth 100 %, the rest what was measured. With 22 of 31 days full and 50 % measured:
 * (22 × 100 + 9 × 50) ÷ 31 = 85.48 %. Only a race's prize may be worth more than 100 % (`maxPercent`).
 */
export function kpiMonthScore(
  measuredPercent: DecimalInput,
  span: Pick<KpiCountedSpan, 'fullDays' | 'monthDays'>,
  maxPercent = 100,
): Decimal {
  const measured = Decimal.max(0, Decimal.min(maxPercent, new Decimal(measuredPercent)));
  if (span.fullDays <= 0) return roundHalfUp(measured, 2);
  if (span.fullDays >= span.monthDays) return new Decimal(100);
  return roundHalfUp(
    measured
      .times(span.monthDays - span.fullDays)
      .plus(span.fullDays * 100)
      .div(span.monthDays),
    2,
  );
}

/** What the score of a KPI item was computed from. */
export const KPI_BASIS_KINDS = [
  'RATINGS',
  'SALES_PLAN',
  'SALES_RACE',
  // ADR-0392: a fixed amount off per till void or edited receipt line.
  'UNIT_CUTS',
  // The share of received goods nobody corrected.
  'ACCURACY',
  // The counter rated on the spot and by video.
  'SHELF',
  // The days whose camera checks were complete.
  'DAYS_DONE',
  // ADR-0393: the weeks whose equipment check the floor organiser confirmed.
  'WEEKS_DONE',
  // The stocktakes the person was called to, by how they took part.
  'COUNTS',
  // ADR-0395: outages and overstock charged to the person, each with an amount typed by hand.
  'CHARGES',
] as const;
export type KpiBasisKind = (typeof KPI_BASIS_KINDS)[number];

/** The sales plan an item was measured against (ADR-0386). */
export interface KpiPlanBasis {
  /** The till's name; `own`: the person's own plan, not the whole till's. */
  place: string;
  own: boolean;
  from: string;
  to: string;
  amount: string;
  /** Net sales in the plan's days so far. */
  actual: string;
  /** Percent of the plan sold, rounded down. */
  percent: string;
  /** Null while the plan runs and is not reached. */
  met: boolean | null;
}

/** The person's place in the race (ADR-0386). */
export interface KpiRaceBasis {
  rank: number;
  of: number;
  sales: string;
  prize: string;
  /** False while the month still runs. */
  final: boolean;
}

/** ADR-0392: what each thing found costs, and how many were found in the counted days. */
export interface KpiCutsBasis {
  count: number;
  each: string;
  /** Taken off the item: count × each, never more than the counted days are worth. */
  total: string;
}

/** The goods received in the counted days, and those the floor organiser did not correct. */
export interface KpiAccuracyBasis {
  right: number;
  all: number;
}

/** A seller's counter: the organiser's ratings on the spot, and those of the day's video. */
export interface KpiShelfBasis {
  workedDays: number;
  /** Days rated on the spot, and their average percent; null when none was. */
  reviewedDays: number;
  reviewPercent: string | null;
  /** Worked days without a video: each is «Муу». */
  daysWithoutVideo: number;
  ratedVideoDays: number;
  videoPercent: string | null;
}

/** The days a job was due and those it was done in full. */
export interface KpiDaysBasis {
  done: number;
  due: number;
}

/** ADR-0393: the weekly checks asked for so far, and those the floor organiser confirmed. */
export interface KpiWeeksBasis {
  done: number;
  due: number;
}

/** The stocktakes the person was called to; how they took part is in `good`, `fair` and `poor`. */
export interface KpiCountsBasis {
  /** Those already marked. */
  all: number;
  absent: number;
}

/** ADR-0395: the goods charged to the person in the counted days and what they took off the item. */
export interface KpiChargesBasis {
  outages: number;
  overstock: number;
  /** Never more than the counted days are worth. */
  total: string;
}

/** What a payslip's KPI item was computed from, kept on the item (jsonb) for whoever asks why. */
export interface KpiBasis {
  kind: KpiBasisKind;
  /** The counted days; null = the whole month came before KPI results are counted. */
  from: string | null;
  to: string;
  fullDays: number;
  monthDays: number;
  good: number;
  fair: number;
  poor: number;
  notWorked: number;
  /** Periods the person worked and nobody rated yet: approval waits for them. */
  missing: number;
  /** What was measured over the counted days; null while unknown. */
  measuredPercent: string | null;
  /** The planned workdays of someone who joined or left inside the month, when they shared the score. */
  share?: { days: number; monthDays: number } | null;
  plan?: KpiPlanBasis | null;
  race?: KpiRaceBasis | null;
  cuts?: KpiCutsBasis | null;
  accuracy?: KpiAccuracyBasis | null;
  shelf?: KpiShelfBasis | null;
  days?: KpiDaysBasis | null;
  weeks?: KpiWeeksBasis | null;
  counts?: KpiCountsBasis | null;
  charges?: KpiChargesBasis | null;
}

export interface KpiRatingsInput {
  /** Every rating given for the item in the counted days. */
  outcomes: readonly KpiRatingOutcome[];
  /** Periods up to today the person worked that have no rating. */
  missing: number;
  /** Periods of the counted days in all, and those still ahead. */
  periods: number;
  upcoming: number;
}

/**
 * A rated item's month score with its basis. A month wholly before the start is full, and so are
 * counted days without a rating day (the last two days of a month, rated weekly). Without a rating
 * that counts the score is unknown (null): ratings are waiting, still ahead, or the person never
 * punched in and somebody has to say so. Every period rated «Ажиллаагүй» is 0.
 */
export function kpiRatingsScore(
  span: KpiCountedSpan,
  input: KpiRatingsInput,
): { scorePercent: Decimal | null; basis: KpiBasis } {
  const count = (outcome: KpiRatingOutcome) =>
    input.outcomes.filter((value) => value === outcome).length;
  const average = kpiRatingAverage(input.outcomes);
  const nothing =
    input.periods === 0
      ? new Decimal(100)
      : input.missing > 0 || input.upcoming > 0 || input.outcomes.length === 0
        ? null
        : new Decimal(0);
  const measured = span.from === null ? null : (average ?? nothing);
  const basis: KpiBasis = {
    kind: 'RATINGS',
    from: span.from,
    to: span.to,
    fullDays: span.fullDays,
    monthDays: span.monthDays,
    good: count('GOOD'),
    fair: count('FAIR'),
    poor: count('POOR'),
    notWorked: count('NOT_WORKED'),
    missing: span.from === null ? 0 : input.missing,
    measuredPercent: measured?.toString() ?? null,
  };
  if (span.from === null) return { scorePercent: new Decimal(100), basis };
  return {
    scorePercent: measured === null ? null : kpiMonthScore(measured, span),
    basis,
  };
}
