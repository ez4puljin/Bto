import { weekdayIndex } from '../hr';
import { Decimal, type DecimalInput } from '../money';
import { addDays } from '../time';
import { type KpiCountedSpan, kpiMonthScore } from './ratings';

/*
 * The measures Bto scores by itself (ADR-0386): the sales plan and the cashiers' race. The numbers
 * come from the tills; what they are worth is decided here, for the api, the web and the staff app.
 */

/** One shop day's net sales. */
export interface DaySales {
  day: string;
  net: DecimalInput;
}

const HUNDRED = new Decimal(100);

/**
 * How much of a plan was sold, in percent with two decimals, rounded down: 99.999 % of a plan never
 * reads as 100 %.
 */
export function planFulfilment(actual: DecimalInput, plan: DecimalInput): Decimal {
  const amount = new Decimal(plan);
  if (amount.lte(0)) return new Decimal(0);
  return Decimal.max(0, new Decimal(actual))
    .times(100)
    .div(amount)
    .toDecimalPlaces(2, Decimal.ROUND_DOWN);
}

/** What must be sold to pass: the plan, or the part of it the position's threshold asks (0 = whole). */
export function planTarget(plan: DecimalInput, thresholdPercent: DecimalInput): Decimal {
  const threshold = new Decimal(thresholdPercent);
  const share = threshold.lte(0) || threshold.gt(100) ? HUNDRED : threshold;
  return new Decimal(plan).times(share).div(100);
}

/**
 * A plan's outcome: met pays whole, not met pays nothing (99.9 % is not met). Unknown (null) while
 * the plan's last day has not passed and the target is not reached yet.
 */
export function planMet(input: {
  actual: DecimalInput;
  plan: DecimalInput;
  thresholdPercent: DecimalInput;
  /** The plan's last day, and today. */
  to: string;
  today: string;
}): boolean | null {
  if (new Decimal(input.actual).gte(planTarget(input.plan, input.thresholdPercent))) return true;
  return input.today > input.to ? false : null;
}

/**
 * The month's score of an item measured over the counted days, for one person: blended with the days
 * earned whole, then shared by the planned workdays of someone who joined or left inside the month.
 */
export function kpiPersonScore(
  measuredPercent: DecimalInput,
  span: Pick<KpiCountedSpan, 'fullDays' | 'monthDays'>,
  share: { days: number; monthDays: number } | null,
  maxPercent = 100,
): Decimal {
  const score = kpiMonthScore(measuredPercent, span, maxPercent);
  if (share === null || share.monthDays <= 0 || share.days >= share.monthDays) return score;
  return score.times(share.days).div(share.monthDays).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

/** A share of a whole in percent, two decimals; everything is right when there was nothing to do. */
export function sharePercent(part: number, whole: number): Decimal {
  if (whole <= 0) return HUNDRED;
  return new Decimal(part).times(100).div(whole).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

type CutSpan = Pick<KpiCountedSpan, 'fullDays' | 'monthDays'>;

/**
 * An amount taken off an item (ADR-0392, ADR-0395): what is taken, and what is left of the counted
 * days in percent. The days earned whole are never touched, so the cut stops where the counted days
 * are worth nothing: 100,000 over 31 days counted from the 23rd can lose 29,032.
 */
export function amountCut(input: { amount: DecimalInput; cut: DecimalInput; span: CutSpan }): {
  total: Decimal;
  percent: Decimal;
} {
  const { fullDays, monthDays } = input.span;
  const counted = new Decimal(input.amount)
    .times(monthDays - fullDays)
    .div(Math.max(1, monthDays))
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  if (counted.lte(0)) return { total: new Decimal(0), percent: HUNDRED };
  const total = Decimal.min(counted, new Decimal(input.cut));
  // Not rounded: the month's score rounds once, or a cut would pay a few tugrik off its amount.
  return { total, percent: HUNDRED.minus(total.times(100).div(counted)) };
}

/** Each thing found takes the item's fixed amount (ADR-0392). */
export function unitCuts(input: {
  amount: DecimalInput;
  each: DecimalInput;
  count: number;
  span: CutSpan;
}): { total: Decimal; percent: Decimal } {
  const { amount, span } = input;
  return amountCut({ amount, cut: new Decimal(input.each).times(input.count), span });
}

/** The average of the parts that are known; null when none is. */
export function averageKnown(parts: readonly (Decimal | null)[]): Decimal | null {
  const known = parts.filter((part) => part !== null);
  if (known.length === 0) return null;
  return known
    .reduce<Decimal>((sum, part) => sum.plus(part), new Decimal(0))
    .div(known.length)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

/** The weekly equipment check: a month asks for four, so a fifth Saturday adds none (ADR-0393). */
export const KPI_WEEKLY_CHECKS = 4;

/** The checks a month asks for out of the weeks passed so far, and how many of them were done. */
export function weeklyChecks(done: number, weeks: number): { done: number; due: number } {
  const due = Math.min(weeks, KPI_WEEKLY_CHECKS);
  return { done: Math.min(done, due), due };
}

/** At most this many prizes in a race. */
export const KPI_RACE_LIMITS = { maxPrizes: 20, maxPercent: 999.99 } as const;
/** A race's score as text: 0 to 999.99, the prize against the item's own amount. */
export const KPI_RACE_PERCENT_PATTERN = /^\d{1,3}(\.\d{1,2})?$/;

export interface RaceEntry {
  userId: number;
  sales: DecimalInput;
}
export interface RaceResult {
  userId: number;
  /** 1 = sold the most; equal sales share a rank. */
  rank: number;
  prize: Decimal;
}

/**
 * The race's prizes by net sales: the first prize to whoever sold the most. People who sold the same
 * share the prizes of their places equally; who sold nothing takes none. More people than prizes:
 * the last ones get nothing.
 */
export function raceResults(
  entries: readonly RaceEntry[],
  prizes: readonly DecimalInput[],
): RaceResult[] {
  const sorted = entries
    .map((entry) => ({ userId: entry.userId, sales: new Decimal(entry.sales) }))
    .sort((a, b) => b.sales.comparedTo(a.sales) || a.userId - b.userId);
  const results: RaceResult[] = [];
  for (let at = 0; at < sorted.length;) {
    const sales = sorted[at]!.sales;
    let end = at + 1;
    while (end < sorted.length && sorted[end]!.sales.eq(sales)) end += 1;
    const pot = prizes
      .slice(at, end)
      .reduce<Decimal>((sum, prize) => sum.plus(prize), new Decimal(0));
    const each = sales.gt(0)
      ? pot.div(end - at).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);
    for (let index = at; index < end; index += 1) {
      results.push({ userId: sorted[index]!.userId, rank: at + 1, prize: each });
    }
    at = end;
  }
  return results;
}

/** Suggested amounts are read off whole hundred thousands. */
const SUGGESTION_STEP = 100_000;
/** Fewer past days than this say nothing about a month. */
export const PLAN_SUGGESTION_MIN_DAYS = 7;

/**
 * What the coming days would bring at the pace of the past ones: every day takes the average of the
 * same weekday before (the average of all days when that weekday has none). `past` holds every
 * calendar day looked at, those without a sale too. In whole tugrik; null when too little is known.
 */
export function projectedSales(
  past: readonly DaySales[],
  from: string,
  to: string,
): Decimal | null {
  if (past.length < PLAN_SUGGESTION_MIN_DAYS || from > to) return null;
  const total = past.reduce<Decimal>((sum, day) => sum.plus(day.net), new Decimal(0));
  if (total.lte(0)) return null;
  const overall = total.div(past.length);
  const byWeekday = Array.from({ length: 7 }, (_, weekday) => {
    const days = past.filter((day) => weekdayIndex(day.day) === weekday);
    return days.length === 0
      ? overall
      : days.reduce<Decimal>((sum, day) => sum.plus(day.net), new Decimal(0)).div(days.length);
  });
  let sum = new Decimal(0);
  for (let day = from; day <= to; day = addDays(day, 1))
    sum = sum.plus(byWeekday[weekdayIndex(day)]!);
  return sum.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
}

/** The amount Bto suggests for a plan: the past pace, on whole hundred thousands. */
export function suggestedPlan(past: readonly DaySales[], from: string, to: string): Decimal | null {
  const projected = projectedSales(past, from, to);
  if (projected === null) return null;
  const rounded = projected
    .div(SUGGESTION_STEP)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
    .times(SUGGESTION_STEP);
  return rounded.gt(0) ? rounded : null;
}
