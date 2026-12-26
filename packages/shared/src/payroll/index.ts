/**
 * Payroll with KPI evaluation (ADR-0235): the rules the api, the web and the staff app share.
 *
 * A month's pay = fixed salary (split by the planned workdays for someone who joined or left inside
 * the month) + every KPI item's earned amount (+ taxable additions) = gross;
 * minus the employee's social insurance and income tax where they apply, minus the advances and
 * the other deductions, plus the additions that are not taxed = net. A KPI item is worth a fixed
 * amount and earns the percent it was scored (0–100). The attendance item's percent comes from the
 * time report: days attended ÷ planned workdays, minus a penalty per late day.
 *
 * Money is MNT with two decimals, rounded HALF_UP (the project's rule); a percent has at most two
 * decimals, and the attendance ratio is rounded to ONE decimal before the penalty (the owner's
 * example: 20 ÷ 22 = 90.9 %, − 4 % = 86.9 %, of 200,000 = 173,800).
 */
import { weekdayIndex } from '../hr';
import { Decimal, type DecimalInput, roundHalfUp, toMoney } from '../money';
import { addDays, daysInMonth } from '../time';

export * from './attendance-cut';
export * from './measures';
export * from './ratings';
export * from './turns';

/**
 * The library of measures (ADR-0385): where a KPI item's score comes from. `MANUAL` = a person;
 * every other source is Bto's own data. A measure whose reading is not built yet is scored by hand
 * on the month's run, so a position is defined once and its items never change name or amount.
 */
export const KPI_SOURCES = [
  'ATTENDANCE',
  'MANUAL',
  // The month's sales plan of a till's location or of a cashier: met = 100 %, else 0.
  'SALES_PLAN',
  // The cashiers' race: a pool shared by rank.
  'SALES_RACE',
  // The display, the labels and the cleanliness of a seller's counter: on the spot and by video.
  'SHELF_REVIEW',
  // Out-of-stock and overstocked goods charged to an employee by the floor organiser.
  'STOCK_ORDERING',
  // Taking part in the stocktakes.
  'STOCK_COUNTS',
  // The share of received goods whose price and count nobody had to correct.
  'RECEIVING_ACCURACY',
  // Goods taken off a till's screen with an approval.
  'TILL_VOIDS',
  // Goods receipts edited after they were booked.
  'RECEIPT_EDITS',
  // The camera operator's checks of the till's sales and voids.
  'CAMERA_CHECKS',
  // The weekly check of the store's equipment.
  'EQUIPMENT_CHECKS',
] as const;
export type KpiSource = (typeof KPI_SOURCES)[number];
/** Scored from Bto's data; an item of these names no person as its evaluator. */
export const isAutomaticKpiSource = (source: KpiSource): boolean => source !== 'MANUAL';
/** The measures Bto reads today; an item of another automatic source waits for a hand-typed score. */
export const BUILT_KPI_SOURCES: readonly KpiSource[] = [
  'ATTENDANCE',
  'SALES_PLAN',
  'SALES_RACE',
  'SHELF_REVIEW',
  'RECEIVING_ACCURACY',
  'TILL_VOIDS',
  'RECEIPT_EDITS',
  'CAMERA_CHECKS',
  'EQUIPMENT_CHECKS',
  'STOCK_COUNTS',
  'STOCK_ORDERING',
];
export const isBuiltKpiSource = (source: KpiSource): boolean => BUILT_KPI_SOURCES.includes(source);
/** Sources that take a fixed amount off the item for each thing found (ADR-0392). */
export const KPI_UNIT_CUT_SOURCES: readonly KpiSource[] = ['TILL_VOIDS', 'RECEIPT_EDITS'];
export const hasKpiUnitCut = (source: KpiSource): boolean => KPI_UNIT_CUT_SOURCES.includes(source);

/** ADR-0359 #10: HR sends a DRAFT for review; the accountant approves it from REVIEW. */
export const PAYROLL_RUN_STATUSES = ['DRAFT', 'REVIEW', 'APPROVED'] as const;
export type PayrollRunStatus = (typeof PAYROLL_RUN_STATUSES)[number];

export const PAYROLL_ADJUSTMENT_KINDS = ['ADDITION', 'DEDUCTION'] as const;
export type PayrollAdjustmentKind = (typeof PAYROLL_ADJUSTMENT_KINDS)[number];

export const PAYROLL_LIMITS = {
  maxName: 80,
  maxNote: 300,
  maxBrackets: 12,
  /** One amount (a salary, an item, an advance): below a hundred million. */
  maxAmount: '99999999.99',
  maxScores: 500,
} as const;

/** `1234.5`, `1234.50`, `0`: an amount as text, never negative, at most two decimals. */
export const PAYROLL_AMOUNT_PATTERN = /^\d{1,8}(\.\d{1,2})?$/;
/** A percent as text: 0–100 with at most two decimals. */
export const PAYROLL_PERCENT_PATTERN = /^(100(\.0{1,2})?|\d{1,2}(\.\d{1,2})?)$/;
export const PAYROLL_MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export const isPayrollMonth = (value: string): boolean => PAYROLL_MONTH_PATTERN.test(value);

/**
 * When a salary change applies (ADR-0359 #1): from this month (its draft line is recomputed; refused
 * once the month's run is approved) or from the next month.
 */
export const PAYROLL_SALARY_EFFECTIVE = ['THIS_MONTH', 'NEXT_MONTH'] as const;
export type PayrollSalaryEffective = (typeof PAYROLL_SALARY_EFFECTIVE)[number];

/** The banks offered for an employee's account until HR edits the list (ADR-0359 #3). */
export const PAYROLL_DEFAULT_BANKS: readonly string[] = [
  'Хаан банк',
  'Голомт банк',
  'Худалдаа хөгжлийн банк',
  'Төрийн банк',
  'Хас банк',
  'Капитрон банк',
  'Богд банк',
  'М банк',
  'Ариг банк',
  'Тээвэр хөгжлийн банк',
  'Үндэсний хөрөнгө оруулалтын банк',
  'Чингис хаан банк',
];

export const PAYROLL_BANK_LIMITS = { maxBanks: 40, maxBankName: 80, maxHolder: 120 } as const;

/** An account number as typed: spaces and dashes dropped, letters upper-cased. */
export const normalizeBankAccount = (value: string): string =>
  value.replace(/[\s-]/g, '').toUpperCase();

/** 8–20 digits, or an IBAN of Mongolia (`MN` and digits). Checked on the normalized value. */
export const isBankAccount = (value: string): boolean =>
  /^\d{8,20}$/.test(value) || /^MN\d{10,30}$/.test(value);

/** What an audit line or a list for someone without the right shows: the last four digits. */
export const maskBankAccount = (value: string): string =>
  value.length <= 4 ? value : `••••${value.slice(-4)}`;

/** A register number (РД) as typed: spaces dropped, letters upper-cased. */
export const normalizeRegisterNo = (value: string): string =>
  value.replace(/\s/g, '').toLocaleUpperCase('mn');

/** Two Cyrillic letters and eight digits, as on the Mongolian ID card (ADR-0359 #11). */
export const isRegisterNo = (value: string): boolean => /^[А-ЯЁӨҮ]{2}\d{8}$/.test(value);

/** The first and last day of a `YYYY-MM` month. */
export function payrollMonthRange(month: string): { from: string; to: string } {
  return { from: `${month}-01`, to: `${month}-${String(daysInMonth(month)).padStart(2, '0')}` };
}

/**
 * One step of the income-tax credit table: a month's taxable income up to `upTo` (inclusive; null
 * = everything above) earns `credit` off the tax.
 */
export interface PayrollTaxCreditBracket {
  upTo: string | null;
  credit: string;
}

/** The rates HR keeps (ADR-0235 #6); every value is text so it travels as it is stored. */
export interface PayrollSettings {
  /** Percent taken off the attendance score for each late day. */
  latePenaltyPercent: string;
  /** The employee's social insurance, percent of gross. */
  employeeSiPercent: string;
  /** The employer's share, percent of the same base; a cost, never deducted from the employee. */
  employerSiPercent: string;
  minimumWage: string;
  /** The insurance base is capped at this many minimum wages. */
  siCapMultiplier: string;
  /** Personal income tax, percent of gross minus the employee's insurance. */
  pitPercent: string;
  /** The monthly tax credit by taxable income, lowest first; the last step may be open (`upTo` null). */
  pitCredits: PayrollTaxCreditBracket[];
}

/**
 * Mongolia's rates as of 2026 (the owner edits them on the settings page): insurance 11.5 % and
 * 12.5 %, minimum wage 792,000, the base capped at ten minimum wages, income tax 10 %, and the
 * credit of 240,000 a year stepping down to nothing above 36 million a year, per month here.
 */
export const DEFAULT_PAYROLL_SETTINGS: PayrollSettings = {
  latePenaltyPercent: '2',
  employeeSiPercent: '11.5',
  employerSiPercent: '12.5',
  minimumWage: '792000',
  siCapMultiplier: '10',
  pitPercent: '10',
  pitCredits: [
    { upTo: '500000', credit: '20000' },
    { upTo: '1000000', credit: '18000' },
    { upTo: '1500000', credit: '16000' },
    { upTo: '2000000', credit: '14000' },
    { upTo: '2500000', credit: '12000' },
    { upTo: '3000000', credit: '10000' },
    { upTo: null, credit: '0' },
  ],
};

export type PayrollSettingsCheck =
  { ok: true; settings: PayrollSettings } | { ok: false; path: string; detail: string };

const percentOk = (value: string): boolean =>
  PAYROLL_PERCENT_PATTERN.test(value) && new Decimal(value).lte(100);

/** The settings checked and cleaned: percents 0–100, amounts in range, the credit steps rising. */
export function checkPayrollSettings(raw: PayrollSettings): PayrollSettingsCheck {
  for (const key of [
    'latePenaltyPercent',
    'employeeSiPercent',
    'employerSiPercent',
    'pitPercent',
  ] as const) {
    if (!percentOk(raw[key])) return { ok: false, path: key, detail: '0 to 100, two decimals' };
  }
  if (!PAYROLL_AMOUNT_PATTERN.test(raw.minimumWage)) {
    return { ok: false, path: 'minimumWage', detail: 'an amount with at most two decimals' };
  }
  if (
    !/^\d{1,3}(\.\d{1,2})?$/.test(raw.siCapMultiplier) ||
    new Decimal(raw.siCapMultiplier).lte(0)
  ) {
    return { ok: false, path: 'siCapMultiplier', detail: 'above 0, two decimals' };
  }
  if (raw.pitCredits.length > PAYROLL_LIMITS.maxBrackets) {
    return { ok: false, path: 'pitCredits', detail: `at most ${PAYROLL_LIMITS.maxBrackets} steps` };
  }
  let previous: Decimal | null = null;
  for (const [index, step] of raw.pitCredits.entries()) {
    const path = `pitCredits[${index}]`;
    if (!PAYROLL_AMOUNT_PATTERN.test(step.credit)) {
      return { ok: false, path: `${path}.credit`, detail: 'an amount with at most two decimals' };
    }
    if (step.upTo === null) {
      if (index !== raw.pitCredits.length - 1) {
        return { ok: false, path: `${path}.upTo`, detail: 'only the last step is open' };
      }
      continue;
    }
    if (!PAYROLL_AMOUNT_PATTERN.test(step.upTo)) {
      return { ok: false, path: `${path}.upTo`, detail: 'an amount with at most two decimals' };
    }
    const upTo = new Decimal(step.upTo);
    if (previous !== null && upTo.lte(previous)) {
      return { ok: false, path: `${path}.upTo`, detail: 'above the step before it' };
    }
    previous = upTo;
  }
  return {
    ok: true,
    settings: {
      latePenaltyPercent: new Decimal(raw.latePenaltyPercent).toString(),
      employeeSiPercent: new Decimal(raw.employeeSiPercent).toString(),
      employerSiPercent: new Decimal(raw.employerSiPercent).toString(),
      minimumWage: toMoney(raw.minimumWage).toString(),
      siCapMultiplier: new Decimal(raw.siCapMultiplier).toString(),
      pitPercent: new Decimal(raw.pitPercent).toString(),
      pitCredits: raw.pitCredits.map((step) => ({
        upTo: step.upTo === null ? null : toMoney(step.upTo).toString(),
        credit: toMoney(step.credit).toString(),
      })),
    },
  };
}

/** A percent held to 0–100. */
export function clampPercent(value: DecimalInput): Decimal {
  return Decimal.max(0, Decimal.min(100, new Decimal(value)));
}

/**
 * What a KPI item earns (ADR-0378 #3): its amount × the score, the score held to 0–100 %, in money.
 * An item with a threshold earns nothing while the score is below it; at the threshold and above it
 * earns amount × score, never more than the amount; only a race's prize may (`maxPercent`).
 */
export function kpiEarned(
  amount: DecimalInput,
  scorePercent: DecimalInput,
  thresholdPercent?: DecimalInput | null,
  maxPercent = 100,
): Decimal {
  const score = Decimal.max(0, Decimal.min(maxPercent, new Decimal(scorePercent)));
  if (thresholdPercent !== undefined && thresholdPercent !== null) {
    if (score.lt(clampPercent(thresholdPercent))) return new Decimal(0);
  }
  return toMoney(new Decimal(amount).times(score).div(100));
}

/**
 * Who scores a KPI item of a position (ADR-0378 #2): the employee's direct manager (the card's
 * «Шууд дарга»), one named employee, or Bto itself from its own data (an automatic source).
 */
export const KPI_EVALUATOR_KINDS = ['MANAGER', 'USER', 'AUTO'] as const;
export type KpiEvaluatorKind = (typeof KPI_EVALUATOR_KINDS)[number];

/**
 * How often a KPI item is scored. An item scored more often than monthly (daily, weekly, every two
 * weeks) is paid on every month's run, like a monthly one, and its amount is the month's; an item
 * of a longer period is on the run of its period's last month.
 */
export const KPI_FREQUENCIES = [
  'DAILY',
  'WEEKLY',
  'BIWEEKLY',
  'MONTHLY',
  'QUARTERLY',
  'HALF_YEARLY',
  'YEARLY',
] as const;
export type KpiFrequency = (typeof KPI_FREQUENCIES)[number];

/**
 * How an item turns a result into money. `SCORE`: amount × score. The sales plan (met = 100 %, else
 * 0) and the ranked pool (a pool shared by rank) are added here when they are built; the stored
 * item and the payslip's item already carry the rule.
 */
export const KPI_RULES = ['SCORE'] as const;
export type KpiRule = (typeof KPI_RULES)[number];

const KPI_PERIOD_MONTHS: Record<KpiFrequency, number> = {
  DAILY: 1,
  WEEKLY: 1,
  BIWEEKLY: 1,
  MONTHLY: 1,
  QUARTERLY: 3,
  HALF_YEARLY: 6,
  YEARLY: 12,
};

/** An item paid on every month's run: scored monthly or more often. */
export function kpiPaidMonthly(frequency: KpiFrequency): boolean {
  return KPI_PERIOD_MONTHS[frequency] === 1;
}

/** An item is on a month's run when the month closes its period (March closes a quarter). */
export function kpiDueInMonth(frequency: KpiFrequency, month: string): boolean {
  const monthNumber = Number.parseInt(month.slice(5, 7), 10);
  return monthNumber % KPI_PERIOD_MONTHS[frequency] === 0;
}

/**
 * An employee's monthly KPI amount split over their position's monthly items (ADR-0378 #4): each
 * item takes its share of the defined amounts, money HALF_UP, the last one what is left, so the
 * parts always add up to the employee's amount. With the amount equal to the items' sum (a salary
 * taken from the position) every item is worth exactly what the position says.
 */
export function splitKpiAmount(
  kpiAmount: DecimalInput,
  definedAmounts: readonly DecimalInput[],
): Decimal[] {
  const total = toMoney(kpiAmount);
  const defined = definedAmounts.map((value) => new Decimal(value));
  const sum = defined.reduce<Decimal>((acc, value) => acc.plus(value), new Decimal(0));
  if (defined.length === 0) return [];
  if (sum.lte(0)) return defined.map(() => new Decimal(0));
  let left = total;
  return defined.map((value, index) => {
    if (index === defined.length - 1) return left;
    const part = Decimal.min(left, toMoney(total.times(value).div(sum)));
    left = left.minus(part);
    return part;
  });
}

/** One day of the time report as the attendance KPI reads it. */
export interface PayrollAttendanceDay {
  /** The report day's status (`ReportStatus` of @tugeel/shared/hr). */
  status: string;
  /** The schedule plans work on this day. */
  planned: boolean;
  lateMinutes: number;
}

export interface PayrollAttendanceCounts {
  workdays: number;
  attendedDays: number;
  lateDays: number;
}

/**
 * The month's counts from the time report's days: a planned day is a workday; it is attended
 * unless the person was ABSENT (an approved whole-day leave or trip is LEAVE / AWAY, so it counts);
 * an attended workday with late minutes is a late day. Work on a day off counts nowhere.
 */
export function attendanceCounts(days: readonly PayrollAttendanceDay[]): PayrollAttendanceCounts {
  let workdays = 0;
  let attendedDays = 0;
  let lateDays = 0;
  for (const day of days) {
    if (!day.planned || day.status === 'OFF') continue;
    workdays += 1;
    if (day.status === 'ABSENT') continue;
    attendedDays += 1;
    if (day.lateMinutes > 0) lateDays += 1;
  }
  return { workdays, attendedDays, lateDays };
}

export interface PayrollAttendanceScore {
  /** Attended ÷ workdays as a percent with one decimal (100 when no workday was planned). */
  basePercent: Decimal;
  /** Late days × the penalty per late day. */
  penaltyPercent: Decimal;
  /** Base − penalty, never below 0. */
  scorePercent: Decimal;
}

/** The attendance KPI's score (ADR-0235 #3). */
export function attendanceScore(
  counts: PayrollAttendanceCounts,
  latePenaltyPercent: DecimalInput,
): PayrollAttendanceScore {
  const basePercent =
    counts.workdays <= 0
      ? new Decimal(100)
      : clampPercent(
          roundHalfUp(new Decimal(counts.attendedDays).times(100).div(counts.workdays), 1),
        );
  const penaltyPercent = roundHalfUp(new Decimal(latePenaltyPercent).times(counts.lateDays), 2);
  return {
    basePercent,
    penaltyPercent,
    scorePercent: Decimal.max(0, basePercent.minus(penaltyPercent)),
  };
}

/**
 * A person's week as the time report plans it (Monday first): a day with a plan is a workday, null
 * a day off — `WeekPlan` of @tugeel/shared/hr, the schedule `reportDay` reads.
 */
export type PayrollWeekPlan = readonly (object | null | undefined)[];
/** What a date asks of a person: the shift roster over the week (ADR-0391). */
export type PayrollDayPlans = (date: string) => object | null;

/** The planned workdays of a plan between two dates, both included (0 when `to` < `from`). */
export function plannedWorkdays(
  plan: PayrollWeekPlan | PayrollDayPlans,
  from: string,
  to: string,
): number {
  let count = 0;
  for (let date = from; date <= to; date = addDays(date, 1)) {
    if (typeof plan === 'function' ? plan(date) : plan[weekdayIndex(date)]) count += 1;
  }
  return count;
}

/**
 * The part of a month a person was employed (owner 2026-11-21): from the later of the month's first
 * day and `employedOn` to the earlier of its last day and `leftOn`; no `employedOn` = employed from
 * before the month, no `leftOn` = still employed. Null when the person was not employed in it.
 */
export function employedSpan(
  month: string,
  employedOn: string | null,
  leftOn: string | null,
): { from: string; to: string } | null {
  const range = payrollMonthRange(month);
  const from = employedOn !== null && employedOn > range.from ? employedOn : range.from;
  const to = leftOn !== null && leftOn < range.to ? leftOn : range.to;
  return from <= to ? { from, to } : null;
}

/** The two day counts the fixed salary is split by. */
export interface PayrollSalaryDays {
  /** Planned workdays inside the employed span. */
  days: number;
  /** Planned workdays of the whole month. */
  monthDays: number;
}

/**
 * The fixed salary's day counts (ADR-0235, amended 2026-11-21): the person's planned workdays
 * inside their employed span of the month, and in the whole month, both from their own schedule
 * exactly as the attendance KPI counts a workday.
 */
export function salaryDays(
  month: string,
  plan: PayrollWeekPlan | PayrollDayPlans,
  employedOn: string | null,
  leftOn: string | null,
): PayrollSalaryDays {
  const range = payrollMonthRange(month);
  const span = employedSpan(month, employedOn, leftOn);
  return {
    days: span === null ? 0 : plannedWorkdays(plan, span.from, span.to),
    monthDays: plannedWorkdays(plan, range.from, range.to),
  };
}

/** The fixed salary is split: the employed span holds fewer workdays than the month. */
export function isSalaryProrated(days: number | null, monthDays: number | null): boolean {
  return days !== null && monthDays !== null && monthDays > 0 && days < monthDays;
}

/**
 * The fixed salary paid for the month: salary × days ÷ month days, money HALF_UP. A month without
 * a planned workday, or a span holding all of them, pays the salary whole.
 */
export function proratedSalary(salary: DecimalInput, days: number, monthDays: number): Decimal {
  if (!isSalaryProrated(days, monthDays)) return toMoney(salary);
  return toMoney(new Decimal(salary).times(Math.max(0, days)).div(monthDays));
}

/** The monthly credit off the income tax for a taxable income. */
export function pitCreditFor(
  taxable: DecimalInput,
  brackets: readonly PayrollTaxCreditBracket[],
): Decimal {
  const income = new Decimal(taxable);
  for (const step of brackets) {
    if (step.upTo === null || income.lte(step.upTo)) return toMoney(step.credit);
  }
  return new Decimal(0);
}

export interface PayslipInput {
  baseSalary: DecimalInput;
  /** What each KPI item earned. */
  kpiEarned: readonly DecimalInput[];
  /** Additions that are taxed with the pay (a bonus). */
  taxableAdditions: DecimalInput;
  /** Additions paid on top of the net, untaxed. */
  otherAdditions: DecimalInput;
  deductions: DecimalInput;
  advance: DecimalInput;
  paysSocialInsurance: boolean;
}

export interface PayslipTotals {
  kpiTotal: Decimal;
  gross: Decimal;
  /** The part of gross the insurance is charged on (0 when the employee pays none). */
  siBase: Decimal;
  employeeSi: Decimal;
  /** The employer's share: a cost beside the pay, never deducted. */
  employerSi: Decimal;
  /** Gross − the employee's insurance. */
  taxable: Decimal;
  pitCredit: Decimal;
  pit: Decimal;
  advance: Decimal;
  otherAdditions: Decimal;
  deductions: Decimal;
  /** What is paid out; negative when the advances exceed the pay. */
  net: Decimal;
}

/**
 * One payslip's totals (ADR-0235 #1, #6). An employee who pays no social insurance pays no income
 * tax through payroll either: net = gross − advance − deductions + untaxed additions.
 */
export function payslipTotals(input: PayslipInput, settings: PayrollSettings): PayslipTotals {
  const zero = new Decimal(0);
  const kpiTotal = input.kpiEarned.reduce<Decimal>((sum, value) => sum.plus(value), zero);
  const gross = toMoney(new Decimal(input.baseSalary).plus(kpiTotal).plus(input.taxableAdditions));
  const advance = toMoney(input.advance);
  const otherAdditions = toMoney(input.otherAdditions);
  const deductions = toMoney(input.deductions);
  let siBase = zero;
  let employeeSi = zero;
  let employerSi = zero;
  let pitCredit = zero;
  let pit = zero;
  if (input.paysSocialInsurance) {
    const cap = new Decimal(settings.minimumWage).times(settings.siCapMultiplier);
    siBase = toMoney(Decimal.min(gross, cap));
    employeeSi = toMoney(siBase.times(settings.employeeSiPercent).div(100));
    employerSi = toMoney(siBase.times(settings.employerSiPercent).div(100));
    const taxable = gross.minus(employeeSi);
    const tax = toMoney(taxable.times(settings.pitPercent).div(100));
    // The credit never turns the tax into a payment to the employee.
    pitCredit = Decimal.min(pitCreditFor(taxable, settings.pitCredits), tax);
    pit = tax.minus(pitCredit);
  }
  return {
    kpiTotal: toMoney(kpiTotal),
    gross,
    siBase,
    employeeSi,
    employerSi,
    taxable: gross.minus(employeeSi),
    pitCredit,
    pit,
    advance,
    otherAdditions,
    deductions,
    net: gross.minus(employeeSi).minus(pit).minus(advance).minus(deductions).plus(otherAdditions),
  };
}

/** What other payslips of the same month already charged a person (ADR-0402). */
export type PayslipTaxes = Pick<
  PayslipTotals,
  'gross' | 'siBase' | 'employeeSi' | 'employerSi' | 'pitCredit' | 'pit'
>;

/**
 * A payslip of a person who was already paid in the month: insurance has one ceiling and the income
 * tax one credit a month, so this payslip is charged what the whole month owes less what the earlier
 * ones took. Without earlier pay it is `payslipTotals`.
 */
export function laterPayslipTotals(
  input: PayslipInput,
  settings: PayrollSettings,
  earlier: PayslipTaxes,
): PayslipTotals {
  const own = payslipTotals(input, settings);
  if (!input.paysSocialInsurance || earlier.gross.lte(0)) return own;
  const zero = new Decimal(0);
  const month = payslipTotals(
    {
      baseSalary: own.gross.plus(earlier.gross),
      kpiEarned: [],
      taxableAdditions: zero,
      otherAdditions: zero,
      deductions: zero,
      advance: zero,
      paysSocialInsurance: true,
    },
    settings,
  );
  const rest = (whole: Decimal, taken: Decimal): Decimal => Decimal.max(whole.minus(taken), zero);
  const siBase = rest(month.siBase, earlier.siBase);
  const employeeSi = rest(month.employeeSi, earlier.employeeSi);
  const employerSi = rest(month.employerSi, earlier.employerSi);
  const pit = rest(month.pit, earlier.pit);
  const taxable = own.gross.minus(employeeSi);
  return {
    ...own,
    siBase,
    employeeSi,
    employerSi,
    taxable,
    pit,
    // Negative when the month's higher income earns a smaller credit than the first payslip had.
    pitCredit: toMoney(taxable.times(settings.pitPercent).div(100)).minus(pit),
    net: own.gross
      .minus(employeeSi)
      .minus(pit)
      .minus(own.advance)
      .minus(own.deductions)
      .plus(own.otherAdditions),
  };
}

/** The groups a payslip's deductions are shown and capped in (ADR-0359 #6, #8). */
export const PAYROLL_DEDUCTION_GROUPS = ['EXPIRY', 'STOCK_COUNT', 'OTHER'] as const;
export type PayrollDeductionGroup = (typeof PAYROLL_DEDUCTION_GROUPS)[number];
/** What is carried to the next month first when the pay does not cover every deduction. */
export const PAYROLL_CARRY_ORDER: readonly PayrollDeductionGroup[] = [
  'OTHER',
  'STOCK_COUNT',
  'EXPIRY',
];

export interface CappedDeductions {
  applied: Record<PayrollDeductionGroup, Decimal>;
  carried: Record<PayrollDeductionGroup, Decimal>;
  appliedTotal: Decimal;
  carriedTotal: Decimal;
}

/**
 * Net never goes below zero because of deductions (ADR-0359 #8): `room` is the pay left after the
 * taxes and the advance (it may be negative when the advance alone exceeds the pay, and then every
 * deduction waits). What does not fit is carried to the next month, «Бусад» first, then the count
 * shortage, then the expiry loss. Every amount is money, two decimals.
 */
export function capDeductions(
  room: DecimalInput,
  groups: Record<PayrollDeductionGroup, DecimalInput>,
): CappedDeductions {
  const zero = new Decimal(0);
  const wanted = Object.fromEntries(
    PAYROLL_DEDUCTION_GROUPS.map((group) => [group, toMoney(Decimal.max(groups[group], 0))]),
  ) as Record<PayrollDeductionGroup, Decimal>;
  const total = PAYROLL_DEDUCTION_GROUPS.reduce((sum, group) => sum.plus(wanted[group]), zero);
  let excess = Decimal.max(total.minus(Decimal.max(toMoney(room), 0)), 0);
  const carried = { EXPIRY: zero, STOCK_COUNT: zero, OTHER: zero } as Record<
    PayrollDeductionGroup,
    Decimal
  >;
  for (const group of PAYROLL_CARRY_ORDER) {
    const part = Decimal.min(excess, wanted[group]);
    carried[group] = part;
    excess = excess.minus(part);
  }
  const applied = Object.fromEntries(
    PAYROLL_DEDUCTION_GROUPS.map((group) => [group, wanted[group].minus(carried[group])]),
  ) as Record<PayrollDeductionGroup, Decimal>;
  return {
    applied,
    carried,
    appliedTotal: PAYROLL_DEDUCTION_GROUPS.reduce((sum, group) => sum.plus(applied[group]), zero),
    carriedTotal: PAYROLL_DEDUCTION_GROUPS.reduce((sum, group) => sum.plus(carried[group]), zero),
  };
}
