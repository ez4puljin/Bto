import { Inject, Injectable } from '@nestjs/common';
import type { PlanSource } from '@tugeel/shared/hr';
import { Decimal, toMoney } from '@tugeel/shared/money';
import {
  BUILT_KPI_SOURCES,
  attendanceCounts,
  attendanceCut,
  type AttendanceCutBasis,
  attendanceScore,
  capDeductions,
  isBuiltKpiSource,
  isRatedFrequency,
  KPI_RATED_FREQUENCIES,
  type KpiBasis,
  type KpiEvaluatorKind,
  type KpiFrequency,
  type KpiRule,
  type KpiSource,
  KPI_RACE_PERCENT_PATTERN,
  laterPayslipTotals,
  monthPlanMinutes,
  type PayrollAdjustmentKind,
  type PayrollAttendanceCounts,
  type PayrollAttendanceDay,
  PAYROLL_LIMITS,
  PAYROLL_TURN_LIMITS,
  type PayrollRunKind,
  type PayrollRunStatus,
  type PayrollSalaryDays,
  type PayrollSettings,
  payrollMonthRange,
  type PayslipTaxes,
  proratedSalary,
  salaryDays,
  turnDays,
  turnMonth,
} from '@tugeel/shared/payroll';
import { addDays, businessDate, isIsoDate } from '@tugeel/shared/time';
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, notExists, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { HrReportsService, type ReportRow } from '../../hr';
import { type AuthContext, AuditService, UserNamesService } from '../../identity';
import { amountOf, type KpiSheetItem } from '../kpi-sheet';
import { assertMonth, lastMonthTaken, lockMonth } from '../payroll-month';
import { itemEarned, monthlyKpiTotal, type PositionKpiItem, positionSheet } from '../position-kpis';
import { assertPayroll, PAYROLL_APPROVE, PAYROLL_MANAGE, PAYROLL_SCORE } from '../payroll.rights';
import {
  payrollAdvances,
  payrollLineAdjustments,
  payrollLineItems,
  payrollLines,
  payrollRuns,
} from '../schema';
import {
  employedIn,
  PayrollPeopleService,
  type PayrollPerson,
  type PersonPlan,
} from './payroll-people.service';
import { PayrollPositionKpisService } from './payroll-position-kpis.service';
import { PayrollSettingsService, settingsOf } from './payroll-settings.service';
import type { MeasuredKpiScore, PayrollTurnDays, TurnHandoverCount } from '../kpi-measures';
import { PayrollKpiRatingsService } from './payroll-kpi-ratings.service';
import { PayrollKpiScoresService } from './payroll-kpi-scores.service';
import {
  type ActivePayTerms,
  KPI_ITEM_KEY,
  kpiItem,
  PayrollTermsService,
} from './payroll-terms.service';
import {
  type PayrollCarryInput,
  type PayrollSourcePayslipEntry,
  PayrollSourceDeductionsService,
} from './payroll-source-deductions.service';

export { assertMonth, lockMonth } from '../payroll-month';

type RunRow = typeof payrollRuns.$inferSelect;
type LineRow = typeof payrollLines.$inferSelect;
type ItemRow = typeof payrollLineItems.$inferSelect;
type AdjustmentRow = typeof payrollLineAdjustments.$inferSelect;
type AdvanceRow = typeof payrollAdvances.$inferSelect;
/** What says which days a run pays: a month, or one person's turn (ADR-0402). */
type RunDays = Pick<RunRow, 'kind' | 'month' | 'turnUserId' | 'turnFrom' | 'turnTo'>;

export interface PayrollItemView {
  id: number;
  key: string;
  name: string;
  source: KpiSource;
  amount: string;
  /** NULL: a MANUAL item nobody scored yet. */
  scorePercent: string | null;
  /** ATTENDANCE: attended ÷ workdays, and what the late days took off. */
  basePercent: string | null;
  penaltyPercent: string | null;
  earned: string;
  note: string | null;
  scoredBy: number | null;
  scoredByName: string | null;
  scoredAt: Date | null;
  /** ADR-0378: below this score the item earns nothing; null = no threshold. */
  thresholdPercent: string | null;
  /** Who scores it; null on the single KPI item (any holder of the score right). */
  evaluatorKind: KpiEvaluatorKind | null;
  evaluatorUserId: number | null;
  evaluatorName: string | null;
  frequency: KpiFrequency;
  rule: KpiRule;
  /** ADR-0385: what Bto computed the score from; null when a person typed it. */
  basis: KpiBasis | null;
}

export interface PayrollAdjustmentView {
  id: number;
  kind: PayrollAdjustmentKind;
  name: string;
  amount: string;
  taxable: boolean;
  createdAt: Date;
}

export interface PayrollAdvanceBrief {
  id: number;
  amount: string;
  paidOn: string;
  note: string | null;
}

/** One payslip. `employerSi` and `totalCost` are HR's side: the employee's own view drops them. */
export interface PayrollLineView {
  id: number;
  runId: number;
  /** TURN (ADR-0402): the pay of `turnFrom`–`turnTo`; `month` is the one the turn ended in. */
  kind: PayrollRunKind;
  month: string;
  turnFrom: string | null;
  turnTo: string | null;
  runStatus: PayrollRunStatus;
  approvedAt: Date | null;
  userId: number;
  fullName: string;
  position: string | null;
  divisionName: string | null;
  /** The fixed salary paid this month: the monthly salary split by the workdays when prorated. */
  baseSalary: string;
  /** The monthly fixed salary of the terms (the snapshot). */
  monthlySalary: string;
  /** Planned workdays inside the employed span, and in the whole month; null before 2026-11-21. */
  salaryDays: number | null;
  salaryMonthDays: number | null;
  paysSocialInsurance: boolean;
  attendanceMeasured: boolean;
  workdays: number | null;
  attendedDays: number | null;
  lateDays: number | null;
  /** ADR-0391: taken off `baseSalary` for the planned hours missed, and what it was counted from. */
  attendanceCut: string;
  attendanceBasis: AttendanceCutBasis | null;
  items: PayrollItemView[];
  adjustments: PayrollAdjustmentView[];
  advances: PayrollAdvanceBrief[];
  sourceDeductions: PayrollSourcePayslipEntry[];
  /** Items without a score, or with ratings still waiting: approval needs 0. */
  unscoredCount: number;
  kpiTotal: string;
  taxableAdditions: string;
  gross: string;
  siBase: string;
  employeeSi: string;
  pitCredit: string;
  pit: string;
  advance: string;
  otherAdditions: string;
  /** What is taken this month, in total and by group (ADR-0359 #6, #8). */
  deductions: string;
  deductionsExpiry: string;
  deductionsCount: string;
  deductionsOther: string;
  /** Deductions the pay did not cover: carried to the next month on approval. */
  carried: string;
  net: string;
  employerSi: string;
  /** Gross + the untaxed additions + the employer's insurance. */
  totalCost: string;
}

export interface PayrollRunTotals {
  baseSalary: string;
  kpiTotal: string;
  gross: string;
  employeeSi: string;
  employerSi: string;
  pit: string;
  advance: string;
  otherAdditions: string;
  deductions: string;
  carried: string;
  net: string;
  totalCost: string;
}

/** Whose turn a run pays, and its days, both ends counted (ADR-0402). */
export interface PayrollTurnView extends PayrollTurnDays {
  fullName: string;
  days: number;
}

export interface PayrollRunView {
  id: number;
  kind: PayrollRunKind;
  month: string;
  /** Null on a month's run. */
  turn: PayrollTurnView | null;
  status: PayrollRunStatus;
  note: string | null;
  settings: PayrollSettings;
  attendanceTo: string | null;
  computedAt: Date;
  createdAt: Date;
  createdByName: string | null;
  /** Who sent it for review (ADR-0359 #10); kept once approved, cleared by an edit. */
  submittedAt: Date | null;
  submittedByName: string | null;
  approvedAt: Date | null;
  approvedByName: string | null;
  reopenedAt: Date | null;
  reopenedByName: string | null;
  reopenReason: string | null;
  lineCount: number;
  unscoredCount: number;
  totals: PayrollRunTotals;
}

export interface PayrollRunDetail extends PayrollRunView {
  /** Open sources assigned since a DRAFT or REVIEW was computed (ADR-0359 #9); 0 once approved. */
  newDeductions: number;
  /** A turn's: the stocktakes that hand it over; approval waits for every one of them. */
  handoverCounts: TurnHandoverCount[];
  lines: PayrollLineView[];
}

/** What a scorer sees (ADR-0235 #10): who, which items, the scores. No amount, no pay. */
export interface PayrollScoringView {
  runId: number;
  month: string;
  status: PayrollRunStatus;
  lines: {
    lineId: number;
    userId: number;
    fullName: string;
    position: string | null;
    divisionName: string | null;
    attendanceMeasured: boolean;
    workdays: number | null;
    attendedDays: number | null;
    lateDays: number | null;
    items: {
      itemId: number;
      name: string;
      scorePercent: string | null;
      note: string | null;
      scoredByName: string | null;
      scoredAt: Date | null;
      thresholdPercent: string | null;
      evaluatorKind: KpiEvaluatorKind | null;
      evaluatorName: string | null;
      frequency: KpiFrequency;
    }[];
  }[];
}

export interface PayrollScoringRun {
  runId: number;
  month: string;
  status: PayrollRunStatus;
  manualCount: number;
  unscoredCount: number;
}

export interface ScoreInput {
  itemId: number;
  /** A percent 0–100 as text, or null to take the score back. */
  scorePercent: string | null;
  note?: string | null;
}

export interface AdjustmentInput {
  kind: PayrollAdjustmentKind;
  name: string;
  amount: string;
  taxable: boolean;
}

export interface PayrollTurnInput extends PayrollTurnDays {
  note: string | null;
}

/** What the attendance system says of one person's month; `measured` false = not tracked. */
type Attendance = { measured: true; counts: PayrollAttendanceCounts } | { measured: false };

/** What a recompute reads afresh for one line: attendance and the fixed salary's day counts. */
interface LineFacts {
  attendance: Attendance;
  /** Null when hr knows no week plan of the person: the salary is then paid whole. */
  salary: PayrollSalaryDays | null;
  /** By item key: what Bto measured (ADR-0385). */
  scores: ReadonlyMap<string, MeasuredKpiScore>;
  /** The planned hours missed (ADR-0391); null when the position takes nothing off for them. */
  missed: AttendanceCutBasis | null;
}

/** Everything read outside the transaction before a run is built or recomputed. */
interface MonthFacts {
  settings: PayrollSettings;
  people: Map<number, PayrollPerson>;
  /** By user, for the tracked people the time report covers. */
  attendance: Map<number, PayrollAttendanceCounts>;
  attendanceTo: string | null;
  /** Each person's month plan: the fixed salary's workdays (ADR-0235, 2026-11-21). */
  plans: Map<number, PersonPlan>;
  /** By user: the hours missed since the day KPIs count from, of the positions that cut them. */
  missed: Map<number, AttendanceCutBasis>;
  /** By user and item key: the ratings' and the tills' month scores (ADR-0385, ADR-0386). */
  scores: Map<number, ReadonlyMap<string, MeasuredKpiScore>>;
}

const ZERO = new Decimal(0);
const NO_SCORES: ReadonlyMap<string, MeasuredKpiScore> = new Map();
const isMonth = eq(payrollRuns.kind, 'MONTH');

/** The turn a run pays, or null for a month's. */
export function turnOf(run: RunDays): PayrollTurnDays | null {
  const { kind, turnUserId, turnFrom, turnTo } = run;
  if (kind !== 'TURN' || turnUserId === null || turnFrom === null || turnTo === null) return null;
  return { userId: turnUserId, from: turnFrom, to: turnTo };
}

/** An item its evaluator rates period by period (ADR-0385): its score is the ratings' average. */
const isRatedItem = (item: Pick<ItemRow, 'source' | 'frequency'>): boolean =>
  item.source === 'MANUAL' && isRatedFrequency(item.frequency);
/** An item Bto scores by itself, from the ratings or the tills: typing over it needs a reason. */
const isMeasuredItem = (item: Pick<ItemRow, 'source' | 'frequency' | 'basis'>): boolean =>
  isRatedItem(item) || (item.source !== 'MANUAL' && item.basis !== null);
/** No score, or one computed while ratings are still waiting: the month is not ready. */
const isUnscored = (item: ItemRow): boolean =>
  item.scorePercent === null || (item.scoredBy === null && (item.basis?.missing ?? 0) > 0);
const money = (value: Decimal): string => value.toFixed(2);
const percentText = (value: Decimal | null): string | null =>
  value === null ? null : value.toString();
const sum = (values: readonly Decimal[]): Decimal =>
  values.reduce((total, value) => total.plus(value), ZERO);

/**
 * The monthly payroll runs (ADR-0235 #8): a DRAFT holds a line per employed person with active pay
 * terms — a snapshot of the salary and the KPI sheet — with the attendance score read from the time
 * report and the fixed salary split by the workdays of the employed span (ADR-0235, 2026-11-21);
 * HR and managers score the work-evaluation items; recomputing re-reads attendance, the workdays,
 * advances and the rates. APPROVED freezes it (the database refuses any change of its lines);
 * reopening needs a reason. Every write of a month runs under that month's advisory lock.
 */
@Injectable()
export class PayrollRunsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly names: UserNamesService,
    private readonly reports: HrReportsService,
    private readonly people: PayrollPeopleService,
    private readonly settings: PayrollSettingsService,
    private readonly terms: PayrollTermsService,
    private readonly sources: PayrollSourceDeductionsService,
    private readonly positionKpis: PayrollPositionKpisService,
    private readonly ratings: PayrollKpiRatingsService,
    private readonly kpiScores: PayrollKpiScoresService,
  ) {
    this.sources.useLineRecompute((tx, month, userId) => this.lineChangedInTx(tx, month, userId));
    this.sources.useTurnPeople(() => this.turnPeople());
    this.ratings.useRatingsChanged((ctx, month, userIds) =>
      this.scoresChanged(ctx, month, userIds),
    );
    this.positionKpis.useMonthlyRunChanged((ctx, positionId) =>
      this.positionMembersChanged(ctx, positionId),
    );
  }

  // ── reads ─────────────────────────────────────────────────────────────────

  async list(): Promise<PayrollRunView[]> {
    return this.briefs(
      await this.db.select().from(payrollRuns).where(isMonth).orderBy(desc(payrollRuns.month)),
    );
  }

  /** The turns' runs (ADR-0402), the latest first. */
  async turns(): Promise<PayrollRunView[]> {
    return this.briefs(
      await this.db
        .select()
        .from(payrollRuns)
        .where(eq(payrollRuns.kind, 'TURN'))
        .orderBy(desc(payrollRuns.turnTo), desc(payrollRuns.id))
        .limit(500),
    );
  }

  private async briefs(runs: readonly RunRow[]): Promise<PayrollRunView[]> {
    const details = await this.details(this.db, runs);
    return details.map(({ lines: _lines, handoverCounts: _counts, ...run }) => run);
  }

  async get(id: number): Promise<PayrollRunDetail> {
    const run = await this.runRow(this.db, id);
    const [detail] = await this.details(this.db, [run]);
    if (!detail) throw notFound('payroll run', id);
    return { ...detail, handoverCounts: await this.handoverCounts(run) };
  }

  async line(runId: number, lineId: number): Promise<PayrollLineView> {
    const run = await this.runRow(this.db, runId);
    const [line] = await this.lineViews(this.db, [run], { lineId });
    if (!line) throw notFound('payroll line', lineId);
    return line;
  }

  /** The caller's own payslips, approved runs only (ADR-0235 #8), newest first; the turns' too. */
  async myPayslips(ctx: AuthContext): Promise<PayrollLineView[]> {
    const runs = await this.db
      .select()
      .from(payrollRuns)
      .where(eq(payrollRuns.status, 'APPROVED'))
      .orderBy(desc(payrollRuns.month), desc(payrollRuns.turnTo), desc(payrollRuns.id));
    return this.lineViews(this.db, runs, { userId: ctx.userId });
  }

  async myPayslip(ctx: AuthContext, month: string): Promise<PayrollLineView> {
    assertMonth(month);
    // The month's own payslip first; an older app asks by the month for a turn's too.
    const runs = await this.db
      .select()
      .from(payrollRuns)
      .where(and(eq(payrollRuns.month, month), eq(payrollRuns.status, 'APPROVED')))
      .orderBy(asc(payrollRuns.kind), desc(payrollRuns.turnTo));
    const [line] = await this.lineViews(this.db, runs, { userId: ctx.userId });
    // The same answer whether the month has no run, a draft, or no line for the caller.
    if (!line) throw new AppError('NOT_FOUND', `no approved payslip for ${month}`, { month });
    return line;
  }

  /**
   * What the month's insurance and tax lists report (ADR-0359 #11): a run's lines, and on a month's
   * the approved turns that ended in it as well, one line a person.
   */
  async taxLines(id: number): Promise<PayrollLineView[]> {
    const run = await this.runRow(this.db, id);
    const turns =
      run.kind === 'TURN'
        ? []
        : await this.db
            .select()
            .from(payrollRuns)
            .where(
              and(
                eq(payrollRuns.kind, 'TURN'),
                eq(payrollRuns.month, run.month),
                eq(payrollRuns.status, 'APPROVED'),
              ),
            );
    const byUser = new Map<number, PayrollLineView>();
    for (const line of await this.lineViews(this.db, [run, ...turns], {})) {
      const before = byUser.get(line.userId);
      byUser.set(line.userId, before ? withTaxesOf(before, line) : line);
    }
    return [...byUser.values()];
  }

  /** The runs a scorer may open: counts only. */
  async scoringRuns(ctx: AuthContext): Promise<PayrollScoringRun[]> {
    assertPayroll(ctx, PAYROLL_SCORE, PAYROLL_MANAGE);
    const { rows } = await this.db.execute<{
      id: string;
      month: string;
      status: PayrollRunStatus;
      manual: string;
      unscored: string;
    }>(sql`
      SELECT r.id::text, r.month, r.status,
             count(i.id)::text AS manual,
             count(i.id) FILTER (WHERE i.score_percent IS NULL)::text AS unscored
        FROM payroll_runs r
        LEFT JOIN payroll_lines l ON l.run_id = r.id
        LEFT JOIN payroll_line_items i ON i.line_id = l.id
         AND i.source NOT IN (${sql.raw(BUILT_KPI_SOURCES.map((value) => `'${value}'`).join(', '))})
         AND NOT (i.source = 'MANUAL' AND i.frequency IN (${sql.raw(KPI_RATED_FREQUENCIES.map((value) => `'${value}'`).join(', '))}))
       WHERE r.kind = 'MONTH'
       GROUP BY r.id
       ORDER BY r.month DESC`);
    return rows.map((row) => ({
      runId: Number.parseInt(row.id, 10),
      month: row.month,
      status: row.status,
      manualCount: Number.parseInt(row.manual, 10),
      unscoredCount: Number.parseInt(row.unscored, 10),
    }));
  }

  async scoring(ctx: AuthContext, runId: number): Promise<PayrollScoringView> {
    assertPayroll(ctx, PAYROLL_SCORE, PAYROLL_MANAGE);
    const run = await this.runRow(this.db, runId);
    const lines = await this.lineViews(this.db, [run], {});
    return {
      runId: run.id,
      month: run.month,
      status: run.status,
      lines: lines
        .map((line) => ({
          lineId: line.id,
          userId: line.userId,
          fullName: line.fullName,
          position: line.position,
          divisionName: line.divisionName,
          // ADR-0359 #4: the month's attendance beside the KPI percent; days, never money.
          attendanceMeasured: line.attendanceMeasured,
          workdays: line.workdays,
          attendedDays: line.attendedDays,
          lateDays: line.lateDays,
          items: line.items
            // What a rater gives period by period is on «KPI-ийн үнэлгээ», not here (ADR-0385).
            .filter((item) => !isBuiltKpiSource(item.source) && !isRatedItem(item))
            .map((item) => ({
              itemId: item.id,
              name: item.name,
              scorePercent: item.scorePercent,
              note: item.note,
              scoredByName: item.scoredByName,
              scoredAt: item.scoredAt,
              thresholdPercent: item.thresholdPercent,
              evaluatorKind: item.evaluatorKind,
              evaluatorName: item.evaluatorName,
              frequency: item.frequency,
            })),
        }))
        .filter((line) => line.items.length > 0),
    };
  }

  // ── writes ────────────────────────────────────────────────────────────────

  /** Builds the month's DRAFT: a line per employed person with active terms. */
  async create(
    ctx: AuthContext,
    input: { month: string; note: string | null },
  ): Promise<PayrollRunDetail> {
    assertPayroll(ctx, PAYROLL_MANAGE);
    assertMonth(input.month);
    if (input.month > businessDate().slice(0, 7)) {
      throw invalid('month', 'notFuture', 'a run is made for this month or an earlier one');
    }
    const note = cleanNote('note', input.note);
    const facts = await this.monthFacts(input.month);
    const id = await inTransaction(this.db, async (tx) => {
      await lockMonth(tx, input.month);
      const [taken] = await tx
        .select({ id: payrollRuns.id })
        .from(payrollRuns)
        .where(and(isMonth, eq(payrollRuns.month, input.month)));
      if (taken) {
        throw new AppError('DUPLICATE_VALUE', `a payroll run for ${input.month} exists`, {
          field: 'month',
          id: taken.id,
        });
      }
      const [run] = await tx
        .insert(payrollRuns)
        .values({
          month: input.month,
          note,
          settings: facts.settings,
          attendanceTo: facts.attendanceTo,
          createdBy: ctx.userId,
        })
        .returning();
      if (!run) throw new Error('payroll run insert returned no row');
      const changed = await this.syncTermsInTx(tx, run, facts);
      await this.computeRunInTx(tx, run, facts);
      await this.audit.record(tx, ctx, {
        action: 'CREATE',
        entity: 'payroll_run',
        entityId: run.id,
        after: { month: run.month, note, lines: changed.added.length, settings: facts.settings },
      });
      return run.id;
    });
    return this.get(id);
  }

  /**
   * Recomputes a DRAFT: attendance, the fixed salary's workdays (the employed span may have been
   * corrected on the card), advances and the rates are read again. With `refreshTerms` the
   * snapshot follows the terms as they are now — salaries, items and who is on the run — and an
   * item that is still on the sheet keeps its score.
   */
  async recompute(ctx: AuthContext, id: number, refreshTerms: boolean): Promise<PayrollRunDetail> {
    assertPayroll(ctx, PAYROLL_MANAGE);
    const facts = await this.facts(await this.runRow(this.db, id));
    await inTransaction(this.db, async (tx) => {
      const run = await this.editableInTx(tx, ctx, id);
      const changed = refreshTerms
        ? await this.syncTermsInTx(tx, run, facts)
        : { added: [], removed: [] };
      await tx
        .update(payrollRuns)
        .set({ settings: facts.settings, attendanceTo: facts.attendanceTo, computedAt: sql`now()` })
        .where(eq(payrollRuns.id, id));
      await this.computeRunInTx(tx, run, facts);
      await this.audit.record(tx, ctx, {
        action: 'RECOMPUTE',
        entity: 'payroll_run',
        entityId: id,
        after: { refreshTerms, ...changed, settings: facts.settings },
      });
    });
    return this.get(id);
  }

  /**
   * Opens the pay of one person's turn (ADR-0402): a run of one line for the days given, with the
   * whole fixed salary and the KPIs of those days. Only a holder of a position paid outside the
   * month, for days that have come and that no other turn of theirs pays.
   */
  async createTurn(ctx: AuthContext, input: PayrollTurnInput): Promise<PayrollRunDetail> {
    assertPayroll(ctx, PAYROLL_MANAGE);
    const note = cleanNote('note', input.note);
    const days = await this.checkedTurn(input);
    const facts = await this.facts(days);
    const id = await inTransaction(this.db, async (tx) => {
      await lockMonth(tx, days.month);
      await this.assertFreeDays(tx, input, null);
      const [run] = await tx
        .insert(payrollRuns)
        .values({
          ...days,
          note,
          settings: facts.settings,
          attendanceTo: facts.attendanceTo,
          createdBy: ctx.userId,
        })
        .returning();
      if (!run) throw new Error('payroll turn insert returned no row');
      await this.syncTermsInTx(tx, run, facts);
      await this.computeRunInTx(tx, run, facts);
      await this.audit.record(tx, ctx, {
        action: 'CREATE',
        entity: 'payroll_run',
        entityId: run.id,
        after: { kind: 'TURN', userId: input.userId, from: input.from, to: input.to, note },
      });
      return run.id;
    });
    return this.get(id);
  }

  /** Other days of a turn not approved yet: everything is computed anew, typed scores stay. */
  async changeTurn(
    ctx: AuthContext,
    id: number,
    input: { from: string; to: string },
  ): Promise<PayrollRunDetail> {
    assertPayroll(ctx, PAYROLL_MANAGE);
    const before = this.turnRow(await this.runRow(this.db, id));
    const turn = { userId: before.turn.userId, ...input };
    const days = await this.checkedTurn(turn);
    const facts = await this.facts(days);
    await inTransaction(this.db, async (tx) => {
      for (const month of [...new Set([before.run.month, days.month])].sort()) {
        await lockMonth(tx, month);
      }
      const run = await this.editableInTx(tx, ctx, id);
      await this.assertFreeDays(tx, turn, id);
      const [moved] = await tx
        .update(payrollRuns)
        .set({
          month: days.month,
          turnFrom: days.turnFrom,
          turnTo: days.turnTo,
          settings: facts.settings,
          attendanceTo: facts.attendanceTo,
          computedAt: sql`now()`,
        })
        .where(eq(payrollRuns.id, id))
        .returning();
      if (!moved) throw notFound('payroll run', id);
      await this.syncTermsInTx(tx, moved, facts);
      await this.computeRunInTx(tx, moved, facts);
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'payroll_run',
        entityId: id,
        before: { from: run.turnFrom, to: run.turnTo },
        after: { from: days.turnFrom, to: days.turnTo },
      });
    });
    return this.get(id);
  }

  /** A turn opened by mistake goes, unless it was approved once: then only its days change. */
  async removeTurn(ctx: AuthContext, id: number): Promise<void> {
    assertPayroll(ctx, PAYROLL_MANAGE);
    await inTransaction(this.db, async (tx) => {
      const { run, turn } = this.turnRow(await this.lockedInTx(tx, id));
      if (run.status === 'APPROVED' || run.reopenedAt !== null) {
        throw new AppError('DOC_STATE_INVALID', `payroll turn ${id} was approved`, {
          status: 'APPROVED',
        });
      }
      const lines = await tx
        .select({ id: payrollLines.id })
        .from(payrollLines)
        .where(eq(payrollLines.runId, id));
      for (const line of lines) await this.deleteLineInTx(tx, line.id);
      await tx.delete(payrollRuns).where(eq(payrollRuns.id, id));
      await this.audit.record(tx, ctx, {
        action: 'DELETE',
        entity: 'payroll_run',
        entityId: id,
        before: { kind: 'TURN', userId: turn.userId, from: turn.from, to: turn.to },
      });
    });
  }

  /** The people paid by the turn: the holders of a position off the month's run (ADR-0400). */
  async turnPeople(): Promise<Set<number>> {
    const [people, offRun] = await Promise.all([
      this.people.all(),
      this.positionKpis.offRunPositions(),
    ]);
    return new Set(people.flatMap((person) => (onMonth(person, offRun) ? [] : [person.userId])));
  }

  /** Scores MANUAL items of a DRAFT (ADR-0235 #4): a percent 0–100 with an optional note. */
  async score(
    ctx: AuthContext,
    id: number,
    scores: readonly ScoreInput[],
  ): Promise<PayrollScoringView> {
    assertPayroll(ctx, PAYROLL_SCORE, PAYROLL_MANAGE);
    if (scores.length === 0) throw invalid('scores', 'arrayNotEmpty', 'at least one score');
    if (scores.length > PAYROLL_LIMITS.maxScores) {
      throw invalid('scores', 'arrayMaxSize', `at most ${PAYROLL_LIMITS.maxScores} scores`);
    }
    const wanted = scores.map((entry, index) => {
      if (entry.scorePercent !== null && !KPI_RACE_PERCENT_PATTERN.test(entry.scorePercent)) {
        throw invalid(`scores[${index}].scorePercent`, 'isPercent', '0 to 100, two decimals');
      }
      return {
        itemId: entry.itemId,
        scorePercent: entry.scorePercent === null ? null : new Decimal(entry.scorePercent),
        note: cleanNote(`scores[${index}].note`, entry.note ?? null),
      };
    });
    if (new Set(wanted.map((entry) => entry.itemId)).size !== wanted.length) {
      throw invalid('scores', 'unique', 'an item is scored once in a request');
    }
    // A hand-typed score taken back gives the ratings' own again.
    const measured = wanted.some((entry) => entry.scorePercent === null)
      ? await this.scoresFor(await this.runRow(this.db, id))
      : null;
    await inTransaction(this.db, async (tx) => {
      const run = await this.editableInTx(tx, ctx, id);
      const items = await tx
        .select({ item: payrollLineItems, line: payrollLines })
        .from(payrollLineItems)
        .innerJoin(payrollLines, eq(payrollLines.id, payrollLineItems.lineId))
        .where(
          and(
            eq(payrollLines.runId, id),
            inArray(
              payrollLineItems.id,
              wanted.map((entry) => entry.itemId),
            ),
          ),
        );
      const found = new Map(items.map((row) => [row.item.id, row]));
      const touched = new Map<number, LineRow>();
      for (const [index, entry] of wanted.entries()) {
        const row = found.get(entry.itemId);
        if (!row) {
          throw invalid(
            `scores[${index}].itemId`,
            'exists',
            `item ${entry.itemId} is not on this run`,
          );
        }
        if (row.item.source === 'ATTENDANCE') {
          throw invalid(
            `scores[${index}].itemId`,
            'manualOnly',
            'the attendance item is scored by the attendance system',
          );
        }
        // Only the race pays more than an item's own amount.
        if (row.item.source !== 'SALES_RACE' && entry.scorePercent?.gt(100)) {
          throw invalid(`scores[${index}].scorePercent`, 'isPercent', '0 to 100, two decimals');
        }
        // Bto has the score from the ratings or the tills: replacing it by hand says why (ADR-0385).
        if (isMeasuredItem(row.item) && entry.scorePercent !== null && entry.note === null) {
          throw invalid(
            `scores[${index}].note`,
            'isNotEmpty',
            'say why Bto’s own score is replaced',
          );
        }
        await tx
          .update(payrollLineItems)
          .set({
            scorePercent: entry.scorePercent,
            note: entry.note,
            scoredBy: entry.scorePercent === null ? null : ctx.userId,
            scoredAt: entry.scorePercent === null ? null : sql`now()`,
          })
          .where(eq(payrollLineItems.id, entry.itemId));
        await this.audit.record(tx, ctx, {
          action: 'SCORE',
          entity: 'payroll_line_item',
          entityId: entry.itemId,
          before: { scorePercent: row.item.scorePercent, note: row.item.note },
          after: { scorePercent: entry.scorePercent, note: entry.note, userId: row.line.userId },
        });
        touched.set(row.line.id, row.line);
      }
      for (const line of touched.values()) {
        await this.computeLineInTx(
          tx,
          run,
          line,
          settingsOf(run.settings),
          undefined,
          measured?.get(line.userId),
        );
      }
    });
    return this.scoring(ctx, id);
  }

  async addAdjustment(
    ctx: AuthContext,
    runId: number,
    lineId: number,
    input: AdjustmentInput,
  ): Promise<PayrollLineView> {
    assertPayroll(ctx, PAYROLL_MANAGE);
    const name = input.name.trim();
    if (name.length === 0) throw invalid('name', 'isNotEmpty', 'a line needs a name');
    if ([...name].length > PAYROLL_LIMITS.maxName) {
      throw invalid('name', 'maxLength', `at most ${PAYROLL_LIMITS.maxName} characters`);
    }
    const amount = amountOf('amount', input.amount);
    if (amount.lte(0)) throw invalid('amount', 'isPositive', 'an amount above zero');
    if (input.kind === 'DEDUCTION' && input.taxable) {
      throw invalid('taxable', 'additionOnly', 'only an addition is taxed with the pay');
    }
    await inTransaction(this.db, async (tx) => {
      const run = await this.editableInTx(tx, ctx, runId);
      const line = await this.lineInTx(tx, runId, lineId);
      const [row] = await tx
        .insert(payrollLineAdjustments)
        .values({
          lineId,
          kind: input.kind,
          name,
          amount,
          taxable: input.taxable,
          createdBy: ctx.userId,
        })
        .returning({ id: payrollLineAdjustments.id });
      if (!row) throw new Error('adjustment insert returned no row');
      await this.audit.record(tx, ctx, {
        action: 'CREATE',
        entity: 'payroll_line_adjustment',
        entityId: row.id,
        after: {
          lineId,
          userId: line.userId,
          kind: input.kind,
          name,
          amount,
          taxable: input.taxable,
        },
      });
      await this.computeLineInTx(tx, run, line, settingsOf(run.settings));
    });
    return this.line(runId, lineId);
  }

  async removeAdjustment(
    ctx: AuthContext,
    runId: number,
    lineId: number,
    adjustmentId: number,
  ): Promise<PayrollLineView> {
    assertPayroll(ctx, PAYROLL_MANAGE);
    await inTransaction(this.db, async (tx) => {
      const run = await this.editableInTx(tx, ctx, runId);
      const line = await this.lineInTx(tx, runId, lineId);
      const [before] = await tx
        .select()
        .from(payrollLineAdjustments)
        .where(
          and(
            eq(payrollLineAdjustments.id, adjustmentId),
            eq(payrollLineAdjustments.lineId, lineId),
          ),
        );
      if (!before) throw notFound('payroll adjustment', adjustmentId);
      await tx.delete(payrollLineAdjustments).where(eq(payrollLineAdjustments.id, adjustmentId));
      await this.audit.record(tx, ctx, {
        action: 'DELETE',
        entity: 'payroll_line_adjustment',
        entityId: adjustmentId,
        before: {
          lineId,
          userId: line.userId,
          kind: before.kind,
          name: before.name,
          amount: before.amount,
          taxable: before.taxable,
        },
      });
      await this.computeLineInTx(tx, run, line, settingsOf(run.settings));
    });
    return this.line(runId, lineId);
  }

  /**
   * HR sends a DRAFT to the accountant (ADR-0359 #10): computed afresh, so the ratings given since
   * are on it (ADR-0385), it must have lines and every item scored, the same as approval asks. Any
   * edit afterwards returns it to DRAFT.
   */
  async submit(ctx: AuthContext, id: number): Promise<PayrollRunDetail> {
    assertPayroll(ctx, PAYROLL_MANAGE);
    const asked = await this.runRow(this.db, id);
    const [facts, counts] = await Promise.all([this.facts(asked), this.handoverCounts(asked)]);
    await inTransaction(this.db, async (tx) => {
      const run = await this.draftInTx(tx, id);
      await tx
        .update(payrollRuns)
        .set({ settings: facts.settings, attendanceTo: facts.attendanceTo, computedAt: sql`now()` })
        .where(eq(payrollRuns.id, id));
      await this.computeRunInTx(tx, run, facts);
      const lines = await this.lineViews(tx, [run], {});
      assertApprovable(run, lines, counts);
      await tx
        .update(payrollRuns)
        .set({ status: 'REVIEW', submittedBy: ctx.userId, submittedAt: sql`now()` })
        .where(eq(payrollRuns.id, id));
      await this.audit.record(tx, ctx, {
        action: 'SUBMIT',
        entity: 'payroll_run',
        entityId: id,
        after: { month: run.month, lines: lines.length },
      });
    });
    return this.get(id);
  }

  /**
   * The accountant freezes a run under REVIEW (ADR-0359 #10). It is computed afresh first
   * (ADR-0359 #9), so every deduction that came in since is on it; what the pay does not cover is
   * carried to the next month. Every MANUAL item must still be scored.
   */
  async approve(ctx: AuthContext, id: number): Promise<PayrollRunDetail> {
    assertPayroll(ctx, PAYROLL_APPROVE);
    const asked = await this.runRow(this.db, id);
    const [facts, counts] = await Promise.all([this.facts(asked), this.handoverCounts(asked)]);
    await inTransaction(this.db, async (tx) => {
      const run = await this.lockedInTx(tx, id);
      if (run.status !== 'REVIEW') {
        throw new AppError('DOC_STATE_INVALID', `payroll run ${id} is ${run.status}`, {
          status: run.status,
        });
      }
      await tx
        .update(payrollRuns)
        .set({ settings: facts.settings, attendanceTo: facts.attendanceTo, computedAt: sql`now()` })
        .where(eq(payrollRuns.id, id));
      const carries = await this.computeRunInTx(tx, run, facts);
      const lines = await this.lineViews(tx, [run], {});
      assertApprovable(run, lines, counts);
      await this.sources.settleInTx(tx, ctx, run, carries);
      if (run.kind === 'TURN') {
        await tx
          .update(payrollAdvances)
          .set({ settledRunId: run.id })
          .where(this.openAdvances(run, [run.turnUserId!]));
      }
      await tx
        .update(payrollRuns)
        .set({ status: 'APPROVED', approvedBy: ctx.userId, approvedAt: sql`now()` })
        .where(eq(payrollRuns.id, id));
      await this.audit.record(tx, ctx, {
        action: 'APPROVE',
        entity: 'payroll_run',
        entityId: id,
        // Generic audit readers do not have payroll access. Monetary snapshots stay in payroll.
        after: { month: run.month, lines: lines.length },
      });
    });
    return this.get(id);
  }

  /** Back to DRAFT, with a reason (ADR-0235 #8); the approver's alone (ADR-0359 #10). */
  async reopen(ctx: AuthContext, id: number, reason: string): Promise<PayrollRunDetail> {
    assertPayroll(ctx, PAYROLL_APPROVE);
    const text = cleanNote('reason', reason);
    if (text === null) throw invalid('reason', 'isNotEmpty', 'reopening needs a reason');
    await inTransaction(this.db, async (tx) => {
      const run = await this.lockedInTx(tx, id);
      if (run.status !== 'APPROVED') {
        throw new AppError('DOC_STATE_INVALID', `payroll run ${id} is ${run.status}`, {
          status: run.status,
        });
      }
      await tx
        .update(payrollRuns)
        .set({
          status: 'DRAFT',
          submittedBy: null,
          submittedAt: null,
          approvedBy: null,
          approvedAt: null,
          reopenedBy: ctx.userId,
          reopenedAt: sql`now()`,
          reopenReason: text,
        })
        .where(eq(payrollRuns.id, id));
      await this.sources.releaseInTx(tx, ctx, run);
      await tx
        .update(payrollAdvances)
        .set({ settledRunId: null })
        .where(eq(payrollAdvances.settledRunId, id));
      const lines = await tx
        .select()
        .from(payrollLines)
        .where(eq(payrollLines.runId, id))
        .orderBy(asc(payrollLines.id));
      for (const line of lines) await this.computeLineInTx(tx, run, line, settingsOf(run.settings));
      await this.audit.record(tx, ctx, {
        action: 'REOPEN',
        entity: 'payroll_run',
        entityId: id,
        before: { approvedBy: run.approvedBy, approvedAt: run.approvedAt },
        after: { month: run.month, reason: text },
      });
    });
    return this.get(id);
  }

  /**
   * For the advances (same transaction, the month's lock held by the caller): refuses when the
   * month's run is APPROVED, and brings the person's DRAFT line up to the advances as they now are.
   * Someone paid by the turn is on no month's run: their open turn follows instead (ADR-0402).
   */
  async advanceChangedInTx(
    tx: Tx,
    actor: AuthContext,
    month: string,
    userId: number,
  ): Promise<void> {
    if ((await this.turnPeople()).has(userId)) {
      for (const run of await this.openTurnsInTx(tx, month, userId)) {
        await this.toDraftInTx(tx, actor, run);
        await this.recomputeUserInTx(tx, run, userId);
      }
      return;
    }
    await this.returnToDraftInTx(tx, actor, month);
    const [run] = await tx
      .select()
      .from(payrollRuns)
      .where(and(isMonth, eq(payrollRuns.month, month)));
    if (!run) return;
    if (run.status === 'APPROVED') {
      throw new AppError('DOC_STATE_INVALID', `the payroll of ${month} is approved`, {
        status: run.status,
        month,
      });
    }
    await this.recomputeUserInTx(tx, run, userId);
  }

  /** For the payroll sources (same transaction, the month locked): recomputes a DRAFT line. */
  private async lineChangedInTx(tx: Tx, month: string, userId: number): Promise<void> {
    const [run] = await tx
      .select()
      .from(payrollRuns)
      .where(and(isMonth, eq(payrollRuns.month, month)));
    if (run?.status === 'DRAFT') await this.recomputeUserInTx(tx, run, userId);
    for (const turn of await this.openTurnsInTx(tx, month, userId)) {
      if (turn.status === 'DRAFT') await this.recomputeUserInTx(tx, turn, userId);
    }
  }

  /** The person's turns that may still take something of a month, each month locked. */
  private async openTurnsInTx(tx: Tx, month: string, userId: number): Promise<RunRow[]> {
    const open = and(
      eq(payrollRuns.kind, 'TURN'),
      eq(payrollRuns.turnUserId, userId),
      month <= businessDate().slice(0, 7) ? undefined : gte(payrollRuns.month, month),
      ne(payrollRuns.status, 'APPROVED'),
    );
    const found = await tx.select({ month: payrollRuns.month }).from(payrollRuns).where(open);
    for (const one of [...new Set(found.map((row) => row.month))].sort()) await lockMonth(tx, one);
    return found.length === 0
      ? []
      : tx.select().from(payrollRuns).where(open).orderBy(asc(payrollRuns.month));
  }

  /** The line's figures from what is on it and what its advances and deductions now are. */
  private async recomputeUserInTx(tx: Tx, run: RunRow, userId: number): Promise<void> {
    const [line] = await tx
      .select()
      .from(payrollLines)
      .where(and(eq(payrollLines.runId, run.id), eq(payrollLines.userId, userId)));
    if (line) await this.computeLineInTx(tx, run, line, settingsOf(run.settings));
  }

  /** Whether the month's pay is approved: nothing it was computed from changes any more. */
  async isApproved(month: string): Promise<boolean> {
    const [run] = await this.db
      .select({ status: payrollRuns.status })
      .from(payrollRuns)
      .where(and(isMonth, eq(payrollRuns.month, month)));
    return run?.status === 'APPROVED';
  }

  /**
   * New ratings (ADR-0385) or a changed sales plan (ADR-0386) of a month that already has a run: its
   * open run takes the scores at once, and one under review returns to HR's draft like any edit. An
   * approved run stays. Without `userIds`, everyone's. The turns with a day in the month follow too.
   */
  async scoresChanged(ctx: AuthContext, month: string, userIds?: readonly number[]): Promise<void> {
    const range = payrollMonthRange(month);
    const open = await this.db
      .select()
      .from(payrollRuns)
      .where(
        and(
          ne(payrollRuns.status, 'APPROVED'),
          sql`CASE ${payrollRuns.kind} WHEN 'MONTH' THEN ${payrollRuns.month} = ${month}
              ELSE ${payrollRuns.turnFrom} <= ${range.to} AND ${payrollRuns.turnTo} >= ${range.from} END`,
        ),
      )
      .orderBy(asc(payrollRuns.month), asc(payrollRuns.id));
    for (const run of open) {
      if (run.turnUserId !== null && userIds && !userIds.includes(run.turnUserId)) continue;
      await this.takeScores(ctx, run, userIds);
    }
  }

  private async takeScores(
    ctx: AuthContext,
    open: RunRow,
    userIds?: readonly number[],
  ): Promise<void> {
    const scores = await this.scoresFor(open);
    await inTransaction(this.db, async (tx) => {
      const run = await this.editableInTx(tx, ctx, open.id);
      const lines = await tx
        .select()
        .from(payrollLines)
        .where(
          and(
            eq(payrollLines.runId, run.id),
            userIds ? inArray(payrollLines.userId, [...userIds]) : undefined,
          ),
        )
        .orderBy(asc(payrollLines.id));
      for (const line of lines) {
        await this.computeLineInTx(
          tx,
          run,
          line,
          settingsOf(run.settings),
          undefined,
          scores.get(line.userId),
        );
      }
    });
  }

  /**
   * A position left the monthly run or came back to it (ADR-0400): its holders' lines leave or join
   * every run that is not approved; nobody else's terms are read again.
   */
  private async positionMembersChanged(ctx: AuthContext, positionId: number): Promise<void> {
    const open = await this.db
      .select({ id: payrollRuns.id, month: payrollRuns.month })
      .from(payrollRuns)
      .where(and(isMonth, ne(payrollRuns.status, 'APPROVED')))
      .orderBy(asc(payrollRuns.month));
    for (const { id, month } of open) {
      const facts = await this.monthFacts(month);
      await inTransaction(this.db, async (tx) => {
        const run = await this.editableInTx(tx, ctx, id);
        const changed = await this.syncTermsInTx(tx, run, facts, positionId);
        if (changed.added.length > 0) {
          const lines = await tx
            .select()
            .from(payrollLines)
            .where(and(eq(payrollLines.runId, id), inArray(payrollLines.userId, changed.added)));
          for (const line of lines) {
            await this.computeLineInTx(
              tx,
              run,
              line,
              settingsOf(run.settings),
              this.lineFactsOf(facts, month, line.userId),
            );
          }
        }
        if (changed.added.length + changed.removed.length === 0) return;
        await this.audit.record(tx, ctx, {
          action: 'RECOMPUTE',
          entity: 'payroll_run',
          entityId: id,
          after: { positionId, ...changed },
        });
      });
    }
  }

  // ── inside ────────────────────────────────────────────────────────────────

  /** What a run is computed from, read before the transaction opens. */
  private facts(run: RunDays): Promise<MonthFacts> {
    const turn = turnOf(run);
    return turn ? this.turnFacts(turn) : this.monthFacts(run.month);
  }

  /**
   * One person's turn (ADR-0402): the attendance and the scores of its days. No planned days and no
   * missed hours, so the fixed salary is paid whole however long the turn was.
   */
  private async turnFacts(turn: PayrollTurnDays): Promise<MonthFacts> {
    const today = businessDate();
    const [settings, people, report, scores] = await Promise.all([
      this.settings.get(),
      this.people.byId(),
      this.reports.days(turn),
      this.kpiScores.scoresOfTurn(turn),
    ]);
    return {
      settings,
      people,
      attendance: attendanceOfRows(report.rows),
      attendanceTo: turn.to > today ? today : turn.to,
      plans: new Map(),
      scores: new Map([[turn.userId, scores]]),
      missed: new Map(),
    };
  }

  /** The scores Bto knows of a run's days, by user and item key. */
  private async scoresFor(
    run: RunDays,
  ): Promise<ReadonlyMap<number, ReadonlyMap<string, MeasuredKpiScore>>> {
    const turn = turnOf(run);
    return turn
      ? new Map([[turn.userId, await this.kpiScores.scoresOfTurn(turn)]])
      : this.kpiScores.scoresOf(run.month);
  }

  private async handoverCounts(run: RunDays): Promise<TurnHandoverCount[]> {
    const turn = turnOf(run);
    return turn ? this.kpiScores.handoverCounts(turn) : [];
  }

  /** A turn's person and days as a run keeps them; refuses what is not a turn to pay. */
  private async checkedTurn(turn: PayrollTurnDays): Promise<{
    kind: 'TURN';
    month: string;
    turnUserId: number;
    turnFrom: string;
    turnTo: string;
  }> {
    const { userId, from, to } = turn;
    if (!isIsoDate(from)) throw invalid('from', 'isDate', 'YYYY-MM-DD');
    if (!isIsoDate(to)) throw invalid('to', 'isDate', 'YYYY-MM-DD');
    if (to < from) throw invalid('to', 'afterFrom', 'on or after from');
    if (to > businessDate()) throw invalid('to', 'notFuture', 'a turn is paid once it is over');
    if (turnDays(from, to) > PAYROLL_TURN_LIMITS.maxDays) {
      throw invalid('to', 'range', `at most ${PAYROLL_TURN_LIMITS.maxDays} days`);
    }
    const month = turnMonth(to);
    const [people, offRun, own] = await Promise.all([
      this.people.byId(),
      this.positionKpis.offRunPositions(),
      this.terms.activeFor(this.db, month, userId),
    ]);
    const person = people.get(userId);
    if (!person || !employedIn(person, from, to)) {
      throw invalid('userId', 'exists', `employee ${userId} does not work here in those days`);
    }
    if (onMonth(person, offRun)) {
      throw invalid('userId', 'paidByTurn', 'the position is paid by the month');
    }
    if (!own) throw invalid('userId', 'hasTerms', 'no salary is set for this employee');
    return { kind: 'TURN', month, turnUserId: userId, turnFrom: from, turnTo: to };
  }

  /** A day is paid once: no other turn of the person holds one of these. */
  private async assertFreeDays(tx: Tx, turn: PayrollTurnDays, own: number | null): Promise<void> {
    const [taken] = await tx
      .select({ id: payrollRuns.id })
      .from(payrollRuns)
      .where(
        and(
          eq(payrollRuns.kind, 'TURN'),
          eq(payrollRuns.turnUserId, turn.userId),
          lte(payrollRuns.turnFrom, turn.to),
          gte(payrollRuns.turnTo, turn.from),
          own === null ? undefined : ne(payrollRuns.id, own),
        ),
      )
      .limit(1);
    if (taken) {
      throw new AppError('DUPLICATE_VALUE', 'another turn of this employee holds these days', {
        field: 'from',
        id: taken.id,
      });
    }
  }

  private turnRow(run: RunRow): { run: RunRow; turn: PayrollTurnDays } {
    const turn = turnOf(run);
    if (!turn) throw notFound('payroll turn', run.id);
    return { run, turn };
  }

  /** The rates, the staff and the month's attendance, read before the transaction opens. */
  private async monthFacts(month: string): Promise<MonthFacts> {
    const range = payrollMonthRange(month);
    const today = businessDate();
    const [settings, people, plans, report, scores, kpiFrom, cutting] = await Promise.all([
      this.settings.get(),
      this.people.byId(),
      this.people.plans(month),
      range.from > today
        ? Promise.resolve({ rows: [] })
        : this.reports.days({ from: range.from, to: range.to }),
      this.kpiScores.scoresOf(month),
      this.settings.kpiFrom(),
      this.positionKpis.deductingPositions(),
    ]);
    return {
      settings,
      people,
      attendance: attendanceOfRows(report.rows),
      attendanceTo: range.from > today ? null : range.to > today ? today : range.to,
      plans,
      scores,
      missed: missedHours({ month, today, kpiFrom, cutting, people, plans, rows: report.rows }),
    };
  }

  /**
   * What a line reads afresh on create and recompute: the attendance counts (the time report holds
   * only the days inside the employed span, so a newcomer is never absent before they joined) and
   * the fixed salary's day counts from the person's own week plan and employed span.
   */
  private lineFactsOf(facts: MonthFacts, month: string, userId: number): LineFacts {
    const person = facts.people.get(userId);
    const plan = facts.plans.get(userId);
    return {
      attendance: this.attendanceOf(facts, userId),
      salary:
        person && plan ? salaryDays(month, plan.onDate, person.employedOn, person.leftOn) : null,
      scores: facts.scores.get(userId) ?? NO_SCORES,
      missed: facts.missed.get(userId) ?? null,
    };
  }

  private attendanceOf(facts: MonthFacts, userId: number): Attendance {
    const person = facts.people.get(userId);
    if (person && !person.tracked) return { measured: false };
    return {
      measured: true,
      counts: facts.attendance.get(userId) ?? { workdays: 0, attendedDays: 0, lateDays: 0 },
    };
  }

  /**
   * Brings the run's lines to the terms as they are: adds the people who belong on the month and
   * have none, removes those who no longer do, and rewrites each snapshot, an item keeping its
   * score by its key. Holders of a position paid outside the month (ADR-0400) belong on none.
   * Returns who came and went, for the audit. `positionId`: only that position's people.
   */
  private async syncTermsInTx(
    tx: Tx,
    run: RunRow,
    facts: MonthFacts,
    positionId?: number,
  ): Promise<{ added: number[]; removed: number[] }> {
    if (run.kind === 'TURN') return this.syncTurnInTx(tx, run, facts);
    const range = payrollMonthRange(run.month);
    const terms = await this.terms.activeByUser(tx, run.month);
    const kpis = await this.positionKpis.itemsByPosition(tx);
    const offRun = await this.positionKpis.offRunPositions(tx);
    const asked = (person: PayrollPerson | undefined) =>
      positionId === undefined || person?.positionId === positionId;
    const lines = await tx.select().from(payrollLines).where(eq(payrollLines.runId, run.id));
    const byUser = new Map(lines.map((line) => [line.userId, line]));
    const added: number[] = [];
    const removed: number[] = [];
    for (const line of lines) {
      const person = facts.people.get(line.userId);
      if (!asked(person)) continue;
      if (terms.has(line.userId) && person && onMonthlyRun(person, range, offRun)) continue;
      await this.deleteLineInTx(tx, line.id);
      byUser.delete(line.userId);
      removed.push(line.userId);
    }
    const userIds = [...terms.keys()].sort((a, b) => a - b);
    for (const userId of userIds) {
      const person = facts.people.get(userId);
      const own = terms.get(userId);
      if (!person || !own || !asked(person) || !onMonthlyRun(person, range, offRun)) continue;
      const created = await this.upsertLineInTx(tx, run, person, own, byUser.get(userId), kpis);
      if (created) added.push(userId);
    }
    return { added, removed };
  }

  /** The one line of a turn, with the person's terms of the month it ends in (ADR-0402). */
  private async syncTurnInTx(
    tx: Tx,
    run: RunRow,
    facts: MonthFacts,
  ): Promise<{ added: number[]; removed: number[] }> {
    const { turn } = this.turnRow(run);
    const person = facts.people.get(turn.userId);
    const own = await this.terms.activeFor(tx, run.month, turn.userId);
    if (!person || !own) return { added: [], removed: [] };
    const [line] = await tx.select().from(payrollLines).where(eq(payrollLines.runId, run.id));
    const kpis = await this.positionKpis.itemsByPosition(tx);
    const created = await this.upsertLineInTx(tx, run, person, own, line, kpis);
    return { added: created ? [turn.userId] : [], removed: [] };
  }

  private async deleteLineInTx(tx: Tx, lineId: number): Promise<void> {
    await tx.delete(payrollLineItems).where(eq(payrollLineItems.lineId, lineId));
    await tx.delete(payrollLineAdjustments).where(eq(payrollLineAdjustments.lineId, lineId));
    await tx.delete(payrollLines).where(eq(payrollLines.id, lineId));
  }

  /** Writes one person's snapshot and KPI items onto the run; true when the line is new. */
  private async upsertLineInTx(
    tx: Tx,
    run: RunRow,
    person: PayrollPerson,
    own: ActivePayTerms,
    existing: LineRow | undefined,
    kpis: ReadonlyMap<number, PositionKpiItem[]>,
  ): Promise<boolean> {
    const snapshot = {
      fullName: person.fullName,
      position: own.position,
      divisionName: person.divisionName,
      baseSalary: new Decimal(own.baseSalary),
      paysSocialInsurance: own.paysSocialInsurance,
    };
    let line = existing;
    if (line) {
      await tx
        .update(payrollLines)
        .set({ ...snapshot, updatedAt: sql`now()` })
        .where(eq(payrollLines.id, line.id));
    } else {
      [line] = await tx
        .insert(payrollLines)
        .values({
          runId: run.id,
          userId: person.userId,
          ...snapshot,
          kpiTotal: ZERO,
          taxableAdditions: ZERO,
          gross: ZERO,
          siBase: ZERO,
          employeeSi: ZERO,
          employerSi: ZERO,
          pitCredit: ZERO,
          pit: ZERO,
          advance: ZERO,
          otherAdditions: ZERO,
          deductions: ZERO,
          net: ZERO,
        })
        .returning();
      if (!line) throw new Error('payroll line insert returned no row');
    }
    // ADR-0359 #4: one KPI item worth the KPI amount, earned by the month's percent — unless the
    // person's position defines KPI items (ADR-0378 #4): the amount is then split over them, and
    // an item of a longer period joins in the month that closes it.
    const single = new Decimal(own.kpiAmount).gt(0) ? [kpiItem(own.kpiAmount)] : [];
    const defined = person.positionId === null ? [] : (kpis.get(person.positionId) ?? []);
    const fromPosition = positionSheet(defined, own.kpiAmount, run.month, person.managerUserId);
    const sheet =
      fromPosition === null
        ? single
        : monthlyKpiTotal(defined).gt(0)
          ? fromPosition
          : [...single, ...fromPosition];
    await this.syncItemsInTx(tx, line.id, sheet);
    return !existing;
  }

  /**
   * For a salary saved «from this month» (same transaction): refuses once the month is approved,
   * and brings the person's DRAFT line up to the new salary.
   */
  async salaryChangedInTx(tx: Tx, month: string, userId: number): Promise<void> {
    for (const turn of await this.openTurnsInTx(tx, month, userId)) {
      if (turn.status !== 'DRAFT') continue;
      const facts = await this.facts(turn);
      await this.syncTurnInTx(tx, turn, facts);
      await this.computeRunInTx(tx, turn, facts);
    }
    const [run] = await tx
      .select()
      .from(payrollRuns)
      .where(and(isMonth, eq(payrollRuns.month, month)));
    if (!run) return;
    if (run.status === 'APPROVED') {
      throw new AppError('DOC_STATE_INVALID', `the payroll of ${month} is approved`, {
        status: run.status,
        month,
      });
    }
    const own = await this.terms.activeFor(tx, month, userId);
    const facts = await this.monthFacts(month);
    const person = facts.people.get(userId);
    const range = payrollMonthRange(month);
    const offRun = await this.positionKpis.offRunPositions(tx);
    if (!own || !person || !onMonthlyRun(person, range, offRun)) return;
    const [existing] = await tx
      .select()
      .from(payrollLines)
      .where(and(eq(payrollLines.runId, run.id), eq(payrollLines.userId, userId)));
    const kpis = await this.positionKpis.itemsByPosition(tx);
    await this.upsertLineInTx(tx, run, person, own, existing, kpis);
    const [line] = await tx
      .select()
      .from(payrollLines)
      .where(and(eq(payrollLines.runId, run.id), eq(payrollLines.userId, userId)));
    if (line)
      await this.computeLineInTx(
        tx,
        run,
        line,
        settingsOf(run.settings),
        this.lineFactsOf(facts, month, userId),
      );
  }

  private async syncItemsInTx(
    tx: Tx,
    lineId: number,
    sheet: readonly KpiSheetItem[],
  ): Promise<void> {
    const existing = await tx
      .select()
      .from(payrollLineItems)
      .where(eq(payrollLineItems.lineId, lineId));
    const byKey = new Map(existing.map((item) => [item.key, item]));
    const keys = new Set(sheet.map((item) => item.key));
    for (const item of existing) {
      if (!keys.has(item.key)) {
        await tx.delete(payrollLineItems).where(eq(payrollLineItems.id, item.id));
      }
    }
    for (const item of sheet) {
      const before = byKey.get(item.key);
      const values = {
        name: item.name,
        source: item.source,
        amount: new Decimal(item.amount),
        sort: item.sort,
        thresholdPercent:
          item.thresholdPercent === undefined || item.thresholdPercent === null
            ? null
            : new Decimal(item.thresholdPercent),
        evaluatorKind: item.evaluatorKind ?? null,
        evaluatorUserId: item.evaluatorUserId ?? null,
        frequency: item.frequency ?? ('MONTHLY' as const),
        rule: item.rule ?? ('SCORE' as const),
      };
      if (!before) {
        // The KPI percent starts at 100 (ADR-0359 #4) until HR sets the month's own.
        await tx.insert(payrollLineItems).values({
          lineId,
          key: item.key,
          ...values,
          scorePercent: item.key === KPI_ITEM_KEY ? new Decimal(100) : null,
          earned: ZERO,
        });
      } else if (before.source !== item.source) {
        // Another source is another score: a person's percent is not the attendance system's.
        await tx
          .update(payrollLineItems)
          .set({
            ...values,
            scorePercent: null,
            basis: null,
            basePercent: null,
            penaltyPercent: null,
            note: null,
            scoredBy: null,
            scoredAt: null,
          })
          .where(eq(payrollLineItems.id, before.id));
      } else {
        await tx.update(payrollLineItems).set(values).where(eq(payrollLineItems.id, before.id));
      }
    }
  }

  private async computeRunInTx(
    tx: Tx,
    run: RunRow,
    facts: MonthFacts,
  ): Promise<PayrollCarryInput[]> {
    const lines = await tx
      .select()
      .from(payrollLines)
      .where(eq(payrollLines.runId, run.id))
      .orderBy(asc(payrollLines.id));
    const carries: PayrollCarryInput[] = [];
    for (const line of lines) {
      const carry = await this.computeLineInTx(
        tx,
        run,
        line,
        facts.settings,
        this.lineFactsOf(facts, run.month, line.userId),
      );
      carries.push(carry);
    }
    return carries;
  }

  /**
   * One line's arithmetic, all of it through @tugeel/shared/payroll: the fixed salary split by the
   * workdays, each item's earned amount, the adjustment lines, the month's live advances, then the
   * totals. With `fresh` the attendance item is scored anew and the salary's day counts are taken
   * again; without it the counts and that score stay as they were (the snapshot). An item Bto
   * measures takes its score from `scores` (ADR-0385, ADR-0386) unless a person typed another over it.
   */
  private async computeLineInTx(
    tx: Tx,
    run: RunRow,
    line: LineRow,
    settings: PayrollSettings,
    fresh?: LineFacts,
    scores: ReadonlyMap<string, MeasuredKpiScore> | undefined = fresh?.scores,
  ): Promise<PayrollCarryInput> {
    const attendance = fresh?.attendance;
    const [items, adjustments, advances, sourceTotals, earlier] = await Promise.all([
      tx.select().from(payrollLineItems).where(eq(payrollLineItems.lineId, line.id)),
      tx.select().from(payrollLineAdjustments).where(eq(payrollLineAdjustments.lineId, line.id)),
      tx
        .select({ amount: payrollAdvances.amount })
        .from(payrollAdvances)
        .where(this.openAdvances(run, [line.userId])),
      this.sources.totalsInTx(tx, run, line.userId),
      this.earlierTaxesInTx(tx, run, line.userId),
    ]);
    const earned: Decimal[] = [];
    for (const item of items) {
      let score = item.scorePercent;
      let base = item.basePercent;
      let penalty = item.penaltyPercent;
      let basis = item.basis;
      const measured = scores?.get(item.key);
      if (measured) {
        // The basis follows what was measured even under a hand-typed score, so both can be compared.
        basis = measured.basis;
        if (item.scoredBy === null) score = measured.scorePercent;
      }
      if (item.source === 'ATTENDANCE' && attendance) {
        if (attendance.measured) {
          const result = attendanceScore(attendance.counts, settings.latePenaltyPercent);
          score = result.scorePercent;
          base = result.basePercent;
          penalty = Decimal.min(result.penaltyPercent, 100);
        } else {
          // Not tracked by the attendance system: nothing to take off.
          score = new Decimal(100);
          base = null;
          penalty = null;
        }
      }
      const amount = score === null ? ZERO : itemEarned(item, score);
      earned.push(amount);
      await tx
        .update(payrollLineItems)
        .set({
          scorePercent: score,
          basis,
          basePercent: base,
          penaltyPercent: penalty,
          earned: amount,
        })
        .where(eq(payrollLineItems.id, item.id));
    }
    const of = (kind: PayrollAdjustmentKind, taxable: boolean) =>
      sum(
        adjustments
          .filter((row) => row.kind === kind && row.taxable === taxable)
          .map((row) => row.amount),
      );
    // The salary's day counts: read again on create and recompute, else the line's own.
    const days: PayrollSalaryDays | null = fresh
      ? fresh.salary
      : line.salaryDays !== null && line.salaryMonthDays !== null
        ? { days: line.salaryDays, monthDays: line.salaryMonthDays }
        : null;
    const salaryPaid = days
      ? proratedSalary(line.baseSalary, days.days, days.monthDays)
      : toMoney(line.baseSalary);
    // ADR-0391: the salary of the planned hours missed is not earned, so it leaves before the
    // insurance and the tax; between recomputes the line keeps what was counted.
    const missed = fresh ? fresh.missed : line.attendanceBasis;
    const cut = missed ? attendanceCut(line.baseSalary, salaryPaid, missed) : ZERO;
    // The pay before any deduction is the room the deductions are capped to (ADR-0359 #8): the
    // net never goes below zero because of them, the advance alone may still take it below.
    const totals = laterPayslipTotals(
      {
        baseSalary: salaryPaid.minus(cut),
        kpiEarned: earned,
        taxableAdditions: of('ADDITION', true),
        otherAdditions: of('ADDITION', false).plus(sourceTotals.refunds),
        deductions: ZERO,
        advance: sum(advances.map((row) => row.amount)),
        paysSocialInsurance: line.paysSocialInsurance,
      },
      settings,
      earlier,
    );
    const otherAdjustments = of('DEDUCTION', false);
    const capped = capDeductions(totals.net, {
      EXPIRY: sourceTotals.groups.EXPIRY,
      STOCK_COUNT: sourceTotals.groups.STOCK_COUNT,
      OTHER: sourceTotals.groups.OTHER.plus(otherAdjustments),
    });
    // ADR-0359 #4: the month's attendance stays on the line beside the KPI %, scored or not.
    await tx
      .update(payrollLines)
      .set({
        ...(attendance
          ? {
              attendanceMeasured: attendance.measured,
              workdays: attendance.measured ? attendance.counts.workdays : null,
              attendedDays: attendance.measured ? attendance.counts.attendedDays : null,
              lateDays: attendance.measured ? attendance.counts.lateDays : null,
            }
          : {}),
        ...(fresh
          ? { salaryDays: days?.days ?? null, salaryMonthDays: days?.monthDays ?? null }
          : {}),
        salaryPaid,
        attendanceCut: cut,
        attendanceBasis: missed,
        kpiTotal: totals.kpiTotal,
        taxableAdditions: of('ADDITION', true),
        gross: totals.gross,
        siBase: totals.siBase,
        employeeSi: totals.employeeSi,
        employerSi: totals.employerSi,
        pitCredit: totals.pitCredit,
        pit: totals.pit,
        advance: totals.advance,
        otherAdditions: totals.otherAdditions,
        deductions: capped.appliedTotal,
        deductionsExpiry: capped.applied.EXPIRY,
        deductionsCount: capped.applied.STOCK_COUNT,
        deductionsOther: capped.applied.OTHER,
        carried: capped.carriedTotal,
        net: totals.net.minus(capped.appliedTotal),
        updatedAt: sql`now()`,
      })
      .where(eq(payrollLines.id, line.id));
    return { userId: line.userId, capped, otherAdjustments };
  }

  /**
   * The advances a run not approved yet deducts: a month's own; a turn's, every one due
   * already that no approved turn and no month's payslip of the person has taken (ADR-0402).
   */
  private openAdvances(run: RunRow, userIds: readonly number[]) {
    return and(
      inArray(payrollAdvances.userId, [...userIds]),
      isNull(payrollAdvances.voidedAt),
      isNull(payrollAdvances.settledRunId),
      run.kind === 'MONTH'
        ? eq(payrollAdvances.month, run.month)
        : and(
            lte(payrollAdvances.month, lastMonthTaken(run)),
            notExists(
              this.db
                .select({ one: sql`1` })
                .from(payrollLines)
                .innerJoin(payrollRuns, eq(payrollRuns.id, payrollLines.runId))
                .where(
                  and(
                    isMonth,
                    eq(payrollRuns.month, payrollAdvances.month),
                    eq(payrollLines.userId, payrollAdvances.userId),
                  ),
                ),
            ),
          ),
    );
  }

  /** What the person's other approved payslips of the month were already charged (ADR-0402). */
  private async earlierTaxesInTx(tx: Tx, run: RunRow, userId: number): Promise<PayslipTaxes> {
    const rows = await tx
      .select({
        gross: payrollLines.gross,
        siBase: payrollLines.siBase,
        employeeSi: payrollLines.employeeSi,
        employerSi: payrollLines.employerSi,
        pitCredit: payrollLines.pitCredit,
        pit: payrollLines.pit,
      })
      .from(payrollLines)
      .innerJoin(payrollRuns, eq(payrollRuns.id, payrollLines.runId))
      .where(
        and(
          eq(payrollLines.userId, userId),
          eq(payrollRuns.month, run.month),
          eq(payrollRuns.status, 'APPROVED'),
          ne(payrollRuns.id, run.id),
        ),
      );
    const of = (key: keyof PayslipTaxes) => sum(rows.map((row) => row[key]));
    return {
      gross: of('gross'),
      siBase: of('siBase'),
      employeeSi: of('employeeSi'),
      employerSi: of('employerSi'),
      pitCredit: of('pitCredit'),
      pit: of('pit'),
    };
  }

  private async runRow(executor: Db | Tx, id: number): Promise<RunRow> {
    const [run] = await executor.select().from(payrollRuns).where(eq(payrollRuns.id, id));
    if (!run) throw notFound('payroll run', id);
    return run;
  }

  /** The run under its month's lock, read after the lock is held. */
  private async lockedInTx(tx: Tx, id: number): Promise<RunRow> {
    const { month } = await this.runRow(tx, id);
    await lockMonth(tx, month);
    return this.runRow(tx, id);
  }

  /**
   * An edit of a month under REVIEW returns it to DRAFT (ADR-0359 #10): HR sends it again once
   * done. The caller holds the month's lock. An APPROVED month is left for the caller to refuse.
   */
  async returnToDraftInTx(tx: Tx, actor: AuthContext, month: string): Promise<void> {
    const [run] = await tx
      .select()
      .from(payrollRuns)
      .where(and(isMonth, eq(payrollRuns.month, month)));
    if (run) await this.toDraftInTx(tx, actor, run);
  }

  private async toDraftInTx(tx: Tx, actor: AuthContext, run: RunRow): Promise<void> {
    if (run.status !== 'REVIEW') return;
    await tx
      .update(payrollRuns)
      .set({ status: 'DRAFT', submittedBy: null, submittedAt: null })
      .where(eq(payrollRuns.id, run.id));
    await this.audit.record(tx, actor, {
      action: 'RETURN_TO_DRAFT',
      entity: 'payroll_run',
      entityId: run.id,
      before: { submittedBy: run.submittedBy, submittedAt: run.submittedAt },
      after: { month: run.month },
    });
  }

  /** A DRAFT to edit; one under REVIEW returns to DRAFT first. */
  private async editableInTx(tx: Tx, actor: AuthContext, id: number): Promise<RunRow> {
    await this.toDraftInTx(tx, actor, await this.lockedInTx(tx, id));
    return this.draftInTx(tx, id);
  }

  private async draftInTx(tx: Tx, id: number): Promise<RunRow> {
    const run = await this.lockedInTx(tx, id);
    if (run.status !== 'DRAFT') {
      throw new AppError('DOC_STATE_INVALID', `payroll run ${id} is ${run.status}`, {
        status: run.status,
      });
    }
    return run;
  }

  private async lineInTx(tx: Tx, runId: number, lineId: number): Promise<LineRow> {
    const [line] = await tx
      .select()
      .from(payrollLines)
      .where(and(eq(payrollLines.id, lineId), eq(payrollLines.runId, runId)));
    if (!line) throw notFound('payroll line', lineId);
    return line;
  }

  private async details(executor: Db | Tx, runs: readonly RunRow[]): Promise<PayrollRunDetail[]> {
    if (runs.length === 0) return [];
    const lines = await this.lineViews(executor, runs, {});
    const names = await this.names.namesOf(
      runs.flatMap((run) =>
        [run.createdBy, run.submittedBy, run.approvedBy, run.reopenedBy, run.turnUserId].filter(
          (id): id is number => id !== null,
        ),
      ),
      executor,
    );
    return Promise.all(
      runs.map(async (run) => {
        const own = lines.filter((line) => line.runId === run.id);
        return {
          id: run.id,
          kind: run.kind,
          month: run.month,
          turn: turnView(run, names),
          status: run.status,
          note: run.note,
          settings: settingsOf(run.settings),
          attendanceTo: run.attendanceTo,
          computedAt: run.computedAt,
          createdAt: run.createdAt,
          createdByName: names.get(run.createdBy) ?? null,
          approvedAt: run.approvedAt,
          approvedByName: run.approvedBy === null ? null : (names.get(run.approvedBy) ?? null),
          reopenedAt: run.reopenedAt,
          reopenedByName: run.reopenedBy === null ? null : (names.get(run.reopenedBy) ?? null),
          reopenReason: run.reopenReason,
          submittedAt: run.submittedAt,
          submittedByName: run.submittedBy === null ? null : (names.get(run.submittedBy) ?? null),
          newDeductions:
            run.status !== 'APPROVED' ? await this.sources.newSinceCount(executor, run) : 0,
          handoverCounts: [],
          lineCount: own.length,
          unscoredCount: own.reduce((count, line) => count + line.unscoredCount, 0),
          totals: totalsOf(own),
          lines: own,
        };
      }),
    );
  }

  /** The payslips of some runs, optionally one person's or one line, ordered by name. */
  private async lineViews(
    executor: Db | Tx,
    runs: readonly RunRow[],
    filter: { userId?: number; lineId?: number },
  ): Promise<PayrollLineView[]> {
    if (runs.length === 0) return [];
    const runById = new Map(runs.map((run) => [run.id, run]));
    const lines = await executor
      .select()
      .from(payrollLines)
      .where(
        and(
          inArray(payrollLines.runId, [...runById.keys()]),
          filter.userId === undefined ? undefined : eq(payrollLines.userId, filter.userId),
          filter.lineId === undefined ? undefined : eq(payrollLines.id, filter.lineId),
        ),
      )
      .orderBy(asc(payrollLines.fullName), asc(payrollLines.id));
    if (lines.length === 0) return [];
    const lineIds = lines.map((line) => line.id);
    const userIds = [...new Set(lines.map((line) => line.userId))];
    const sourceEntries = new Map<number, (PayrollSourcePayslipEntry & { userId: number })[]>();
    for (const run of runs)
      sourceEntries.set(run.id, await this.sources.payslipEntries(executor, run, userIds));
    const items: ItemRow[] = await executor
      .select()
      .from(payrollLineItems)
      .where(inArray(payrollLineItems.lineId, lineIds))
      .orderBy(asc(payrollLineItems.sort), asc(payrollLineItems.id));
    const adjustments: AdjustmentRow[] = await executor
      .select()
      .from(payrollLineAdjustments)
      .where(inArray(payrollLineAdjustments.lineId, lineIds))
      .orderBy(asc(payrollLineAdjustments.id));
    const advances = await this.advancesOf(executor, runs, userIds);
    const names = await this.names.namesOf(
      items.flatMap((item) =>
        [item.scoredBy, item.evaluatorUserId].filter((id): id is number => id !== null),
      ),
      executor,
    );
    const byRunOrder = new Map(runs.map((run, index) => [run.id, index]));
    return lines
      .map((line): PayrollLineView => {
        const run = runById.get(line.runId);
        if (!run) throw new Error('payroll line without its run');
        const own = items.filter((item) => item.lineId === line.id);
        return {
          id: line.id,
          runId: run.id,
          kind: run.kind,
          month: run.month,
          turnFrom: run.turnFrom,
          turnTo: run.turnTo,
          runStatus: run.status,
          approvedAt: run.approvedAt,
          userId: line.userId,
          fullName: line.fullName,
          position: line.position,
          divisionName: line.divisionName,
          baseSalary: money(line.salaryPaid ?? line.baseSalary),
          monthlySalary: money(line.baseSalary),
          salaryDays: line.salaryDays,
          salaryMonthDays: line.salaryMonthDays,
          paysSocialInsurance: line.paysSocialInsurance,
          attendanceMeasured: line.attendanceMeasured,
          workdays: line.workdays,
          attendedDays: line.attendedDays,
          lateDays: line.lateDays,
          attendanceCut: money(line.attendanceCut),
          attendanceBasis: line.attendanceBasis,
          items: own.map((item) => ({
            id: item.id,
            key: item.key,
            name: item.name,
            source: item.source,
            amount: money(item.amount),
            scorePercent: percentText(item.scorePercent),
            basePercent: percentText(item.basePercent),
            penaltyPercent: percentText(item.penaltyPercent),
            earned: money(item.earned),
            note: item.note,
            scoredBy: item.scoredBy,
            scoredByName: item.scoredBy === null ? null : (names.get(item.scoredBy) ?? null),
            scoredAt: item.scoredAt,
            thresholdPercent: percentText(item.thresholdPercent),
            evaluatorKind: item.evaluatorKind,
            evaluatorUserId: item.evaluatorUserId,
            evaluatorName:
              item.evaluatorUserId === null ? null : (names.get(item.evaluatorUserId) ?? null),
            frequency: item.frequency,
            rule: item.rule,
            basis: item.basis,
          })),
          adjustments: adjustments
            .filter((row) => row.lineId === line.id)
            .map((row) => ({
              id: row.id,
              kind: row.kind,
              name: row.name,
              amount: money(row.amount),
              taxable: row.taxable,
              createdAt: row.createdAt,
            })),
          advances: (advances.get(run.id) ?? [])
            .filter((row) => row.userId === line.userId)
            .map((row) => ({
              id: row.id,
              amount: money(row.amount),
              paidOn: row.paidOn,
              note: row.note,
            })),
          sourceDeductions: (sourceEntries.get(run.id) ?? [])
            .filter((entry) => entry.userId === line.userId)
            .map(({ userId: _userId, ...entry }) => entry),
          unscoredCount: own.filter(isUnscored).length,
          kpiTotal: money(line.kpiTotal),
          taxableAdditions: money(line.taxableAdditions),
          gross: money(line.gross),
          siBase: money(line.siBase),
          employeeSi: money(line.employeeSi),
          pitCredit: money(line.pitCredit),
          pit: money(line.pit),
          advance: money(line.advance),
          otherAdditions: money(line.otherAdditions),
          deductions: money(line.deductions),
          deductionsExpiry: money(line.deductionsExpiry),
          deductionsCount: money(line.deductionsCount),
          deductionsOther: money(line.deductionsOther),
          carried: money(line.carried),
          net: money(line.net),
          employerSi: money(line.employerSi),
          totalCost: money(line.gross.plus(line.otherAdditions).plus(line.employerSi)),
        };
      })
      .sort((a, b) => (byRunOrder.get(a.runId) ?? 0) - (byRunOrder.get(b.runId) ?? 0));
  }

  /** The advances each run deducts: a month's by the month, an approved turn's by its own mark. */
  private async advancesOf(
    executor: Db | Tx,
    runs: readonly RunRow[],
    userIds: readonly number[],
  ): Promise<Map<number, AdvanceRow[]>> {
    const read = (where: ReturnType<typeof and>) =>
      executor
        .select()
        .from(payrollAdvances)
        .where(where)
        .orderBy(asc(payrollAdvances.paidOn), asc(payrollAdvances.id));
    const result = new Map<number, AdvanceRow[]>();
    const monthly = runs.filter((run) => run.kind === 'MONTH');
    const byMonth = monthly.length
      ? await read(
          and(
            inArray(payrollAdvances.month, [...new Set(monthly.map((run) => run.month))]),
            inArray(payrollAdvances.userId, [...userIds]),
            isNull(payrollAdvances.voidedAt),
            isNull(payrollAdvances.settledRunId),
          ),
        )
      : [];
    for (const run of monthly) {
      result.set(
        run.id,
        byMonth.filter((row) => row.month === run.month),
      );
    }
    for (const run of runs) {
      if (run.kind !== 'TURN') continue;
      result.set(
        run.id,
        await read(
          run.status === 'APPROVED'
            ? eq(payrollAdvances.settledRunId, run.id)
            : this.openAdvances(run, [run.turnUserId!]),
        ),
      );
    }
    return result;
  }
}

function turnView(run: RunRow, names: ReadonlyMap<number, string>): PayrollTurnView | null {
  const turn = turnOf(run);
  return (
    turn && {
      ...turn,
      fullName: names.get(turn.userId) ?? '',
      days: turnDays(turn.from, turn.to),
    }
  );
}

/** Each person's attendance over the days of a time report. */
function attendanceOfRows(rows: readonly ReportRow[]): Map<number, PayrollAttendanceCounts> {
  const days = new Map<number, PayrollAttendanceDay[]>();
  for (const row of rows) {
    const list = days.get(row.userId) ?? [];
    list.push({
      status: row.status,
      // A day the schedule plans: it asks for minutes, or the report already calls it missed.
      planned: row.scheduledMinutes > 0 || row.status === 'ABSENT',
      lateMinutes: row.lateMinutes,
    });
    days.set(row.userId, list);
  }
  return new Map([...days].map(([userId, list]) => [userId, attendanceCounts(list)]));
}

/** One person's insurance and tax of the month over two payslips. */
function withTaxesOf(line: PayrollLineView, other: PayrollLineView): PayrollLineView {
  const both = (key: 'gross' | 'siBase' | 'employeeSi' | 'employerSi' | 'pitCredit' | 'pit') =>
    money(new Decimal(line[key]).plus(other[key]));
  return {
    ...line,
    gross: both('gross'),
    siBase: both('siBase'),
    employeeSi: both('employeeSi'),
    employerSi: both('employerSi'),
    pitCredit: both('pitCredit'),
    pit: both('pit'),
  };
}

/** In a position the month's run pays: every one but those taken off it (ADR-0400). */
const onMonth = (person: PayrollPerson, offRun: ReadonlySet<number>): boolean =>
  person.positionId === null || !offRun.has(person.positionId);

/** On a month's run: employed at some point of it, in a position the run pays (ADR-0400). */
const onMonthlyRun = (
  person: PayrollPerson,
  range: { from: string; to: string },
  offRun: ReadonlySet<number>,
): boolean => employedIn(person, range.from, range.to) && onMonth(person, offRun);

/** A trimmed note, null when empty; refused above the limit. */
export function cleanNote(path: string, value: string | null): string | null {
  const text = value?.trim() ?? '';
  if (text.length === 0) return null;
  if ([...text].length > PAYROLL_LIMITS.maxNote) {
    throw invalid(path, 'maxLength', `at most ${PAYROLL_LIMITS.maxNote} characters`);
  }
  return text;
}

function totalsOf(lines: readonly PayrollLineView[]): PayrollRunTotals {
  const of = (pick: (line: PayrollLineView) => string) =>
    money(sum(lines.map((line) => new Decimal(pick(line)))));
  return {
    baseSalary: of((line) => line.baseSalary),
    kpiTotal: of((line) => line.kpiTotal),
    gross: of((line) => line.gross),
    employeeSi: of((line) => line.employeeSi),
    employerSi: of((line) => line.employerSi),
    pit: of((line) => line.pit),
    advance: of((line) => line.advance),
    otherAdditions: of((line) => line.otherAdditions),
    deductions: of((line) => line.deductions),
    carried: of((line) => line.carried),
    net: of((line) => line.net),
    totalCost: of((line) => line.totalCost),
  };
}

/**
 * What approval and sending for review both ask (ADR-0235 #8): lines, every MANUAL item scored, and
 * for a turn the handover stocktake approved, because its shortage is part of the pay (ADR-0402).
 */
function assertApprovable(
  run: RunRow,
  lines: readonly PayrollLineView[],
  counts: readonly TurnHandoverCount[],
): void {
  const openCounts = counts.filter((count) => !count.finished).length;
  if (openCounts > 0) {
    throw new AppError('DOC_STATE_INVALID', 'the handover stocktake is not approved', {
      status: run.status,
      openCounts,
    });
  }
  if (lines.length === 0) {
    throw new AppError('DOC_STATE_INVALID', 'a run without lines is not approved', {
      status: run.status,
      lines: 0,
    });
  }
  const unscored = lines.reduce((count, line) => count + line.unscoredCount, 0);
  if (unscored > 0) {
    throw new AppError('DOC_STATE_INVALID', `${unscored} KPI items are not scored`, {
      status: run.status,
      unscored,
    });
  }
}

/**
 * The planned hours each person missed (ADR-0391), for the positions that take them off: the days
 * from the one KPIs count from up to yesterday (today is still running). A day that follows only the
 * company's general hours was promised by nobody: it is counted as «without a shift» and takes
 * nothing off.
 */
function missedHours(input: {
  month: string;
  today: string;
  kpiFrom: string | null;
  cutting: ReadonlySet<number>;
  people: ReadonlyMap<number, PayrollPerson>;
  plans: ReadonlyMap<number, PersonPlan>;
  rows: readonly ReportRow[];
}): Map<number, AttendanceCutBasis> {
  const range = payrollMonthRange(input.month);
  const result = new Map<number, AttendanceCutBasis>();
  if (input.kpiFrom === null || input.kpiFrom > range.to) return result;
  const from = input.kpiFrom > range.from ? input.kpiFrom : range.from;
  const yesterday = addDays(input.today, -1);
  const to = yesterday < range.to ? yesterday : range.to;
  const rowsOf = new Map<number, ReportRow[]>();
  for (const row of input.rows) {
    if (row.date < from || row.date > to) continue;
    rowsOf.set(row.userId, [...(rowsOf.get(row.userId) ?? []), row]);
  }
  for (const person of input.people.values()) {
    if (person.positionId === null || !input.cutting.has(person.positionId)) continue;
    const plan = input.plans.get(person.userId);
    if (!plan || !person.tracked) continue;
    const month: { source: PlanSource; minutes: number }[] = [];
    for (let date = range.from; date <= range.to; date = addDays(date, 1)) {
      month.push({ source: plan.sourceOn(date), minutes: plan.onDate(date)?.minutes ?? 0 });
    }
    const basis: AttendanceCutBasis = {
      from: from <= to ? from : null,
      to: from <= to ? to : null,
      monthMinutes: monthPlanMinutes(month),
      missedMinutes: 0,
      days: [],
      unplannedDays: 0,
    };
    const rows = [...(rowsOf.get(person.userId) ?? [])].sort((a, b) =>
      a.date.localeCompare(b.date),
    );
    for (const row of rows) {
      if (row.planSource === 'COMPANY') {
        if (row.scheduledMinutes > 0) basis.unplannedDays += 1;
        continue;
      }
      if (row.missedMinutes === 0) continue;
      basis.missedMinutes += row.missedMinutes;
      basis.days.push({
        date: row.date,
        minutes: row.missedMinutes,
        kind:
          row.firstIn === null
            ? row.status === 'LEAVE'
              ? 'UNPAID'
              : 'ABSENT'
            : row.lateMinutes > 0
              ? 'LATE'
              : 'UNPAID',
      });
    }
    result.set(person.userId, basis);
  }
  return result;
}
