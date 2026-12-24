import {
  type AttendanceCutBasis,
  KPI_EVALUATOR_KINDS,
  KPI_FREQUENCIES,
  KPI_RATED_FREQUENCIES,
  KPI_RATING_LIMITS,
  KPI_RATING_OUTCOMES,
  KPI_RULES,
  KPI_SOURCES,
  type KpiBasis,
  type KpiRatingOutcome,
  PAYROLL_ADJUSTMENT_KINDS,
  PAYROLL_RUN_KINDS,
  PAYROLL_RUN_STATUSES,
} from '@tugeel/shared/payroll';
import { sql } from 'drizzle-orm';
import {
  bigint,
  type AnyPgColumn,
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { jsonValue, money, percent } from '../../common/db/types';
import { hrPositions } from '../hr/schema';
import { files, users } from '../identity/schema';

// The tables owned by the payroll module (docs/modules/payroll.md, ADR-0235). Migration
// 0119_payroll adds by hand the REVOKEs (nothing of the settings, templates, terms, advances and
// runs is deleted) and the trigger that keeps an APPROVED run's lines, items and adjustment lines
// from any change: a draft's lines are working paper, an approved run's are the payslips.

const id = () => bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity();
const ref = (name: string) => bigint(name, { mode: 'number' });
const userRef = (name: string) => ref(name).references(() => users.id);
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();
const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));
const MONTH = sql.raw(`'^[0-9]{4}-(0[1-9]|1[0-2])$'`);

/** The rates HR keeps (ADR-0235 #6), one row (`id = 1`); no row = `DEFAULT_PAYROLL_SETTINGS`. */
export const payrollSettings = pgTable(
  'payroll_settings',
  {
    id: smallint('id').primaryKey(),
    latePenaltyPercent: percent('late_penalty_percent').notNull(),
    employeeSiPercent: percent('employee_si_percent').notNull(),
    employerSiPercent: percent('employer_si_percent').notNull(),
    minimumWage: money('minimum_wage').notNull(),
    siCapMultiplier: percent('si_cap_multiplier').notNull(),
    pitPercent: percent('pit_percent').notNull(),
    /** `PayrollTaxCreditBracket[]`, lowest first. */
    pitCredits: jsonValue('pit_credits').notNull(),
    /** The banks an account is chosen from (ADR-0359 #3); null = `PAYROLL_DEFAULT_BANKS`. */
    banks: jsonValue('banks'),
    /**
     * ADR-0385 (owner 2026-12-22): KPI results are counted from this day on; the days of a month
     * before it are earned whole. NULL = every day is counted.
     */
    kpiFrom: date('kpi_from', { mode: 'string' }),
    updatedBy: userRef('updated_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('payroll_settings_single', sql`${t.id} = 1`),
    check(
      'payroll_settings_percents',
      sql`${t.latePenaltyPercent} BETWEEN 0 AND 100 AND ${t.employeeSiPercent} BETWEEN 0 AND 100 AND ${t.employerSiPercent} BETWEEN 0 AND 100 AND ${t.pitPercent} BETWEEN 0 AND 100`,
    ),
    check('payroll_settings_amounts', sql`${t.minimumWage} >= 0 AND ${t.siCapMultiplier} > 0`),
  ],
);

/** A KPI template (ADR-0235 #5): a reusable list of items, e.g. per position. Archived, never deleted. */
export const payrollKpiTemplates = pgTable(
  'payroll_kpi_templates',
  {
    id: id(),
    name: text('name').notNull(),
    /** `{ key, name, source, amount, sort }[]`; amounts as text with two decimals. */
    items: jsonValue('items').notNull(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdBy: userRef('created_by').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('payroll_kpi_templates_name_key')
      .on(sql`lower(${t.name})`)
      .where(sql`${t.archivedAt} IS NULL`),
    check('payroll_kpi_templates_name_present', sql`length(btrim(${t.name})) BETWEEN 1 AND 80`),
    check('payroll_kpi_templates_items_array', sql`jsonb_typeof(${t.items}) = 'array'`),
  ],
);

/**
 * One employee's pay terms (ADR-0235 #5): the fixed salary, whether social insurance is paid, and
 * the KPI sheet (copied from a template, then the person's own). No row or `active = false` = the
 * person is on no payroll run.
 */
export const payrollTerms = pgTable(
  'payroll_terms',
  {
    userId: ref('user_id')
      .primaryKey()
      .references(() => users.id),
    baseSalary: money('base_salary').notNull(),
    /** A genuine personal salary kept for months before a position salary assignment began. */
    positionLegacySalary: boolean('position_legacy_salary').default(false),
    paysSocialInsurance: boolean('pays_social_insurance').notNull().default(true),
    /** The template the sheet was last copied from; a note of origin, nothing follows it. */
    templateId: ref('template_id').references(() => payrollKpiTemplates.id),
    /** `{ key, name, source, amount, sort }[]`. */
    items: jsonValue('items').notNull(),
    active: boolean('active').notNull().default(true),
    /** The salary account (ADR-0359 #3): a bank from the list, the number, the holder's name. */
    bankName: text('bank_name'),
    bankAccount: text('bank_account'),
    bankHolder: text('bank_holder'),
    /** The register number (РД) the bank transfer list carries (ADR-0359 #11). */
    registerNo: text('register_no'),
    updatedBy: userRef('updated_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('payroll_terms_salary', sql`${t.baseSalary} >= 0`),
    check('payroll_terms_items_array', sql`jsonb_typeof(${t.items}) = 'array'`),
    check(
      'payroll_terms_bank_account',
      sql`${t.bankAccount} IS NULL OR ${t.bankAccount} ~ '^([0-9]{8,20}|MN[0-9]{10,30})$'`,
    ),
    check('payroll_terms_bank_complete', sql`(${t.bankName} IS NULL) = (${t.bankAccount} IS NULL)`),
    check(
      'payroll_terms_register_no',
      sql`${t.registerNo} IS NULL OR ${t.registerNo} ~ '^[А-ЯЁӨҮ]{2}[0-9]{8}$'`,
    ),
  ],
);

/**
 * The employee's own salary (ADR-0359 #1): base salary and the KPI amount, dated by the month they
 * apply from. A month's terms are the latest row at or before it; a row is replaced only while its
 * month has no approved run, history is never rewritten.
 */
export const payrollSalaries = pgTable(
  'payroll_salaries',
  {
    userId: userRef('user_id').notNull(),
    effectiveMonth: text('effective_month').notNull(),
    baseSalary: money('base_salary').notNull(),
    kpiAmount: money('kpi_amount').notNull(),
    updatedBy: userRef('updated_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.effectiveMonth] }),
    check('payroll_salaries_month', sql`${t.effectiveMonth} ~ ${MONTH}`),
    check('payroll_salaries_nonnegative', sql`${t.baseSalary} >= 0 AND ${t.kpiAmount} >= 0`),
  ],
);

/**
 * A position's pay definition (ADR-0378): the base salary its holders are offered and its KPI
 * items — `{ key, name, source, amount, sort, thresholdPercent, evaluatorKind, evaluatorUserId,
 * frequency, rule }[]`. A definition only: an employee's salary stays in `payroll_salaries`
 * (ADR-0359 #1) and takes these amounts when HR applies the position to its holders. A run splits
 * the employee's KPI amount over the items. Rewritten whole on a save, never deleted.
 */
export const payrollPositionKpis = pgTable(
  'payroll_position_kpis',
  {
    positionId: ref('position_id')
      .primaryKey()
      .references(() => hrPositions.id),
    baseSalary: money('base_salary')
      .notNull()
      .default(sql`0`),
    items: jsonValue('items').notNull(),
    /** ADR-0391: the planned hours a holder misses are taken off the base salary. */
    deductAttendance: boolean('deduct_attendance').notNull().default(false),
    /** ADR-0400: false = its holders are on no month's run (paid by the turn, not the month). */
    monthlyRun: boolean('monthly_run').notNull().default(true),
    updatedBy: userRef('updated_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('payroll_position_kpis_salary', sql`${t.baseSalary} >= 0`),
    check('payroll_position_kpis_items_array', sql`jsonb_typeof(${t.items}) = 'array'`),
  ],
);

/** Dated employee-only salary; null means resume the position's salary (ADR-0244). */
export const payrollSalaryOverrides = pgTable(
  'payroll_salary_overrides',
  {
    userId: userRef('user_id').notNull(),
    effectiveMonth: text('effective_month').notNull(),
    baseSalary: money('base_salary'),
    updatedBy: userRef('updated_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.effectiveMonth] }),
    check('payroll_salary_overrides_month', sql`${t.effectiveMonth} ~ ${MONTH}`),
    check(
      'payroll_salary_overrides_nonnegative',
      sql`${t.baseSalary} >= 0 AND ${t.baseSalary} <> 'NaN'::numeric`,
    ),
  ],
);

/**
 * A salary advance (ADR-0235 #7): paid to an employee inside a month, deducted on that month's
 * payslip. Never deleted or rewritten: a wrong one is voided with a reason.
 */
export const payrollAdvances = pgTable(
  'payroll_advances',
  {
    id: id(),
    userId: userRef('user_id').notNull(),
    month: text('month').notNull(),
    amount: money('amount').notNull(),
    paidOn: date('paid_on').notNull(),
    note: text('note'),
    createdBy: userRef('created_by').notNull(),
    createdAt: createdAt(),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedBy: userRef('voided_by'),
    voidReason: text('void_reason'),
    /** The approved turn that took it (ADR-0402); a month's run finds its own by the month. */
    settledRunId: ref('settled_run_id').references((): AnyPgColumn => payrollRuns.id),
  },
  (t) => [
    index('payroll_advances_month_user_idx').on(t.month, t.userId),
    index('payroll_advances_settled_run_idx').on(t.settledRunId),
    check('payroll_advances_settled', sql`${t.settledRunId} IS NULL OR ${t.voidedAt} IS NULL`),
    check('payroll_advances_month', sql`${t.month} ~ ${MONTH}`),
    check('payroll_advances_amount', sql`${t.amount} > 0`),
    check('payroll_advances_note', sql`${t.note} IS NULL OR length(${t.note}) BETWEEN 1 AND 300`),
    check(
      'payroll_advances_voided',
      sql`(${t.voidedAt} IS NULL) = (${t.voidedBy} IS NULL) AND (${t.voidedAt} IS NULL) = (${t.voidReason} IS NULL)`,
    ),
  ],
);

/**
 * A month's payroll run (ADR-0235 #8): DRAFT while HR works on it, REVIEW once sent to the
 * accountant (ADR-0359 #10), APPROVED once frozen. A TURN (ADR-0402) is a run of one person for the
 * days of their turn; its month is the one the turn ended in. Migration 0250 adds by hand that a
 * person's turns never overlap, and that only a TURN never approved is deleted.
 */
export const payrollRuns = pgTable(
  'payroll_runs',
  {
    id: id(),
    kind: text('kind', { enum: PAYROLL_RUN_KINDS }).notNull().default('MONTH'),
    month: text('month').notNull(),
    /** A TURN's person and days, both ends counted; NULL on a month's run. */
    turnUserId: userRef('turn_user_id'),
    turnFrom: date('turn_from', { mode: 'string' }),
    turnTo: date('turn_to', { mode: 'string' }),
    status: text('status', { enum: PAYROLL_RUN_STATUSES }).notNull().default('DRAFT'),
    note: text('note'),
    /** The `PayrollSettings` the lines were last computed with. */
    settings: jsonValue('settings').notNull(),
    /** The last day whose attendance was read (the month's end, or the day of computing). */
    attendanceTo: date('attendance_to'),
    computedAt: timestamp('computed_at', { withTimezone: true }).notNull().defaultNow(),
    createdBy: userRef('created_by').notNull(),
    createdAt: createdAt(),
    /** Who sent it for review last (ADR-0359 #10); cleared when an edit returns it to DRAFT. */
    submittedBy: userRef('submitted_by'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    approvedBy: userRef('approved_by'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    reopenedBy: userRef('reopened_by'),
    reopenedAt: timestamp('reopened_at', { withTimezone: true }),
    reopenReason: text('reopen_reason'),
  },
  (t) => [
    uniqueIndex('payroll_runs_month_once')
      .on(t.month)
      .where(sql`${t.kind} = 'MONTH'`),
    index('payroll_runs_turn_user_idx').on(t.turnUserId, t.turnTo),
    check('payroll_runs_kind', sql`${t.kind} IN (${inList(PAYROLL_RUN_KINDS)})`),
    check(
      'payroll_runs_turn',
      sql`(${t.kind} = 'TURN') = (${t.turnUserId} IS NOT NULL) AND (${t.kind} = 'TURN') = (${t.turnFrom} IS NOT NULL) AND (${t.kind} = 'TURN') = (${t.turnTo} IS NOT NULL) AND (${t.kind} <> 'TURN' OR (${t.turnFrom} <= ${t.turnTo} AND ${t.month} = to_char(${t.turnTo}::timestamp, 'YYYY-MM')))`,
    ),
    check('payroll_runs_month', sql`${t.month} ~ ${MONTH}`),
    check('payroll_runs_status', sql`${t.status} IN (${inList(PAYROLL_RUN_STATUSES)})`),
    check(
      'payroll_runs_approved',
      sql`(${t.status} = 'APPROVED') = (${t.approvedAt} IS NOT NULL) AND (${t.approvedAt} IS NULL) = (${t.approvedBy} IS NULL)`,
    ),
    check(
      'payroll_runs_submitted',
      sql`(${t.status} <> 'REVIEW' OR ${t.submittedAt} IS NOT NULL) AND (${t.submittedAt} IS NULL) = (${t.submittedBy} IS NULL)`,
    ),
    check('payroll_runs_note', sql`${t.note} IS NULL OR length(${t.note}) BETWEEN 1 AND 300`),
  ],
);

/**
 * One employee on a run: the snapshot of the terms at that moment and the computed totals. The
 * payslip once the run is APPROVED.
 */
export const payrollLines = pgTable(
  'payroll_lines',
  {
    id: id(),
    runId: ref('run_id')
      .notNull()
      .references(() => payrollRuns.id),
    userId: userRef('user_id').notNull(),
    fullName: text('full_name').notNull(),
    position: text('position'),
    divisionName: text('division_name'),
    /** The monthly fixed salary of the terms (the snapshot). */
    baseSalary: money('base_salary').notNull(),
    /**
     * The fixed salary paid for the month (ADR-0235, 2026-11-21): `base_salary` × `salary_days` ÷
     * `salary_month_days`. NULL on a line computed before that rule: `base_salary` was paid.
     */
    salaryPaid: money('salary_paid'),
    /** Planned workdays inside the person's employed span of the month, and in the whole month. */
    salaryDays: integer('salary_days'),
    salaryMonthDays: integer('salary_month_days'),
    paysSocialInsurance: boolean('pays_social_insurance').notNull(),
    /** False when the person's attendance is not tracked: the attendance item is then full. */
    attendanceMeasured: boolean('attendance_measured').notNull().default(true),
    workdays: integer('workdays'),
    attendedDays: integer('attended_days'),
    lateDays: integer('late_days'),
    /** ADR-0391: the salary of the missed planned hours, taken off `salary_paid`, and its basis. */
    attendanceCut: money('attendance_cut')
      .notNull()
      .default(sql`0`),
    attendanceBasis: jsonValue('attendance_basis').$type<AttendanceCutBasis>(),
    kpiTotal: money('kpi_total').notNull(),
    taxableAdditions: money('taxable_additions').notNull(),
    gross: money('gross').notNull(),
    siBase: money('si_base').notNull(),
    employeeSi: money('employee_si').notNull(),
    employerSi: money('employer_si').notNull(),
    pitCredit: money('pit_credit').notNull(),
    pit: money('pit').notNull(),
    advance: money('advance').notNull(),
    otherAdditions: money('other_additions').notNull(),
    deductions: money('deductions').notNull(),
    // ADR-0359 #6, #8: the deductions taken by group, and what waits for the next month.
    deductionsExpiry: money('deductions_expiry')
      .notNull()
      .default(sql`0`),
    deductionsCount: money('deductions_count')
      .notNull()
      .default(sql`0`),
    deductionsOther: money('deductions_other')
      .notNull()
      .default(sql`0`),
    carried: money('carried')
      .notNull()
      .default(sql`0`),
    net: money('net').notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('payroll_lines_run_user_key').on(t.runId, t.userId),
    index('payroll_lines_user_idx').on(t.userId),
    check(
      'payroll_lines_salary_days',
      sql`(${t.salaryDays} IS NULL) = (${t.salaryMonthDays} IS NULL) AND (${t.salaryDays} IS NULL OR ${t.salaryDays} BETWEEN 0 AND ${t.salaryMonthDays})`,
    ),
    check(
      'payroll_lines_attendance_cut',
      sql`${t.attendanceCut} >= 0 AND ${t.attendanceCut} <= COALESCE(${t.salaryPaid}, ${t.baseSalary})`,
    ),
    check('payroll_lines_salary_paid', sql`${t.salaryPaid} IS NULL OR ${t.salaryPaid} >= 0`),
  ],
);

/** A KPI item on a payslip: the snapshot of the sheet's item, its score and what it earned. */
export const payrollLineItems = pgTable(
  'payroll_line_items',
  {
    id: id(),
    lineId: ref('line_id')
      .notNull()
      .references(() => payrollLines.id),
    /** The sheet item's key, so a refresh of the terms keeps the score. */
    key: text('key').notNull(),
    name: text('name').notNull(),
    source: text('source', { enum: KPI_SOURCES }).notNull(),
    amount: money('amount').notNull(),
    sort: integer('sort').notNull().default(0),
    /** NULL: a MANUAL item nobody scored yet (it earns nothing and the run cannot be approved). */
    scorePercent: percent('score_percent'),
    /** ATTENDANCE: attended ÷ workdays, and the late penalty taken off it. */
    basePercent: percent('base_percent'),
    penaltyPercent: percent('penalty_percent'),
    earned: money('earned').notNull(),
    note: text('note'),
    scoredBy: userRef('scored_by'),
    scoredAt: timestamp('scored_at', { withTimezone: true }),
    // ADR-0378: the position item's terms as they stood when the line was built.
    /** Below this score the item earns nothing; NULL = no threshold (every item before 0232). */
    thresholdPercent: percent('threshold_percent'),
    /** Who scores it; NULL on the single KPI item of ADR-0359 #4 (any holder of the score right). */
    evaluatorKind: text('evaluator_kind', { enum: KPI_EVALUATOR_KINDS }),
    /** The manager or the named employee at that moment; NULL when unknown or automatic. */
    evaluatorUserId: userRef('evaluator_user_id'),
    frequency: text('frequency', { enum: KPI_FREQUENCIES }).notNull().default('MONTHLY'),
    rule: text('rule', { enum: KPI_RULES }).notNull().default('SCORE'),
    /**
     * ADR-0385: what Bto computed the score from (the month's ratings), as it stood then; NULL when
     * a person typed the score or nothing measures the item.
     */
    basis: jsonValue('basis').$type<KpiBasis>(),
  },
  (t) => [
    uniqueIndex('payroll_line_items_line_key').on(t.lineId, t.key),
    check(
      'payroll_line_items_threshold',
      sql`${t.thresholdPercent} IS NULL OR ${t.thresholdPercent} BETWEEN 0 AND 100`,
    ),
    check(
      'payroll_line_items_evaluator',
      sql`${t.evaluatorKind} IS NULL OR ${t.evaluatorKind} IN (${inList(KPI_EVALUATOR_KINDS)})`,
    ),
    check('payroll_line_items_frequency', sql`${t.frequency} IN (${inList(KPI_FREQUENCIES)})`),
    check('payroll_line_items_rule', sql`${t.rule} IN (${inList(KPI_RULES)})`),
    check('payroll_line_items_source', sql`${t.source} IN (${inList(KPI_SOURCES)})`),
    check('payroll_line_items_amount', sql`${t.amount} >= 0 AND ${t.earned} >= 0`),
    check(
      'payroll_line_items_score',
      // A race's prize may be worth more than the person's own share (ADR-0386).
      sql`${t.scorePercent} IS NULL OR ${t.scorePercent} BETWEEN 0 AND CASE WHEN ${t.source} = 'SALES_RACE' THEN 999.99 ELSE 100 END`,
    ),
    check('payroll_line_items_note', sql`${t.note} IS NULL OR length(${t.note}) BETWEEN 1 AND 300`),
  ],
);

/** A free line on a payslip (ADR-0235 #7): an addition (taxed with the pay or not) or a deduction. */
export const payrollLineAdjustments = pgTable(
  'payroll_line_adjustments',
  {
    id: id(),
    lineId: ref('line_id')
      .notNull()
      .references(() => payrollLines.id),
    kind: text('kind', { enum: PAYROLL_ADJUSTMENT_KINDS }).notNull(),
    name: text('name').notNull(),
    amount: money('amount').notNull(),
    /** An ADDITION that is part of gross (insurance and tax apply); always false on a DEDUCTION. */
    taxable: boolean('taxable').notNull().default(false),
    createdBy: userRef('created_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('payroll_line_adjustments_line_idx').on(t.lineId),
    check('payroll_line_adjustments_kind', sql`${t.kind} IN (${inList(PAYROLL_ADJUSTMENT_KINDS)})`),
    check('payroll_line_adjustments_amount', sql`${t.amount} > 0`),
    check('payroll_line_adjustments_name', sql`length(btrim(${t.name})) BETWEEN 1 AND 80`),
    check('payroll_line_adjustments_taxable', sql`${t.kind} = 'ADDITION' OR NOT ${t.taxable}`),
  ],
);

/** Immutable trusted sale/return allocations, independent of disposable draft payroll lines. */
export const payrollSourceDeductions = pgTable(
  'payroll_source_deductions',
  {
    id: id(),
    sourceKind: text('source_kind', {
      enum: ['EXPIRY_SALE', 'EXPIRY_RETURN', 'STOCK_COUNT', 'CARRY_OVER'],
    }).notNull(),
    sourceKey: text('source_key').notNull(),
    sourceReference: text('source_reference').notNull(),
    userId: userRef('user_id').notNull(),
    /** Positive debt, negative untaxed refund; computed by the source module. */
    amount: money('amount').notNull(),
    requestedMonth: text('requested_month'),
    assignedMonth: text('assigned_month'),
    reversesId: ref('reverses_id').references((): AnyPgColumn => payrollSourceDeductions.id),
    /** CARRY_OVER (ADR-0359 #8): the part of a deduction the pay did not cover, moved on. */
    carriedGroup: text('carried_group', { enum: ['EXPIRY', 'STOCK_COUNT', 'OTHER'] }),
    carriedFromId: ref('carried_from_id').references((): AnyPgColumn => payrollSourceDeductions.id),
    carriedByRunId: ref('carried_by_run_id').references((): AnyPgColumn => payrollRuns.id),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    assignedBy: userRef('assigned_by'),
    assignedAt: timestamp('assigned_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('payroll_source_deductions_source_user_key').on(
      t.sourceKind,
      t.sourceKey,
      t.userId,
    ),
    index('payroll_source_deductions_month_user_idx').on(t.assignedMonth, t.userId),
    index('payroll_source_deductions_reverses_idx').on(t.reversesId),
    index('payroll_source_deductions_carried_run_idx').on(t.carriedByRunId),
    check(
      'payroll_source_deductions_kind',
      sql`${t.sourceKind} IN ('EXPIRY_SALE', 'EXPIRY_RETURN', 'STOCK_COUNT', 'CARRY_OVER')`,
    ),
    check(
      'payroll_source_deductions_carry',
      sql`(${t.sourceKind} = 'CARRY_OVER') = (${t.carriedGroup} IS NOT NULL AND ${t.carriedByRunId} IS NOT NULL) AND (${t.carriedGroup} IS NULL OR ${t.carriedGroup} IN ('EXPIRY', 'STOCK_COUNT', 'OTHER')) AND (${t.carriedFromId} IS NULL OR ${t.sourceKind} = 'CARRY_OVER')`,
    ),
    check(
      'payroll_source_deductions_keys',
      sql`length(btrim(${t.sourceKey})) BETWEEN 1 AND 160 AND length(btrim(${t.sourceReference})) BETWEEN 1 AND 160`,
    ),
    check(
      'payroll_source_deductions_month',
      sql`(${t.requestedMonth} IS NULL OR ${t.requestedMonth} ~ ${MONTH}) AND (${t.assignedMonth} IS NULL OR ${t.assignedMonth} ~ ${MONTH})`,
    ),
    check(
      'payroll_source_deductions_signed',
      sql`${t.amount} <> 'NaN'::numeric AND ((${t.sourceKind} IN ('EXPIRY_SALE', 'STOCK_COUNT') AND ${t.amount} >= 0 AND ${t.reversesId} IS NULL) OR (${t.sourceKind} = 'EXPIRY_RETURN' AND ${t.amount} <= 0 AND ${t.reversesId} IS NOT NULL) OR (${t.sourceKind} = 'CARRY_OVER' AND ((${t.amount} > 0 AND ${t.reversesId} IS NULL) OR (${t.amount} < 0 AND ${t.reversesId} IS NOT NULL))))`,
    ),
  ],
);

/** Approval history; releasing a settlement on an authorized reopen never deletes its record. */
export const payrollSourceSettlements = pgTable(
  'payroll_source_settlements',
  {
    id: id(),
    deductionId: ref('deduction_id')
      .notNull()
      .references(() => payrollSourceDeductions.id),
    runId: ref('run_id')
      .notNull()
      .references(() => payrollRuns.id),
    amount: money('amount').notNull(),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    releasedBy: userRef('released_by'),
    releasedAt: timestamp('released_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('payroll_source_settlements_active_key')
      .on(t.deductionId)
      .where(sql`${t.releasedAt} IS NULL`),
    index('payroll_source_settlements_run_idx').on(t.runId),
    check('payroll_source_settlements_finite', sql`${t.amount} <> 'NaN'::numeric`),
  ],
);

/** One earlier state of a rating, kept on the row: who had said what, and when. */
export interface KpiRatingChange {
  outcome: KpiRatingOutcome;
  comment: string | null;
  by: number;
  /** ISO instant. */
  at: string;
}

/**
 * «KPI-ийн үнэлгээ» (ADR-0385): a person's rating of an employee's KPI item for one period — the day,
 * or the Saturday closing the week. Changed in place with its history; never deleted. The month's
 * run averages them until it is APPROVED, and then the ratings of that month are closed too.
 */
export const payrollKpiRatings = pgTable(
  'payroll_kpi_ratings',
  {
    id: id(),
    userId: userRef('user_id').notNull(),
    /** The position whose item was rated, and the item as it was named then. */
    positionId: ref('position_id')
      .notNull()
      .references(() => hrPositions.id),
    itemKey: text('item_key').notNull(),
    itemName: text('item_name').notNull(),
    frequency: text('frequency', { enum: KPI_RATED_FREQUENCIES }).notNull(),
    periodDate: date('period_date', { mode: 'string' }).notNull(),
    outcome: text('outcome', { enum: KPI_RATING_OUTCOMES }).notNull(),
    comment: text('comment'),
    ratedBy: userRef('rated_by').notNull(),
    ratedAt: timestamp('rated_at', { withTimezone: true }).notNull().defaultNow(),
    /** `KpiRatingChange[]`, oldest first. */
    history: jsonValue('history')
      .$type<KpiRatingChange[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('payroll_kpi_ratings_period').on(t.userId, t.itemKey, t.periodDate),
    index('payroll_kpi_ratings_date_idx').on(t.periodDate),
    check(
      'payroll_kpi_ratings_frequency',
      sql`${t.frequency} IN (${inList(KPI_RATED_FREQUENCIES)})`,
    ),
    check('payroll_kpi_ratings_outcome', sql`${t.outcome} IN (${inList(KPI_RATING_OUTCOMES)})`),
    check(
      'payroll_kpi_ratings_comment',
      sql`${t.comment} IS NULL OR length(btrim(${t.comment})) BETWEEN 1 AND ${sql.raw(String(KPI_RATING_LIMITS.maxComment))}`,
    ),
    check(
      'payroll_kpi_ratings_reason',
      sql`${t.outcome} NOT IN ('FAIR', 'POOR') OR ${t.comment} IS NOT NULL`,
    ),
    check('payroll_kpi_ratings_not_self', sql`${t.userId} <> ${t.ratedBy}`),
    check('payroll_kpi_ratings_history', sql`jsonb_typeof(${t.history}) = 'array'`),
  ],
);

/** A photo beside a rating (ADR-0385): taken in the app, stamped by the server, then attached. */
export const payrollKpiRatingPhotos = pgTable(
  'payroll_kpi_rating_photos',
  {
    id: id(),
    /** NULL until the rating it belongs to is saved. */
    ratingId: ref('rating_id').references(() => payrollKpiRatings.id),
    fileId: ref('file_id')
      .notNull()
      .references(() => files.id),
    takenBy: userRef('taken_by').notNull(),
    takenAt: timestamp('taken_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('payroll_kpi_rating_photos_file').on(t.fileId),
    index('payroll_kpi_rating_photos_rating_idx').on(t.ratingId),
  ],
);
