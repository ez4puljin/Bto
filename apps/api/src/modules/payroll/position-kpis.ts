import { randomUUID } from 'node:crypto';
import { Decimal } from '@tugeel/shared/money';
import {
  hasKpiUnitCut,
  isAutomaticKpiSource,
  KPI_EVALUATOR_KINDS,
  KPI_FREQUENCIES,
  KPI_RULES,
  KPI_SOURCES,
  type KpiEvaluatorKind,
  type KpiFrequency,
  type KpiRule,
  type KpiSource,
  kpiDueInMonth,
  kpiEarned,
  kpiPaidMonthly,
  KPI_RACE_LIMITS,
  PAYROLL_LIMITS,
  PAYROLL_PERCENT_PATTERN,
  splitKpiAmount,
} from '@tugeel/shared/payroll';
import { invalid } from '../../common/errors/app-error';
import { amountOf, type KpiSheetItem } from './kpi-sheet';

/** The key of the run's single KPI item (ADR-0359 #4); no position item may take it. */
export const SINGLE_KPI_KEY = 'kpi';

/** One KPI item of a position as it is stored (jsonb) and sent (ADR-0378 #2). */
export interface PositionKpiItem {
  /** Stable for the life of the item: the payslip's item carries the same key. */
  key: string;
  name: string;
  source: KpiSource;
  /** Money as text with two decimals: what a full score pays for one period. */
  amount: string;
  sort: number;
  /** A percent 0–100 as text; a score below it earns nothing. `0` = no threshold. */
  thresholdPercent: string;
  evaluatorKind: KpiEvaluatorKind;
  /** The named employee when `evaluatorKind` is USER, else null. */
  evaluatorUserId: number | null;
  frequency: KpiFrequency;
  rule: KpiRule;
  /** SALES_RACE: the prizes by rank, money as text (ADR-0386 #5); empty for every other source. */
  prizes: string[];
  /** TILL_VOIDS, RECEIPT_EDITS: what each thing found takes off (ADR-0392); null for the rest. */
  unitCut: string | null;
}

export interface PositionKpiItemInput {
  key?: string | null;
  name: string;
  source: KpiSource;
  amount: string;
  sort?: number | null;
  thresholdPercent: string;
  evaluatorKind: KpiEvaluatorKind;
  evaluatorUserId?: number | null;
  frequency: KpiFrequency;
  rule?: KpiRule | null;
  prizes?: readonly string[] | null;
  unitCut?: string | null;
}

/**
 * A position's items checked and cleaned: named, an amount, a threshold 0–100, a known evaluator,
 * frequency and rule, keys unique, at most one attendance item. An automatic source is scored by
 * Bto (`AUTO`) and by nobody else; a person scores only a `MANUAL` item; `USER` names an employee
 * of `knownUserIds`; an automatic item is monthly; every item is worth an amount above zero. Any
 * number of items (ADR-0378 #6). Ordered by `sort`, then as given.
 */
export function checkedPositionItems(
  raw: readonly PositionKpiItemInput[],
  knownUserIds: ReadonlySet<number>,
  path = 'items',
): PositionKpiItem[] {
  const keys = new Set<string>();
  let attendance = 0;
  const items = raw.map((item, index): PositionKpiItem => {
    const at = `${path}[${index}]`;
    const name = item.name.trim();
    if (name.length === 0) throw invalid(`${at}.name`, 'isNotEmpty', 'a KPI item needs a name');
    if ([...name].length > PAYROLL_LIMITS.maxName) {
      throw invalid(`${at}.name`, 'maxLength', `at most ${PAYROLL_LIMITS.maxName} characters`);
    }
    if (!KPI_SOURCES.includes(item.source)) {
      throw invalid(`${at}.source`, 'isIn', KPI_SOURCES.join(', '));
    }
    if (!KPI_EVALUATOR_KINDS.includes(item.evaluatorKind)) {
      throw invalid(`${at}.evaluatorKind`, 'isIn', KPI_EVALUATOR_KINDS.join(', '));
    }
    if (!KPI_FREQUENCIES.includes(item.frequency)) {
      throw invalid(`${at}.frequency`, 'isIn', KPI_FREQUENCIES.join(', '));
    }
    const rule = item.rule ?? 'SCORE';
    if (!KPI_RULES.includes(rule)) throw invalid(`${at}.rule`, 'isIn', KPI_RULES.join(', '));
    if (!PAYROLL_PERCENT_PATTERN.test(item.thresholdPercent)) {
      throw invalid(`${at}.thresholdPercent`, 'isPercent', '0 to 100, two decimals');
    }
    const automatic = isAutomaticKpiSource(item.source);
    if (automatic !== (item.evaluatorKind === 'AUTO')) {
      throw invalid(
        `${at}.evaluatorKind`,
        'matchesSource',
        'an automatic source is scored by Bto (AUTO); a person scores a MANUAL item',
      );
    }
    // An automatic score is the month's own (the attendance of that month), never a period's.
    if (automatic && item.frequency !== 'MONTHLY') {
      throw invalid(`${at}.frequency`, 'monthlyOnly', 'an automatic item is scored every month');
    }
    const prizes = checkedPrizes(`${at}.prizes`, item);
    const unitCut = checkedUnitCut(`${at}.unitCut`, item);
    if (item.source === 'ATTENDANCE') attendance += 1;
    let evaluatorUserId: number | null = null;
    if (item.evaluatorKind === 'USER') {
      const userId = item.evaluatorUserId ?? null;
      if (userId === null || !knownUserIds.has(userId)) {
        throw invalid(`${at}.evaluatorUserId`, 'exists', 'name the employee who scores this item');
      }
      evaluatorUserId = userId;
    }
    const key = item.key?.trim() ? item.key.trim() : randomUUID();
    if (key.length > 64) throw invalid(`${at}.key`, 'maxLength', 'at most 64 characters');
    if (key === SINGLE_KPI_KEY) {
      throw invalid(`${at}.key`, 'reserved', `"${SINGLE_KPI_KEY}" is the single KPI item's key`);
    }
    if (keys.has(key)) throw invalid(`${at}.key`, 'unique', 'a key is used once on a position');
    keys.add(key);
    const amount = amountOf(`${at}.amount`, item.amount);
    // An item worth nothing would still wait for a score and hold the month's approval.
    if (amount.lte(0)) throw invalid(`${at}.amount`, 'isPositive', 'an item is worth an amount');
    return {
      key,
      name,
      source: item.source,
      amount: amount.toFixed(2),
      sort: Number.isInteger(item.sort) ? (item.sort as number) : index,
      thresholdPercent: new Decimal(item.thresholdPercent).toString(),
      evaluatorKind: item.evaluatorKind,
      evaluatorUserId,
      frequency: item.frequency,
      rule,
      prizes,
      unitCut,
    };
  });
  if (attendance > 1) {
    throw invalid(path, 'oneAttendance', 'a position has at most one attendance item');
  }
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => a.item.sort - b.item.sort || a.index - b.index)
    .map(({ item }) => item);
}

/** A race's prizes, the first place first and none bigger than the one before; nothing else has any. */
function checkedPrizes(at: string, item: PositionKpiItemInput): string[] {
  const given = item.prizes ?? [];
  if (item.source !== 'SALES_RACE') return [];
  if (given.length === 0) throw invalid(at, 'arrayNotEmpty', 'a race pays at least one prize');
  if (given.length > KPI_RACE_LIMITS.maxPrizes) {
    throw invalid(at, 'arrayMaxSize', `at most ${KPI_RACE_LIMITS.maxPrizes} prizes`);
  }
  const own = amountOf(`${at}.amount`, item.amount);
  const amounts = given.map((prize, index) => amountOf(`${at}[${index}]`, prize));
  amounts.forEach((amount, index) => {
    const before = amounts[index - 1];
    if (before && amount.gt(before)) {
      throw invalid(`${at}[${index}]`, 'descending', 'a lower place never pays more');
    }
    if (amount.times(100).gt(own.times(KPI_RACE_LIMITS.maxPercent))) {
      throw invalid(`${at}[${index}]`, 'max', 'a prize is under ten times the item’s amount');
    }
  });
  return amounts.map((amount) => amount.toFixed(2));
}

/** What each void or edited line costs: above zero and at most the item's own amount. */
function checkedUnitCut(at: string, item: PositionKpiItemInput): string | null {
  if (!hasKpiUnitCut(item.source)) return null;
  const given = item.unitCut?.trim() ?? '';
  if (given === '') throw invalid(at, 'isNotEmpty', 'say how much each one takes off');
  const cut = amountOf(at, given);
  if (cut.lte(0)) throw invalid(at, 'isPositive', 'each one takes something off');
  if (cut.gt(item.amount)) throw invalid(at, 'max', 'at most the item’s own amount');
  return cut.toFixed(2);
}

/** The stored jsonb read back; rows written by this module only, so a light shape check suffices. */
export function storedPositionItems(value: unknown): PositionKpiItem[] {
  if (!Array.isArray(value)) return [];
  return (value as PositionKpiItem[]).map((item) => ({
    key: String(item.key),
    name: String(item.name),
    source: item.source,
    amount: new Decimal(item.amount).toFixed(2),
    sort: item.sort,
    thresholdPercent: new Decimal(item.thresholdPercent ?? 0).toString(),
    evaluatorKind: item.evaluatorKind,
    evaluatorUserId: item.evaluatorUserId ?? null,
    frequency: item.frequency,
    rule: item.rule ?? 'SCORE',
    prizes: (item.prizes ?? []).map(String),
    unitCut: item.unitCut ?? null,
  }));
}

/** What a full score of every monthly item pays: the KPI amount a holder's salary takes. */
export function monthlyKpiTotal(items: readonly PositionKpiItem[]): Decimal {
  return items
    .filter((item) => kpiPaidMonthly(item.frequency))
    .reduce<Decimal>((sum, item) => sum.plus(item.amount), new Decimal(0));
}

/**
 * The KPI items of one employee's payslip for a month (ADR-0378 #4), or null when the position
 * defines nothing that applies and the single KPI item of ADR-0359 #4 stays.
 *
 * - The employee's own KPI amount (`payroll_salaries`, ADR-0359 #1) is split over the position's
 *   monthly items by their defined amounts: equal to them when the salary was taken from the
 *   position, in proportion when HR gave this person another amount. The parts always add up to it.
 * - An item of a longer period is on the run of the month that closes the period, at its defined
 *   amount, on top of the monthly KPI amount.
 * - `managerUserId` is the employee's «Шууд дарга»: who scores a manager-scored item.
 */
export function positionSheet(
  items: readonly PositionKpiItem[],
  kpiAmount: string,
  month: string,
  managerUserId: number | null,
): KpiSheetItem[] | null {
  const monthly = items.filter((item) => kpiPaidMonthly(item.frequency));
  const periodic = items.filter(
    (item) => !kpiPaidMonthly(item.frequency) && kpiDueInMonth(item.frequency, month),
  );
  const split = monthlyKpiTotal(items).gt(0);
  if (!split && periodic.length === 0) return null;
  const evaluatorOf = (item: PositionKpiItem): number | null =>
    item.evaluatorKind === 'MANAGER'
      ? managerUserId
      : item.evaluatorKind === 'USER'
        ? item.evaluatorUserId
        : null;
  const toSheet = (item: PositionKpiItem, amount: Decimal): KpiSheetItem => ({
    key: item.key,
    name: item.name,
    source: item.source,
    amount: amount.toFixed(2),
    sort: item.sort,
    thresholdPercent: item.thresholdPercent,
    evaluatorKind: item.evaluatorKind,
    evaluatorUserId: evaluatorOf(item),
    frequency: item.frequency,
    rule: item.rule,
  });
  const sheet: KpiSheetItem[] = [];
  if (split && new Decimal(kpiAmount).gt(0)) {
    const parts = splitKpiAmount(
      kpiAmount,
      monthly.map((item) => item.amount),
    );
    monthly.forEach((item, index) => sheet.push(toSheet(item, parts[index] ?? new Decimal(0))));
  }
  for (const item of periodic) sheet.push(toSheet(item, new Decimal(item.amount)));
  return sheet;
}

/** The plan and the race already say what passes: the threshold is part of the measure (ADR-0386). */
const passesByItself = (source: KpiSource): boolean =>
  source === 'SALES_PLAN' || source === 'SALES_RACE';

/** What an item pays for a score: nothing below its threshold, the race up to its first prize. */
export const itemEarned = (
  item: {
    source: KpiSource;
    amount: Decimal | string;
    thresholdPercent?: Decimal | string | null;
  },
  score: Decimal,
): Decimal =>
  kpiEarned(
    item.amount,
    score,
    passesByItself(item.source) ? null : (item.thresholdPercent ?? null),
    item.source === 'SALES_RACE' ? KPI_RACE_LIMITS.maxPercent : 100,
  );
