import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import mn from '@tugeel/shared/i18n/mn.json';
import {
  type CappedDeductions,
  PAYROLL_DEDUCTION_GROUPS,
  type PayrollDeductionGroup,
} from '@tugeel/shared/payroll';
import { addMonths } from '@tugeel/shared/time';
import { and, asc, desc, eq, inArray, isNull, lte, notInArray, or, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { type Actor, actorUserId, type AuthContext, AuditService } from '../../identity';
import { assertMonth, lastMonthTaken, lockMonth } from '../payroll-month';
import { assertPayroll, PAYROLL_MANAGE, PAYROLL_VIEW } from '../payroll.rights';
import {
  payrollLines,
  payrollRuns,
  payrollSourceDeductions,
  payrollSourceSettlements,
} from '../schema';

type SourceRow = typeof payrollSourceDeductions.$inferSelect;
type RunRow = typeof payrollRuns.$inferSelect;
export type PayrollSourceKind = SourceRow['sourceKind'];
/** WAITING_TURN: the person is paid by the turn, their next one takes it (ADR-0402). */
export const PAYROLL_SOURCE_STATES = [
  'NEEDS_MONTH',
  'WAITING_RUN',
  'WAITING_TURN',
  'MONTH_CLOSED',
  'MISSING_LINE',
  'READY',
  'SETTLED',
] as const;
export type PayrollSourceState = (typeof PAYROLL_SOURCE_STATES)[number];
export const EXPIRY_DEDUCTION_LABEL = mn.payroll.web.sourceDeductions.title;
const SOURCE_LABELS: Record<PayrollSourceKind, string> = {
  EXPIRY_SALE: EXPIRY_DEDUCTION_LABEL,
  EXPIRY_RETURN: EXPIRY_DEDUCTION_LABEL,
  STOCK_COUNT: mn.payroll.web.sourceDeductions.kinds.STOCK_COUNT,
  CARRY_OVER: mn.payroll.web.sourceDeductions.kinds.CARRY_OVER,
};

/** A recompute of one person's DRAFT line of a month (registered by the payroll runs). */
export type LineRecompute = (tx: Tx, month: string, userId: number) => Promise<void>;

/** The people paid by the turn, not the month (ADR-0400; registered by the payroll runs). */
export type TurnPeople = () => Promise<ReadonlySet<number>>;

/** The run a source is taken by: its month's, or a turn, which takes everything due already. */
type SourceRun = Pick<RunRow, 'kind' | 'month'>;
const takenBy = (run: SourceRun) =>
  run.kind === 'TURN'
    ? lte(payrollSourceDeductions.assignedMonth, lastMonthTaken(run))
    : eq(payrollSourceDeductions.assignedMonth, run.month);

/** One person's open sources of a month, by the payslip's deduction group (ADR-0359 #6). */
export interface PayrollSourceTotals {
  groups: Record<PayrollDeductionGroup, Decimal>;
  /** Untaxed refunds of returned goods (EXPIRY_RETURN), a positive amount. */
  refunds: Decimal;
}

/** What approval carries on for one person (ADR-0359 #8): the capped result and the free
 * deductions «Бусад» held on the line itself. */
export interface PayrollCarryInput {
  userId: number;
  capped: CappedDeductions;
  otherAdjustments: Decimal;
}

/** Trusted module port only. The caller owns pricing, VAT and the frozen liable employee list. */
export interface PayrollSourceDeductionInput {
  sourceKind: PayrollSourceKind;
  sourceKey: string;
  sourceReference: string;
  requestedMonth: string | null;
  reversesSourceKey?: string;
  allocations: readonly { userId: number; amount: string }[];
}

/** Safe on an employee's own payslip: no purchase price, receipt cost or other employee. */
export interface PayrollSourcePayslipEntry {
  id: number;
  name: string;
  sourceKind: PayrollSourceKind;
  /** The payslip group a CARRY_OVER belongs to; null for the other kinds. */
  carriedGroup: PayrollDeductionGroup | null;
  sourceReference: string;
  amount: string;
}

export interface PayrollSourceDeductionView extends PayrollSourcePayslipEntry {
  sourceKey: string;
  userId: number;
  requestedMonth: string | null;
  assignedMonth: string | null;
  reversesId: number | null;
  state: PayrollSourceState;
  createdAt: Date;
  settlements: {
    id: number;
    runId: number;
    amount: string;
    createdAt: Date;
    releasedAt: Date | null;
  }[];
}

/** A deduction of the caller's still to come: the month it is set for, or null while unset. */
export interface PayrollMyPendingDeduction extends PayrollSourcePayslipEntry {
  month: string | null;
}

export interface PayrollSourceFilter {
  sourceReference?: string;
  sourceKey?: string;
  userId?: number;
  month?: string;
  pendingOnly?: boolean;
}

const ZERO = new Decimal(0);
const NOBODY: ReadonlySet<number> = new Set();
const sum = (values: readonly Decimal[]) =>
  values.reduce((total, value) => total.plus(value), ZERO);
const nextMonthOf = (month: string): string => addMonths(`${month}-01`, 1).slice(0, 7);

/** The payslip group of a source row; null for a refund. */
export function groupOf(
  row: Pick<SourceRow, 'sourceKind' | 'carriedGroup'>,
): PayrollDeductionGroup | null {
  switch (row.sourceKind) {
    case 'EXPIRY_SALE':
      return 'EXPIRY';
    case 'STOCK_COUNT':
      return 'STOCK_COUNT';
    case 'CARRY_OVER':
      return row.carriedGroup;
    default:
      return null;
  }
}
const unsettledSource = sql`NOT EXISTS (SELECT 1 FROM ${payrollSourceSettlements} WHERE ${payrollSourceSettlements.deductionId} = ${payrollSourceDeductions.id} AND ${payrollSourceSettlements.releasedAt} IS NULL)`;

/**
 * Durable source obligations. Month locks serialize every projection/settlement with payroll.
 * A source gate precedes source/month locks, including repeated calls in a multi-line sale.
 * Run writers acquire only their month lock, so approval never waits for a source gate.
 * Sources and approval history outlive disposable draft lines and never become manual adjustments.
 */
@Injectable()
export class PayrollSourceDeductionsService {
  private recompute: LineRecompute | null = null;
  private turnPeople: TurnPeople | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  /** The payroll runs recompute a DRAFT line whenever its sources change (ADR-0359 #8). */
  useLineRecompute(fn: LineRecompute): void {
    this.recompute = fn;
  }

  useTurnPeople(fn: TurnPeople): void {
    this.turnPeople = fn;
  }

  /** Commerce prelocks the whole batch before expiry financial row locks (and follows its
   * existing stock lock order). Repeated calls in the same transaction are reentrant. */
  async lockInTx(tx: Tx): Promise<void> {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${72_026_239}, ${1})`);
  }

  async recordInTx(
    tx: Tx,
    actor: Actor,
    input: PayrollSourceDeductionInput,
  ): Promise<PayrollSourceDeductionView[]> {
    const wanted = normalizeSource(input);
    const keys = [
      ...new Set([wanted.sourceKey, wanted.reversesSourceKey ?? wanted.sourceKey]),
    ].sort();
    for (const key of keys) await this.lockSource(tx, key);
    const existing = await tx
      .select()
      .from(payrollSourceDeductions)
      .where(
        and(
          eq(payrollSourceDeductions.sourceKind, wanted.sourceKind),
          eq(payrollSourceDeductions.sourceKey, wanted.sourceKey),
        ),
      )
      .orderBy(asc(payrollSourceDeductions.userId));
    const originals =
      wanted.sourceKind === 'EXPIRY_RETURN'
        ? await tx
            .select()
            .from(payrollSourceDeductions)
            .where(
              and(
                eq(payrollSourceDeductions.sourceKind, 'EXPIRY_SALE'),
                eq(payrollSourceDeductions.sourceKey, wanted.reversesSourceKey!),
              ),
            )
        : [];
    const originalByUser = new Map(originals.map((row) => [row.userId, row]));
    if (existing.length) {
      const matches =
        existing.length === wanted.allocations.length &&
        existing.every((row, index) => {
          const allocation = wanted.allocations[index];
          return (
            allocation &&
            allocation.userId === row.userId &&
            row.amount.eq(allocation.amount) &&
            row.sourceReference === wanted.sourceReference &&
            row.requestedMonth === wanted.requestedMonth &&
            row.reversesId === (originalByUser.get(row.userId)?.id ?? null)
          );
        });
      if (!matches)
        throw new AppError('DOC_STATE_INVALID', 'source replay payload differs', {
          sourceKind: wanted.sourceKind,
          sourceKey: wanted.sourceKey,
        });
      return this.views(tx, existing);
    }
    if (wanted.sourceKind === 'EXPIRY_RETURN') {
      for (const allocation of wanted.allocations) {
        const original = originalByUser.get(allocation.userId);
        if (!original)
          throw invalid(
            'allocations',
            'sourceExists',
            'a return must reverse its original employee allocation',
          );
        const previous = await tx
          .select({ amount: payrollSourceDeductions.amount })
          .from(payrollSourceDeductions)
          .where(eq(payrollSourceDeductions.reversesId, original.id));
        if (
          original.amount
            .plus(sum(previous.map((row) => row.amount)))
            .plus(allocation.amount)
            .lt(0)
        )
          throw invalid(
            'allocations',
            'notOverReversed',
            'a return cannot exceed its original allocation',
          );
      }
    }
    // Read settlement state only after the original month is locked: approval can race a return.
    await this.lockMonths(tx, [
      wanted.requestedMonth,
      ...originals.map((row) => row.assignedMonth),
    ]);
    const active = originals.length
      ? await tx
          .select({ deductionId: payrollSourceSettlements.deductionId })
          .from(payrollSourceSettlements)
          .where(
            and(
              inArray(
                payrollSourceSettlements.deductionId,
                originals.map((row) => row.id),
              ),
              isNull(payrollSourceSettlements.releasedAt),
            ),
          )
      : [];
    const settledIds = new Set(active.map((row) => row.deductionId));
    const rows = await tx
      .insert(payrollSourceDeductions)
      .values(
        wanted.allocations.map((allocation) => {
          const original = originalByUser.get(allocation.userId);
          return {
            sourceKind: wanted.sourceKind,
            sourceKey: wanted.sourceKey,
            sourceReference: wanted.sourceReference,
            userId: allocation.userId,
            amount: new Decimal(allocation.amount),
            requestedMonth: wanted.requestedMonth,
            assignedMonth: original
              ? settledIds.has(original.id)
                ? null
                : original.assignedMonth
              : wanted.requestedMonth,
            reversesId: original?.id ?? null,
            createdBy: actorUserId(actor),
            assignedBy: actorUserId(actor),
          };
        }),
      )
      .returning();
    await this.touch(tx, rows);
    await this.audit.record(tx, actor, {
      action: 'CREATE',
      entity: 'payroll_source_deduction',
      entityId: rows[0]!.id,
      after: {
        sourceKind: wanted.sourceKind,
        sourceKey: wanted.sourceKey,
        sourceIds: rows.map((row) => row.id),
        requestedMonth: wanted.requestedMonth,
      },
    });
    return this.views(tx, rows);
  }

  async list(
    ctx: AuthContext,
    filter: PayrollSourceFilter = {},
  ): Promise<PayrollSourceDeductionView[]> {
    assertPayroll(ctx, PAYROLL_VIEW);
    if (filter.month !== undefined) assertMonth(filter.month);
    const rows = await this.db
      .select()
      .from(payrollSourceDeductions)
      .where(
        and(
          filter.sourceReference === undefined
            ? undefined
            : eq(payrollSourceDeductions.sourceReference, filter.sourceReference),
          filter.sourceKey === undefined
            ? undefined
            : eq(payrollSourceDeductions.sourceKey, filter.sourceKey),
          filter.userId === undefined
            ? undefined
            : eq(payrollSourceDeductions.userId, filter.userId),
          filter.month === undefined
            ? undefined
            : eq(payrollSourceDeductions.assignedMonth, filter.month),
          filter.pendingOnly ? unsettledSource : undefined,
        ),
      )
      .orderBy(desc(payrollSourceDeductions.id))
      .limit(2000);
    return this.views(this.db, rows, (await this.turnPeople?.()) ?? NOBODY);
  }

  /**
   * The caller's own deductions that no approved payslip holds yet (ADR-0359 #12): what is coming,
   * with the month it is set for; nothing of anyone else.
   */
  async mine(userId: number): Promise<PayrollMyPendingDeduction[]> {
    const onApproved = sql`EXISTS (SELECT 1 FROM ${payrollSourceSettlements} JOIN ${payrollRuns} ON ${payrollRuns.id} = ${payrollSourceSettlements.runId} WHERE ${payrollSourceSettlements.deductionId} = ${payrollSourceDeductions.id} AND ${payrollSourceSettlements.releasedAt} IS NULL AND ${payrollRuns.status} = 'APPROVED')`;
    const rows = await this.db
      .select()
      .from(payrollSourceDeductions)
      .where(and(eq(payrollSourceDeductions.userId, userId), sql`NOT ${onApproved}`))
      .orderBy(desc(payrollSourceDeductions.id))
      .limit(500);
    return (await this.views(this.db, rows)).map((row) => ({
      id: row.id,
      name: row.name,
      sourceKind: row.sourceKind,
      carriedGroup: row.carriedGroup,
      sourceReference: row.sourceReference,
      amount: row.amount,
      month: row.assignedMonth ?? row.requestedMonth,
    }));
  }

  /** Move the employee's pending sale and its pending reversals together. Settled rows never move. */
  async assignMonth(
    ctx: AuthContext,
    id: number,
    month: string,
  ): Promise<PayrollSourceDeductionView[]> {
    assertPayroll(ctx, PAYROLL_MANAGE);
    assertMonth(month);
    return inTransaction(this.db, async (tx) => {
      const [found] = await tx
        .select()
        .from(payrollSourceDeductions)
        .where(eq(payrollSourceDeductions.id, id));
      if (!found) throw notFound('payroll source deduction', id);
      const [root] =
        found.reversesId === null
          ? [found]
          : await tx
              .select()
              .from(payrollSourceDeductions)
              .where(eq(payrollSourceDeductions.id, found.reversesId));
      if (!root) throw notFound('payroll source deduction', found.reversesId!);
      await this.lockSource(tx, root.sourceKey);
      const groupWhere = and(
        eq(payrollSourceDeductions.userId, found.userId),
        or(
          eq(payrollSourceDeductions.id, root.id),
          eq(payrollSourceDeductions.reversesId, root.id),
        ),
      );
      const before = await tx
        .select()
        .from(payrollSourceDeductions)
        .where(and(groupWhere, unsettledSource));
      await this.lockMonths(tx, [month, ...before.map((row) => row.assignedMonth)]);
      const [closed] = await tx
        .select()
        .from(payrollRuns)
        .where(
          and(
            eq(payrollRuns.kind, 'MONTH'),
            eq(payrollRuns.month, month),
            eq(payrollRuns.status, 'APPROVED'),
          ),
        );
      if (closed)
        throw new AppError('DOC_STATE_INVALID', 'chosen payroll month is approved', {
          month,
          status: closed.status,
        });
      // Approval may have settled the requested row while this transaction waited for its month.
      const rows = await tx
        .select()
        .from(payrollSourceDeductions)
        .where(and(groupWhere, unsettledSource));
      if (!rows.some((row) => row.id === id))
        throw new AppError('DOC_STATE_INVALID', 'a settled source cannot be reassigned', {
          id,
          status: 'SETTLED',
        });
      const moved = rows.filter((row) => row.assignedMonth !== month);
      for (const row of moved)
        await tx
          .update(payrollSourceDeductions)
          .set({ assignedMonth: month, assignedBy: ctx.userId, assignedAt: sql`now()` })
          .where(eq(payrollSourceDeductions.id, row.id));
      await this.touch(tx, [...moved, ...moved.map((row) => ({ ...row, assignedMonth: month }))]);
      await this.audit.record(tx, ctx, {
        action: 'ASSIGN_MONTH',
        entity: 'payroll_source_deduction',
        entityId: id,
        after: { month, sourceIds: rows.map((row) => row.id) },
      });
      return this.views(
        tx,
        rows.map((row) => ({ ...row, assignedMonth: month })),
      );
    });
  }

  /** Called under the run's month lock. Deductions by group; returns stay untaxed refunds. */
  async totalsInTx(tx: Tx, run: SourceRun, userId: number): Promise<PayrollSourceTotals> {
    const rows = await this.openRows(tx, run, userId);
    const groups = Object.fromEntries(
      PAYROLL_DEDUCTION_GROUPS.map((group) => [group, ZERO]),
    ) as Record<PayrollDeductionGroup, Decimal>;
    let refunds = ZERO;
    for (const row of rows) {
      const group = groupOf(row);
      if (group) groups[group] = groups[group].plus(row.amount);
      else refunds = refunds.plus(row.amount.negated());
    }
    return { groups, refunds };
  }

  /** New open sources assigned since a run was computed: its «new deductions» banner. */
  async newSinceCount(
    executor: Db | Tx,
    run: Pick<RunRow, 'kind' | 'month' | 'turnUserId' | 'computedAt'>,
  ): Promise<number> {
    const [row] = await executor
      .select({ count: sql<number>`count(*)::int` })
      .from(payrollSourceDeductions)
      .where(
        and(
          takenBy(run),
          run.turnUserId === null ? undefined : eq(payrollSourceDeductions.userId, run.turnUserId),
          sql`${payrollSourceDeductions.assignedAt} > ${run.computedAt}`,
          unsettledSource,
        ),
      );
    return row?.count ?? 0;
  }

  /**
   * Approval (the run still DRAFT, its month locked): every open source of a line is settled in
   * full, and what the pay did not cover becomes a CARRY_OVER of the next month, linked to its
   * source (ADR-0359 #8). Within a group the oldest is paid first, so the newest is carried. A turn
   * carries on inside its own month, where the person's next turn finds it (ADR-0402).
   */
  async settleInTx(
    tx: Tx,
    actor: Actor,
    run: RunRow,
    carries: readonly PayrollCarryInput[] = [],
  ): Promise<void> {
    const carried = await this.carryInTx(tx, actor, run, carries);
    const rows = await tx
      .select({ source: payrollSourceDeductions })
      .from(payrollSourceDeductions)
      .innerJoin(
        payrollLines,
        and(
          eq(payrollLines.runId, run.id),
          eq(payrollLines.userId, payrollSourceDeductions.userId),
        ),
      )
      .where(
        and(
          takenBy(run),
          unsettledSource,
          carried.length ? notInArray(payrollSourceDeductions.id, carried) : undefined,
        ),
      );
    if (!rows.length) return;
    await tx.insert(payrollSourceSettlements).values(
      rows.map(({ source }) => ({
        deductionId: source.id,
        runId: run.id,
        amount: source.amount,
        createdBy: actorUserId(actor),
      })),
    );
    await this.audit.record(tx, actor, {
      action: 'SETTLE',
      entity: 'payroll_source_deduction',
      entityId: rows[0]!.source.id,
      after: { runId: run.id, month: run.month, sourceIds: rows.map(({ source }) => source.id) },
    });
  }

  /** The run must already be DRAFT. History remains, and a later approval creates new rows.
   * What its approval carried on is reversed, unless a later approved month already took it. */
  async releaseInTx(tx: Tx, actor: Actor, run: RunRow): Promise<void> {
    await this.reverseCarriesInTx(tx, actor, run);
    const released = await tx
      .update(payrollSourceSettlements)
      .set({ releasedAt: sql`now()`, releasedBy: actorUserId(actor) })
      .where(
        and(
          eq(payrollSourceSettlements.runId, run.id),
          isNull(payrollSourceSettlements.releasedAt),
        ),
      )
      .returning({ id: payrollSourceSettlements.id });
    if (released.length)
      await this.audit.record(tx, actor, {
        action: 'RELEASE',
        entity: 'payroll_source_settlement',
        entityId: released[0]!.id,
        after: { runId: run.id, month: run.month, settlementIds: released.map((row) => row.id) },
      });
  }

  async payslipEntries(
    executor: Db | Tx,
    run: RunRow,
    userIds: readonly number[],
  ): Promise<(PayrollSourcePayslipEntry & { userId: number })[]> {
    if (!userIds.length) return [];
    const rows =
      run.status === 'APPROVED'
        ? await executor
            .select({ source: payrollSourceDeductions })
            .from(payrollSourceDeductions)
            .innerJoin(
              payrollSourceSettlements,
              and(
                eq(payrollSourceSettlements.deductionId, payrollSourceDeductions.id),
                eq(payrollSourceSettlements.runId, run.id),
                isNull(payrollSourceSettlements.releasedAt),
              ),
            )
            .where(inArray(payrollSourceDeductions.userId, [...userIds]))
            .orderBy(asc(payrollSourceDeductions.id))
        : await executor
            .select({ source: payrollSourceDeductions })
            .from(payrollSourceDeductions)
            .where(
              and(
                takenBy(run),
                inArray(payrollSourceDeductions.userId, [...userIds]),
                unsettledSource,
              ),
            )
            .orderBy(asc(payrollSourceDeductions.id));
    return rows.map(({ source }) => ({ ...brief(source), userId: source.userId }));
  }

  private async lockSource(tx: Tx, key: string): Promise<void> {
    // A commerce transaction can call this port for several sale lines after its first month
    // lock. Serialize source batches before their first lock to avoid a month/source inversion
    // against another multi-line sale or a month reassignment. Ordinary payroll stays independent.
    await this.lockInTx(tx);
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${'payroll-source:' + key}, 0))`,
    );
  }

  private async lockMonths(tx: Tx, months: readonly (string | null)[]): Promise<void> {
    for (const month of [
      ...new Set(months.filter((value): value is string => value !== null)),
    ].sort())
      await lockMonth(tx, month);
  }

  /** Brings the DRAFT lines the rows land on up to date (the months are locked by the caller). */
  private async touch(
    tx: Tx,
    rows: readonly Pick<SourceRow, 'assignedMonth' | 'userId'>[],
  ): Promise<void> {
    const seen = new Set<string>();
    for (const row of rows) {
      if (!row.assignedMonth) continue;
      const key = `${row.assignedMonth}:${row.userId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (this.recompute) await this.recompute(tx, row.assignedMonth, row.userId);
    }
  }

  private async openRows(tx: Tx, run: SourceRun, userId: number): Promise<SourceRow[]> {
    return tx
      .select()
      .from(payrollSourceDeductions)
      .where(and(takenBy(run), eq(payrollSourceDeductions.userId, userId), unsettledSource))
      .orderBy(asc(payrollSourceDeductions.id));
  }

  private async carryInTx(
    tx: Tx,
    actor: Actor,
    run: RunRow,
    carries: readonly PayrollCarryInput[],
  ): Promise<number[]> {
    const due = carries.filter((entry) => entry.capped.carriedTotal.gt(0));
    if (!due.length) return [];
    const next = run.kind === 'TURN' ? run.month : nextMonthOf(run.month);
    await lockMonth(tx, next);
    const [nextRun] = await tx
      .select()
      .from(payrollRuns)
      .where(and(eq(payrollRuns.kind, 'MONTH'), eq(payrollRuns.month, next)));
    const closed = run.kind === 'MONTH' && nextRun?.status === 'APPROVED';
    const assigned = closed ? null : next;
    const values: (typeof payrollSourceDeductions.$inferInsert)[] = [];
    for (const entry of due) {
      const rows = await this.openRows(tx, run, entry.userId);
      // A reversal nets against its original: only what is still owed can be carried.
      const reversed = new Map<number, Decimal>();
      for (const row of rows)
        if (row.reversesId !== null && row.sourceKind === 'CARRY_OVER')
          reversed.set(row.reversesId, (reversed.get(row.reversesId) ?? ZERO).plus(row.amount));
      for (const group of PAYROLL_DEDUCTION_GROUPS) {
        let left = entry.capped.carried[group];
        if (left.lte(0)) continue;
        const pieces: { from: SourceRow | null; amount: Decimal }[] = rows
          .filter((row) => row.reversesId === null && groupOf(row) === group)
          .map((row) => ({ from: row, amount: row.amount.plus(reversed.get(row.id) ?? ZERO) }));
        // The month's own free deductions are the newest of «Бусад».
        if (group === 'OTHER') pieces.push({ from: null, amount: entry.otherAdjustments });
        for (const piece of [...pieces].reverse()) {
          if (left.lte(0)) break;
          const take = Decimal.min(left, piece.amount);
          if (take.lte(0)) continue;
          left = left.minus(take);
          values.push({
            sourceKind: 'CARRY_OVER',
            sourceKey: `carry:${run.id}:${randomUUID()}`,
            sourceReference: piece.from?.sourceReference ?? run.month,
            userId: entry.userId,
            amount: take,
            requestedMonth: next,
            assignedMonth: assigned,
            carriedGroup: group,
            carriedFromId: piece.from?.id ?? null,
            carriedByRunId: run.id,
            createdBy: actorUserId(actor),
            assignedBy: actorUserId(actor),
          });
        }
        if (left.gt(0)) throw new Error(`payroll carry of ${group} exceeds its sources`);
      }
    }
    if (!values.length) return [];
    const created = await tx.insert(payrollSourceDeductions).values(values).returning();
    await this.touch(tx, created);
    await this.audit.record(tx, actor, {
      action: 'CARRY',
      entity: 'payroll_source_deduction',
      entityId: created[0]!.id,
      after: { runId: run.id, month: next, sourceIds: created.map((row) => row.id) },
    });
    return created.map((row) => row.id);
  }

  private async reverseCarriesInTx(tx: Tx, actor: Actor, run: RunRow): Promise<void> {
    const carried = await tx
      .select()
      .from(payrollSourceDeductions)
      .where(
        and(
          eq(payrollSourceDeductions.carriedByRunId, run.id),
          isNull(payrollSourceDeductions.reversesId),
          sql`NOT EXISTS (SELECT 1 FROM ${payrollSourceDeductions} r WHERE r.reverses_id = ${payrollSourceDeductions.id})`,
        ),
      )
      .orderBy(asc(payrollSourceDeductions.id));
    if (!carried.length) return;
    await this.lockMonths(
      tx,
      carried.map((row) => row.assignedMonth),
    );
    const settled = await tx
      .select({ deductionId: payrollSourceSettlements.deductionId })
      .from(payrollSourceSettlements)
      .where(
        and(
          inArray(
            payrollSourceSettlements.deductionId,
            carried.map((row) => row.id),
          ),
          isNull(payrollSourceSettlements.releasedAt),
        ),
      );
    if (settled.length)
      throw new AppError(
        'DOC_STATE_INVALID',
        'the next approved month already took what this run carried',
        { status: 'SETTLED', month: run.month },
      );
    const reversals = await tx
      .insert(payrollSourceDeductions)
      .values(
        carried.map((row) => ({
          sourceKind: 'CARRY_OVER' as const,
          sourceKey: `${row.sourceKey}:reversal`,
          sourceReference: row.sourceReference,
          userId: row.userId,
          amount: row.amount.negated(),
          requestedMonth: row.requestedMonth,
          assignedMonth: row.assignedMonth,
          reversesId: row.id,
          carriedGroup: row.carriedGroup,
          carriedFromId: row.carriedFromId,
          carriedByRunId: run.id,
          createdBy: actorUserId(actor),
          assignedBy: actorUserId(actor),
        })),
      )
      .returning();
    await this.touch(tx, reversals);
    await this.audit.record(tx, actor, {
      action: 'REVERSE_CARRY',
      entity: 'payroll_source_deduction',
      entityId: reversals[0]!.id,
      after: { runId: run.id, sourceIds: reversals.map((row) => row.id) },
    });
  }

  private async views(
    executor: Db | Tx,
    rows: readonly SourceRow[],
    byTurn: ReadonlySet<number> = NOBODY,
  ): Promise<PayrollSourceDeductionView[]> {
    if (!rows.length) return [];
    const settlements = await executor
      .select()
      .from(payrollSourceSettlements)
      .where(
        inArray(
          payrollSourceSettlements.deductionId,
          rows.map((row) => row.id),
        ),
      )
      .orderBy(asc(payrollSourceSettlements.id));
    const months = [
      ...new Set(rows.flatMap((row) => (row.assignedMonth ? [row.assignedMonth] : []))),
    ];
    const runs = months.length
      ? await executor
          .select()
          .from(payrollRuns)
          .where(and(eq(payrollRuns.kind, 'MONTH'), inArray(payrollRuns.month, months)))
      : [];

    const lines = runs.length
      ? await executor
          .select({ runId: payrollLines.runId, userId: payrollLines.userId })
          .from(payrollLines)
          .where(
            and(
              inArray(
                payrollLines.runId,
                runs.map((run) => run.id),
              ),
              inArray(
                payrollLines.userId,
                rows.map((row) => row.userId),
              ),
            ),
          )
      : [];
    return rows.map((row) => {
      const history = settlements.filter((settlement) => settlement.deductionId === row.id);
      const run = runs.find((entry) => entry.month === row.assignedMonth);
      const state: PayrollSourceState = history.some((entry) => entry.releasedAt === null)
        ? 'SETTLED'
        : row.assignedMonth === null
          ? 'NEEDS_MONTH'
          : byTurn.has(row.userId)
            ? 'WAITING_TURN'
            : !run
              ? 'WAITING_RUN'
              : run.status === 'APPROVED'
                ? 'MONTH_CLOSED'
                : !lines.some((line) => line.runId === run.id && line.userId === row.userId)
                  ? 'MISSING_LINE'
                  : 'READY';
      return {
        ...brief(row),
        sourceKey: row.sourceKey,
        userId: row.userId,
        requestedMonth: row.requestedMonth,
        assignedMonth: row.assignedMonth,
        reversesId: row.reversesId,
        state,
        createdAt: row.createdAt,
        settlements: history.map((entry) => ({
          id: entry.id,
          runId: entry.runId,
          amount: entry.amount.toFixed(2),
          createdAt: entry.createdAt,
          releasedAt: entry.releasedAt,
        })),
      };
    });
  }
}

function brief(row: SourceRow): PayrollSourcePayslipEntry {
  return {
    id: row.id,
    name: SOURCE_LABELS[row.sourceKind],
    sourceKind: row.sourceKind,
    carriedGroup: row.carriedGroup,
    sourceReference: row.sourceReference,
    amount: row.amount.toFixed(2),
  };
}

function normalizeSource(input: PayrollSourceDeductionInput): PayrollSourceDeductionInput {
  // CARRY_OVER rows are made by approval alone, never recorded by a source (ADR-0359 #8).
  if (
    input.sourceKind !== 'EXPIRY_SALE' &&
    input.sourceKind !== 'EXPIRY_RETURN' &&
    input.sourceKind !== 'STOCK_COUNT'
  )
    throw invalid('sourceKind', 'isIn', 'EXPIRY_SALE, EXPIRY_RETURN or STOCK_COUNT');
  for (const [path, value] of [
    ['sourceKey', input.sourceKey],
    ['sourceReference', input.sourceReference],
  ] as const) {
    if (
      typeof value !== 'string' ||
      value.trim() !== value ||
      !value.length ||
      [...value].length > 160
    )
      throw invalid(path, 'length', '1 to 160 trimmed characters');
  }
  if (input.requestedMonth !== null) assertMonth(input.requestedMonth, 'requestedMonth');
  if (input.sourceKind === 'EXPIRY_RETURN') {
    if (
      !input.reversesSourceKey ||
      input.reversesSourceKey.trim() !== input.reversesSourceKey ||
      [...input.reversesSourceKey].length > 160
    )
      throw invalid('reversesSourceKey', 'isNotEmpty', 'an original sale source key is required');
  } else if (input.reversesSourceKey !== undefined)
    throw invalid('reversesSourceKey', 'isEmpty', 'only a return reverses a source');
  if (!input.allocations.length || input.allocations.length > 500)
    throw invalid('allocations', 'arraySize', '1 to 500 employee allocations');
  const seen = new Set<number>();
  const allocations = input.allocations
    .map((entry) => {
      if (!Number.isSafeInteger(entry.userId) || entry.userId <= 0 || seen.has(entry.userId))
        throw invalid('allocations.userId', 'unique', 'unique positive employee IDs');
      seen.add(entry.userId);
      if (typeof entry.amount !== 'string' || !/^-?\d{1,12}(?:\.\d{1,2})?$/.test(entry.amount))
        throw invalid('allocations.amount', 'isMoney', 'finite money with at most two decimals');
      const amount = new Decimal(entry.amount);
      if (
        !amount.isFinite() ||
        (input.sourceKind === 'EXPIRY_RETURN' ? amount.gt(0) : amount.lt(0))
      )
        throw invalid(
          'allocations.amount',
          'sign',
          'sale debt is positive and return credit is negative',
        );
      return { userId: entry.userId, amount: amount.toFixed(2) };
    })
    .sort((a, b) => a.userId - b.userId);
  return { ...input, allocations };
}
