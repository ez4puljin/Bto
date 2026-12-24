import { Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { notFound } from '../../../common/errors/app-error';
import { PositionsService } from '../../hr';
import { type AuthContext, AuditService, UserNamesService } from '../../identity';
import { amountOf } from '../kpi-sheet';
import { assertPayroll, PAYROLL_MANAGE } from '../payroll.rights';
import {
  checkedPositionItems,
  monthlyKpiTotal,
  type PositionKpiItem,
  type PositionKpiItemInput,
  storedPositionItems,
} from '../position-kpis';
import { payrollPositionKpis } from '../schema';
import { PayrollPeopleService } from './payroll-people.service';

export interface PositionKpiItemView extends PositionKpiItem {
  evaluatorName: string | null;
}

/** A position's pay definition as «Албан тушаалын KPI» shows it (ADR-0378). */
export interface PositionPay {
  positionId: number;
  name: string;
  archivedAt: Date | null;
  /** People holding the position now (not left). */
  employeeCount: number;
  baseSalary: string;
  /** ADR-0391: the planned hours a holder misses are taken off their base salary. */
  deductAttendance: boolean;
  /** ADR-0400: the holders are on the month's run. */
  monthlyRun: boolean;
  items: PositionKpiItemView[];
  /** The monthly items' sum: the KPI amount a holder's salary takes from the position. */
  kpiMonthlyTotal: string;
  /** Base salary + the monthly KPI amount. */
  monthlyTotal: string;
  updatedAt: Date | null;
  updatedByName: string | null;
}

export interface PositionPayInput {
  baseSalary: string;
  /** Left out by a page of before ADR-0391: stays as it is. */
  deductAttendance?: boolean;
  /** Left out: stays as it is (ADR-0400). */
  monthlyRun?: boolean;
  items: PositionKpiItemInput[];
}

type MonthlyRunChanged = (ctx: AuthContext, positionId: number) => Promise<void>;

/**
 * The positions' pay definitions (ADR-0378): a base salary and any number of KPI items, each with
 * its amount, threshold, evaluator and frequency. Nothing here pays anybody by itself: salaries
 * live on the employee (ADR-0359 #1), and a run splits the employee's KPI amount over these items.
 */
@Injectable()
export class PayrollPositionKpisService {
  private monthlyRunChanged: MonthlyRunChanged | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly names: UserNamesService,
    private readonly people: PayrollPeopleService,
    private readonly positions: PositionsService,
  ) {}

  /** The runs follow a position that leaves or joins them (ADR-0400): `PayrollRunsService` registers. */
  useMonthlyRunChanged(fn: MonthlyRunChanged): void {
    this.monthlyRunChanged = fn;
  }

  async list(includeArchived = false): Promise<PositionPay[]> {
    const [catalog, rows] = await Promise.all([
      this.positions.catalog(this.db),
      this.db.select().from(payrollPositionKpis),
    ]);
    const byPosition = new Map(rows.map((row) => [row.positionId, row]));
    const stored = new Map(rows.map((row) => [row.positionId, storedPositionItems(row.items)]));
    const names = await this.names.namesOf([
      ...rows.flatMap((row) => (row.updatedBy === null ? [] : [row.updatedBy])),
      ...[...stored.values()].flatMap((items) =>
        items.flatMap((item) => (item.evaluatorUserId === null ? [] : [item.evaluatorUserId])),
      ),
    ]);
    return catalog
      .filter((position) => includeArchived || position.archivedAt === null)
      .map((position): PositionPay => {
        const row = byPosition.get(position.id);
        const items = stored.get(position.id) ?? [];
        const baseSalary = row?.baseSalary ?? amountOf('baseSalary', '0');
        const kpi = monthlyKpiTotal(items);
        return {
          positionId: position.id,
          name: position.name,
          archivedAt: position.archivedAt,
          employeeCount: position.employeeCount,
          baseSalary: baseSalary.toFixed(2),
          deductAttendance: row?.deductAttendance ?? false,
          monthlyRun: row?.monthlyRun ?? true,
          items: items.map((item) => ({
            ...item,
            evaluatorName:
              item.evaluatorUserId === null ? null : (names.get(item.evaluatorUserId) ?? null),
          })),
          kpiMonthlyTotal: kpi.toFixed(2),
          monthlyTotal: baseSalary.plus(kpi).toFixed(2),
          updatedAt: row?.updatedAt ?? null,
          updatedByName: row?.updatedBy ? (names.get(row.updatedBy) ?? null) : null,
        };
      });
  }

  async one(positionId: number): Promise<PositionPay> {
    const found = (await this.list(true)).find((row) => row.positionId === positionId);
    if (!found) throw notFound('hr_position', positionId);
    return found;
  }

  /** Saves a position's base salary and its whole list of KPI items. */
  async save(ctx: AuthContext, positionId: number, input: PositionPayInput): Promise<PositionPay> {
    assertPayroll(ctx, PAYROLL_MANAGE);
    const [catalog, people] = await Promise.all([
      this.positions.catalog(this.db),
      this.people.all(),
    ]);
    if (!catalog.some((position) => position.id === positionId)) {
      throw notFound('hr_position', positionId);
    }
    const baseSalary = amountOf('baseSalary', input.baseSalary);
    // Only someone still employed can be named to score an item.
    const items = checkedPositionItems(
      input.items,
      new Set(people.filter((person) => !person.left).map((person) => person.userId)),
    );
    const moved = await inTransaction(this.db, async (tx) => {
      const [before] = await tx
        .select()
        .from(payrollPositionKpis)
        .where(eq(payrollPositionKpis.positionId, positionId))
        .for('update');
      const deductAttendance = input.deductAttendance ?? before?.deductAttendance ?? false;
      const monthlyRun = input.monthlyRun ?? before?.monthlyRun ?? true;
      const values = { baseSalary, items, deductAttendance, monthlyRun, updatedBy: ctx.userId };
      await tx
        .insert(payrollPositionKpis)
        .values({ positionId, ...values })
        .onConflictDoUpdate({
          target: payrollPositionKpis.positionId,
          set: { ...values, updatedAt: sql`now()` },
        });
      const beforeItems = before ? storedPositionItems(before.items) : [];
      await this.audit.record(tx, ctx, {
        action: before ? 'UPDATE' : 'CREATE',
        entity: 'payroll_position_kpi',
        entityId: positionId,
        // Audit readers need not have payroll access: the amounts stay in payroll.
        before: before
          ? {
              deductAttendance: before.deductAttendance,
              monthlyRun: before.monthlyRun,
              items: beforeItems.map(auditItem),
            }
          : undefined,
        after: {
          salaryChanged: !before || !before.baseSalary.eq(baseSalary),
          deductAttendance,
          monthlyRun,
          items: items.map(auditItem),
        },
      });
      return monthlyRun !== (before?.monthlyRun ?? true);
    });
    if (moved) await this.monthlyRunChanged?.(ctx, positionId);
    return this.one(positionId);
  }

  /** The positions whose holders lose the salary of the planned hours they miss (ADR-0391). */
  async deductingPositions(executor: Db | Tx = this.db): Promise<Set<number>> {
    const rows = await executor
      .select({ positionId: payrollPositionKpis.positionId })
      .from(payrollPositionKpis)
      .where(eq(payrollPositionKpis.deductAttendance, true));
    return new Set(rows.map((row) => row.positionId));
  }

  /** The positions whose holders are on no month's run (ADR-0400). */
  async offRunPositions(executor: Db | Tx = this.db): Promise<Set<number>> {
    const rows = await executor
      .select({ positionId: payrollPositionKpis.positionId })
      .from(payrollPositionKpis)
      .where(eq(payrollPositionKpis.monthlyRun, false));
    return new Set(rows.map((row) => row.positionId));
  }

  /** Every position's items, for building a run. */
  async itemsByPosition(executor: Db | Tx): Promise<Map<number, PositionKpiItem[]>> {
    const rows = await executor
      .select({ positionId: payrollPositionKpis.positionId, items: payrollPositionKpis.items })
      .from(payrollPositionKpis);
    return new Map(rows.map((row) => [row.positionId, storedPositionItems(row.items)]));
  }
}

const auditItem = (item: PositionKpiItem) => ({
  key: item.key,
  name: item.name,
  source: item.source,
  thresholdPercent: item.thresholdPercent,
  evaluatorKind: item.evaluatorKind,
  evaluatorUserId: item.evaluatorUserId,
  frequency: item.frequency,
  rule: item.rule,
});
