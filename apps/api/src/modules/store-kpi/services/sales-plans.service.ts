import { Inject, Injectable } from '@nestjs/common';
import { daysBetween } from '@tugeel/shared/finance';
import { isEmployeeLeft } from '@tugeel/shared/hr';
import { Decimal, toMoney } from '@tugeel/shared/money';
import {
  isPayrollMonth,
  payrollMonthRange,
  planFulfilment,
  projectedSales,
  suggestedPlan,
} from '@tugeel/shared/payroll';
import { type SalesPlanMode, type SalesPlanStatus, type SalesPlanUnit } from '@tugeel/shared/pos';
import { addDays, addMonths, businessDate, daysInMonth } from '@tugeel/shared/time';
import { and, asc, eq, gte, isNull, lte, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { PositionsService, WorkforceService } from '../../hr';
import { AuditService, type AuthContext, UserNamesService } from '../../identity';
import { PayrollRunsService, PayrollSettingsService } from '../../payroll';
import { PosSalesFiguresService, PosTillsService } from '../../pos';
import { pastDays, salesBetween, salesByDay } from '../plan-figures';
import { type SalesPlanChange, storeSalesPlanPlaces, storeSalesPlans } from '../schema';

export type SalesPlanRow = typeof storeSalesPlans.$inferSelect;

/** The approved plans of a month, asked by person: their own first, else their position's till's. */
export interface ApprovedPlans {
  planOf(userId: number, positionId: number): SalesPlanRow | null;
}

export interface SalesPlanChangeView extends Omit<SalesPlanChange, 'by'> {
  byName: string | null;
}

export interface SalesPlanEntry {
  /** Null: the whole till. */
  userId: number | null;
  name: string | null;
  plan: {
    id: number;
    from: string;
    to: string;
    amount: string;
    status: SalesPlanStatus;
    approvedByName: string | null;
    approvedAt: Date | null;
    history: SalesPlanChangeView[];
  } | null;
  /** The plan's days, or the days a new one would be typed for. */
  from: string;
  to: string;
  /** Net sales in those days so far. */
  actual: string;
  /** Percent of the plan sold, rounded down; null without a plan. */
  percent: string | null;
  /** What those days would bring at the past pace, null when too little is known. */
  suggested: string | null;
  /** Where the running plan ends at the past pace; null once it is over, or unknown. */
  forecast: string | null;
  /** The plan's days still to come, today with them, and what each of them must bring. */
  daysLeft: number;
  dailyNeeded: string | null;
}

export interface SalesPlanPlace {
  tillId: number;
  code: string;
  name: string;
  /** Null: the till has no plan. */
  mode: SalesPlanMode | null;
  positions: { id: number; name: string }[];
  entries: SalesPlanEntry[];
}

export interface SalesPlanMonth {
  month: string;
  today: string;
  /** The month's pay is approved: its plans no longer change. */
  locked: boolean;
  places: SalesPlanPlace[];
  /** The positions a plan may be measured for. */
  positions: { id: number; name: string }[];
}

export interface SalesPlanInput {
  month: string;
  tillId: number;
  userId: number | null;
  from: string;
  to: string;
  amount: string;
  status: SalesPlanStatus;
  reason: string | null;
}

export interface SalesPlanPlaceInput {
  tillId: number;
  mode: SalesPlanMode | null;
  positionIds: readonly number[];
}

export interface SalesPlanPoint {
  /** `YYYY-MM-DD`, `YYYY-MM` or `YYYY`. */
  period: string;
  net: string;
  /** The approved plan of the period (a day: its even share); null where there is none. */
  plan: string | null;
}

/** The years a chart by year goes back. */
const CHART_YEARS = 5;

/**
 * «Борлуулалтын төлөвлөгөө» (ADR-0386): each till's plan for a month, typed by hand and approved,
 * beside what the till has sold. Bto only suggests an amount. An approved plan is changed with a
 * reason and keeps what it said before; the plans of a month whose pay is approved never change.
 */
@Injectable()
export class SalesPlansService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly names: UserNamesService,
    private readonly workforce: WorkforceService,
    private readonly positions: PositionsService,
    private readonly tills: PosTillsService,
    private readonly figures: PosSalesFiguresService,
    private readonly payrollSettings: PayrollSettingsService,
    private readonly payrollRuns: PayrollRunsService,
  ) {}

  /** A month's tills with their plans, what was sold, and what the past pace says. */
  async month(month: string): Promise<SalesPlanMonth> {
    assertPlanMonth(month);
    const range = payrollMonthRange(month);
    const today = businessDate();
    const [tills, places, plans, staff, catalog, kpiFrom, locked] = await Promise.all([
      this.tills.saleContexts(),
      this.db.select().from(storeSalesPlanPlaces),
      this.db
        .select()
        .from(storeSalesPlans)
        .where(eq(storeSalesPlans.month, month))
        .orderBy(asc(storeSalesPlans.id)),
      this.workforce.employees(),
      this.positions.catalog(this.db),
      this.payrollSettings.kpiFrom(),
      this.payrollRuns.isApproved(month),
    ]);
    // A new plan starts where the KPIs begin to count (the first month is short).
    const firstDay = kpiFrom !== null && kpiFrom > range.from ? kpiFrom : range.from;
    const from = firstDay > range.to ? range.from : firstDay;
    const yesterday = addDays(today, -1);
    const pastUntil = yesterday < range.to ? yesterday : range.to;
    const earliest = addDays(pastUntil < range.from ? pastUntil : range.from, -62);
    const [sales, names, codes] = await Promise.all([
      this.figures.byDay({
        from: earliest,
        to: range.to,
        tillIds: tills.map((till) => till.id),
      }),
      this.names.namesOf([
        ...plans.flatMap((plan) => [
          ...(plan.userId === null ? [] : [plan.userId]),
          ...(plan.approvedBy === null ? [] : [plan.approvedBy]),
          ...plan.history.map((change) => change.by),
        ]),
      ]),
      this.tills.list(),
    ]);
    const codeOf = new Map(codes.map((till) => [till.id, till.code]));
    const positionName = new Map(catalog.map((position) => [position.id, position.name]));
    const entryOf = (
      tillId: number,
      userId: number | null,
      name: string | null,
    ): SalesPlanEntry => {
      const plan = plans.find((row) => row.tillId === tillId && row.userId === userId) ?? null;
      const days = salesByDay(sales, tillId, userId);
      const span = plan ? { from: plan.fromDate, to: plan.toDate } : { from, to: range.to };
      const actual = salesBetween(days, span.from, span.to);
      const before = addDays(span.from, -1);
      const running = plan !== null && today >= span.from && today <= span.to;
      const daysLeft =
        plan === null || today > span.to
          ? 0
          : daysOf(today < span.from ? span.from : today, span.to);
      const left = plan ? Decimal.max(0, plan.amount.minus(actual)) : null;
      const rest = running ? projectedSales(pastDays(days, yesterday), today, span.to) : null;
      return {
        userId,
        name,
        plan: plan && {
          id: plan.id,
          from: plan.fromDate,
          to: plan.toDate,
          amount: plan.amount.toFixed(2),
          status: plan.status,
          approvedByName: plan.approvedBy === null ? null : (names.get(plan.approvedBy) ?? null),
          approvedAt: plan.approvedAt,
          history: plan.history.map(({ by, ...change }) => ({
            ...change,
            byName: names.get(by) ?? null,
          })),
        },
        from: span.from,
        to: span.to,
        actual: actual.toFixed(2),
        percent: plan ? planFulfilment(actual, plan.amount).toFixed(2) : null,
        suggested:
          suggestedPlan(
            pastDays(days, before < yesterday ? before : yesterday),
            span.from,
            span.to,
          )?.toFixed(2) ?? null,
        // Today's sales so far are inside today's usual day, never added to it.
        forecast: rest
          ? Decimal.max(actual, salesBetween(days, span.from, yesterday).plus(rest)).toFixed(2)
          : null,
        daysLeft,
        dailyNeeded:
          left && daysLeft > 0
            ? left.div(daysLeft).toDecimalPlaces(0, Decimal.ROUND_UP).toFixed(2)
            : null,
      };
    };
    return {
      month,
      today,
      locked,
      positions: catalog
        .filter((position) => position.archivedAt === null)
        .map((position) => ({ id: position.id, name: position.name }))
        .sort((a, b) => a.name.localeCompare(b.name, 'mn')),
      places: tills.map((till) => {
        const place = places.find((row) => row.tillId === till.id);
        const mode = place?.mode ?? null;
        const positionIds = place?.positionIds ?? [];
        const planned = new Set(
          plans.flatMap((plan) =>
            plan.tillId === till.id && plan.userId !== null ? [plan.userId] : [],
          ),
        );
        const holders = staff.filter(
          (person) =>
            planned.has(person.userId) ||
            (person.positionId !== null &&
              positionIds.includes(person.positionId) &&
              !isEmployeeLeft(person)),
        );
        return {
          tillId: till.id,
          code: codeOf.get(till.id) ?? '',
          name: till.name,
          mode,
          positions: positionIds.map((id) => ({ id, name: positionName.get(id) ?? '' })),
          entries:
            mode === null
              ? []
              : mode === 'PLACE'
                ? [entryOf(till.id, null, null)]
                : holders.map((person) => entryOf(till.id, person.userId, person.fullName)),
        };
      }),
    };
  }

  /** Types or changes a plan, as a draft or approved at once. */
  async save(ctx: AuthContext, input: SalesPlanInput): Promise<SalesPlanMonth> {
    assertPlanMonth(input.month);
    const range = payrollMonthRange(input.month);
    if (input.from < range.from || input.from > range.to) {
      throw invalid('from', 'inMonth', 'a plan starts inside its month');
    }
    if (input.to < input.from || input.to > range.to) {
      throw invalid('to', 'inMonth', 'a plan ends inside its month, not before it starts');
    }
    const amount = toMoney(input.amount);
    if (amount.lte(0)) throw invalid('amount', 'min', 'a plan is more than nothing');
    const [place] = await this.db
      .select()
      .from(storeSalesPlanPlaces)
      .where(eq(storeSalesPlanPlaces.tillId, input.tillId));
    if (!place?.mode) throw invalid('tillId', 'planned', 'this till has no plan');
    if ((place.mode === 'PERSON') !== (input.userId !== null)) {
      throw invalid('userId', 'planned', 'the till is planned the other way');
    }
    if (input.userId !== null) {
      const person = (await this.workforce.employees()).find((row) => row.userId === input.userId);
      if (!person || !place.positionIds.includes(person.positionId ?? 0)) {
        throw invalid('userId', 'planned', 'this person has no plan at this till');
      }
    }
    if (await this.payrollRuns.isApproved(input.month)) {
      throw new AppError('DOC_STATE_INVALID', `the payroll of ${input.month} is approved`, {
        status: 'APPROVED',
        month: input.month,
      });
    }
    const reason = input.reason?.trim() || null;
    await inTransaction(this.db, async (tx) => {
      const key = and(
        eq(storeSalesPlans.month, input.month),
        eq(storeSalesPlans.tillId, input.tillId),
        input.userId === null
          ? isNull(storeSalesPlans.userId)
          : eq(storeSalesPlans.userId, input.userId),
      );
      const [before] = await tx.select().from(storeSalesPlans).where(key).for('update');
      const approval =
        input.status === 'APPROVED'
          ? { approvedBy: ctx.userId, approvedAt: new Date() }
          : { approvedBy: null, approvedAt: null };
      if (!before) {
        const [row] = await tx
          .insert(storeSalesPlans)
          .values({
            month: input.month,
            tillId: input.tillId,
            userId: input.userId,
            fromDate: input.from,
            toDate: input.to,
            amount,
            status: input.status,
            ...approval,
            createdBy: ctx.userId,
          })
          .returning({ id: storeSalesPlans.id });
        await this.audit.record(tx, ctx, {
          action: 'CREATE',
          entity: 'store_sales_plan',
          entityId: row!.id,
          after: planFacts({ ...input, amount }),
        });
        return;
      }
      const same =
        before.amount.eq(amount) && before.fromDate === input.from && before.toDate === input.to;
      if (same && before.status === input.status) return;
      // An approved plan is what people work towards: changing it says why.
      if (before.status === 'APPROVED' && reason === null) {
        throw invalid('reason', 'isNotEmpty', 'say why the approved plan changes');
      }
      const change: SalesPlanChange = {
        at: new Date().toISOString(),
        by: ctx.userId,
        from: before.fromDate,
        to: before.toDate,
        amount: before.amount.toFixed(2),
        status: before.status,
        reason,
      };
      await tx
        .update(storeSalesPlans)
        .set({
          fromDate: input.from,
          toDate: input.to,
          amount,
          status: input.status,
          ...approval,
          history: [...before.history, change],
          updatedAt: sql`now()`,
        })
        .where(eq(storeSalesPlans.id, before.id));
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'store_sales_plan',
        entityId: before.id,
        before: planFacts({
          ...input,
          from: before.fromDate,
          to: before.toDate,
          amount: before.amount,
          status: before.status,
        }),
        after: { ...planFacts({ ...input, amount }), reason },
      });
    });
    // A run already open for the month takes the plan's result at once.
    await this.payrollRuns.scoresChanged(ctx, input.month);
    return this.month(input.month);
  }

  /** How the tills are planned and for whom; a position is measured by one till's plan only. */
  async savePlaces(ctx: AuthContext, input: readonly SalesPlanPlaceInput[]): Promise<void> {
    const [tills, catalog] = await Promise.all([
      this.tills.saleContexts(),
      this.positions.catalog(this.db),
    ]);
    const wanted = input.map(({ tillId, mode, positionIds }, index) => {
      if (!tills.some((till) => till.id === tillId)) throw notFound('pos_till', tillId);
      const ids = mode === null ? [] : [...new Set(positionIds)].sort((a, b) => a - b);
      if (mode === 'PERSON' && ids.length === 0) {
        throw invalid(
          `places[${index}].positionIds`,
          'arrayNotEmpty',
          'say whose cashiers have their own plan',
        );
      }
      for (const id of ids) {
        if (!catalog.some((position) => position.id === id)) throw notFound('hr_position', id);
      }
      return { tillId, mode, positionIds: ids };
    });
    if (new Set(wanted.map((place) => place.tillId)).size !== wanted.length) {
      throw invalid('places', 'arrayUnique', 'a till is set once in a request');
    }
    await inTransaction(this.db, async (tx) => {
      // One writer at a time, so two saves never give a position to two tills.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('store_sales_plan_places'))`);
      const before = new Map(
        (await tx.select().from(storeSalesPlanPlaces)).map((row) => [row.tillId, row]),
      );
      const after = new Map<number, readonly number[]>(
        [...before.values()].map((row) => [row.tillId, row.positionIds]),
      );
      for (const place of wanted) after.set(place.tillId, place.positionIds);
      const all = [...after.values()].flat();
      const twice = all.find((id, index) => all.indexOf(id) !== index);
      if (twice !== undefined) {
        throw new AppError('DUPLICATE_VALUE', `position ${twice} is measured at two tills`, {
          field: 'positionIds',
          id: twice,
        });
      }
      for (const { tillId, mode, positionIds } of wanted) {
        const old = before.get(tillId);
        if (old && old.mode === mode && old.positionIds.join() === positionIds.join()) continue;
        const values = { mode, positionIds, updatedBy: ctx.userId };
        await tx
          .insert(storeSalesPlanPlaces)
          .values({ tillId, ...values })
          .onConflictDoUpdate({
            target: storeSalesPlanPlaces.tillId,
            set: { ...values, updatedAt: sql`now()` },
          });
        await this.audit.record(tx, ctx, {
          action: old ? 'UPDATE' : 'CREATE',
          entity: 'store_sales_plan_place',
          entityId: tillId,
          before: old && { mode: old.mode, positionIds: old.positionIds },
          after: { mode, positionIds },
        });
      }
    });
  }

  /** The chart: a month by day, a year by month, or the years. */
  async series(filter: {
    tillId: number;
    userId: number | null;
    unit: SalesPlanUnit;
    /** The month (`YYYY-MM`) of a chart by day; its year for one by month. */
    month: string;
  }): Promise<SalesPlanPoint[]> {
    assertPlanMonth(filter.month);
    const year = filter.month.slice(0, 4);
    const range =
      filter.unit === 'DAY'
        ? payrollMonthRange(filter.month)
        : filter.unit === 'MONTH'
          ? { from: `${year}-01-01`, to: `${year}-12-31` }
          : { from: addMonths(`${year}-01-01`, -12 * (CHART_YEARS - 1)), to: `${year}-12-31` };
    const [sales, plans] = await Promise.all([
      this.figures.byDay({ ...range, tillIds: [filter.tillId] }),
      this.db
        .select()
        .from(storeSalesPlans)
        .where(
          and(
            eq(storeSalesPlans.tillId, filter.tillId),
            eq(storeSalesPlans.status, 'APPROVED'),
            filter.userId === null ? undefined : eq(storeSalesPlans.userId, filter.userId),
            gte(storeSalesPlans.month, range.from.slice(0, 7)),
            lte(storeSalesPlans.month, range.to.slice(0, 7)),
          ),
        ),
    ]);
    const days = salesByDay(sales, filter.tillId, filter.userId);
    const width = filter.unit === 'DAY' ? 10 : filter.unit === 'MONTH' ? 7 : 4;
    const net = new Map<string, Decimal>();
    for (const [day, value] of days) {
      const period = day.slice(0, width);
      net.set(period, (net.get(period) ?? new Decimal(0)).plus(value));
    }
    const planned = new Map<string, Decimal>();
    const add = (period: string, value: Decimal) =>
      planned.set(period, (planned.get(period) ?? new Decimal(0)).plus(value));
    for (const plan of plans) {
      if (filter.unit !== 'DAY') {
        add(plan.month.slice(0, width), plan.amount);
        continue;
      }
      const share = plan.amount.div(daysOf(plan.fromDate, plan.toDate));
      for (let day = plan.fromDate; day <= plan.toDate; day = addDays(day, 1)) add(day, share);
    }
    const periods =
      filter.unit === 'DAY'
        ? Array.from({ length: daysInMonth(filter.month) }, (_, index) =>
            addDays(range.from, index),
          )
        : filter.unit === 'MONTH'
          ? Array.from(
              { length: 12 },
              (_, index) => `${year}-${String(index + 1).padStart(2, '0')}`,
            )
          : [...new Set([...net.keys(), ...planned.keys(), year])].sort();
    return periods.map((period) => ({
      period,
      net: (net.get(period) ?? new Decimal(0)).toFixed(2),
      plan: planned.get(period)?.toFixed(2) ?? null,
    }));
  }

  /** Whether a till's plan is this position's KPI, or this person has a plan of the day's month. */
  async concerns(userId: number, positionId: number | null, day: string): Promise<boolean> {
    const [places, own] = await Promise.all([
      this.db.select().from(storeSalesPlanPlaces),
      this.db
        .select({ id: storeSalesPlans.id })
        .from(storeSalesPlans)
        .where(and(eq(storeSalesPlans.userId, userId), eq(storeSalesPlans.month, day.slice(0, 7))))
        .limit(1),
    ]);
    return (
      own.length > 0 ||
      places.some(
        (place) =>
          place.mode !== null && positionId !== null && place.positionIds.includes(positionId),
      )
    );
  }

  /** For payroll: whose KPI reads which approved plan. */
  async approved(month: string): Promise<ApprovedPlans> {
    const [plans, places] = await Promise.all([
      this.db
        .select()
        .from(storeSalesPlans)
        .where(and(eq(storeSalesPlans.month, month), eq(storeSalesPlans.status, 'APPROVED'))),
      this.db.select().from(storeSalesPlanPlaces),
    ]);
    return {
      planOf: (userId, positionId) => {
        const place = places.find((row) => row.positionIds.includes(positionId));
        if (!place?.mode) return null;
        const owner = place.mode === 'PERSON' ? userId : null;
        return plans.find((row) => row.tillId === place.tillId && row.userId === owner) ?? null;
      },
    };
  }
}

/** Days from one to the other, both counted. */
const daysOf = (from: string, to: string): number => daysBetween(from, to) + 1;

const planFacts = (plan: {
  month: string;
  tillId: number;
  userId: number | null;
  from: string;
  to: string;
  amount: Decimal;
  status: SalesPlanStatus;
}) => ({
  month: plan.month,
  tillId: plan.tillId,
  userId: plan.userId,
  from: plan.from,
  to: plan.to,
  amount: plan.amount.toFixed(2),
  status: plan.status,
});

export function assertPlanMonth(month: string): void {
  if (!isPayrollMonth(month)) throw invalid('month', 'isMonth', 'YYYY-MM');
}
