import { Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import {
  KPI_RACE_LIMITS,
  kpiPersonScore,
  payrollMonthRange,
  planFulfilment,
  planMet,
  raceResults,
  turnPlanTarget,
} from '@tugeel/shared/payroll';
import { addDays, addMonths, businessDate } from '@tugeel/shared/time';
import { StockCountsReaderService } from '../../inventory';
import type {
  KpiMeasured,
  KpiMeasureRequest,
  KpiMeasures,
  PayrollTurnDays,
  TurnHandoverCount,
} from '../../payroll';
import { PosSalesFiguresService, PosTillsService, type TillDaySales } from '../../pos';
import { salesBetween, salesByDay } from '../plan-figures';
import { basisOf } from '../measure-basis';
import { RecordMeasuresService } from './record-measures.service';
import { type SalesPlanRow, SalesPlansService } from './sales-plans.service';

const FULL = new Decimal(100);

/**
 * Payroll's automatic measures (bound to its `KPI_MEASURES`): the sales plan a position is measured
 * against and the race of the people of one position (ADR-0386), and what Bto's records say of the
 * work itself (`RecordMeasuresService`, ADR-0392).
 */
@Injectable()
export class StoreKpiMeasuresService implements KpiMeasures {
  constructor(
    private readonly plans: SalesPlansService,
    private readonly figures: PosSalesFiguresService,
    private readonly tills: PosTillsService,
    private readonly records: RecordMeasuresService,
    private readonly counts: StockCountsReaderService,
  ) {}

  async measure(month: string, requests: readonly KpiMeasureRequest[]): Promise<KpiMeasured[]> {
    const [sales, records] = await Promise.all([
      this.measureSales(
        month,
        requests.filter(({ source }) => source === 'SALES_PLAN' || source === 'SALES_RACE'),
      ),
      this.records.measure(requests),
    ]);
    return [...sales, ...records];
  }

  /**
   * One person's turn (ADR-0402): its records are read as a month's are, and its sales against the
   * share of the approved plans its counted days take. A day without a plan leaves the item without a
   * score, so a person types it before the turn is approved.
   */
  async measureTurn(
    turn: PayrollTurnDays,
    requests: readonly KpiMeasureRequest[],
  ): Promise<KpiMeasured[]> {
    const [sales, records] = await Promise.all([
      this.measureTurnSales(
        turn,
        requests.filter(({ source }) => source === 'SALES_PLAN'),
      ),
      this.records.measure(requests),
    ]);
    return [...sales, ...records];
  }

  /**
   * The product counts of the halls the person sold in, begun on the turn's last day or the day
   * after: the next cashier takes the goods over by them, and their shortage is the person's.
   */
  async handoverCounts(turn: PayrollTurnDays): Promise<TurnHandoverCount[]> {
    const tills = await this.tills.list();
    const sold = new Set(
      (
        await this.figures.byDay({
          from: turn.from,
          to: turn.to,
          tillIds: tills.map((till) => till.id),
        })
      )
        .filter((row) => row.cashierUserId === turn.userId)
        .map((row) => row.tillId),
    );
    const halls = new Map(
      tills
        .filter((till) => sold.has(till.id))
        .map((till) => [till.warehouseId, till.warehouseName ?? till.name]),
    );
    const counts = await this.counts.begun([...halls.keys()], {
      from: turn.to,
      to: addDays(turn.to, 1),
    });
    return counts.map((count) => ({
      id: count.id,
      number: count.number,
      day: count.day,
      warehouseName: halls.get(count.warehouseId) ?? '',
      finished: count.status === 'APPROVED',
    }));
  }

  private async measureTurnSales(
    turn: PayrollTurnDays,
    requests: readonly KpiMeasureRequest[],
  ): Promise<KpiMeasured[]> {
    if (requests.length === 0) return [];
    const months: string[] = [];
    for (let day = `${turn.from.slice(0, 7)}-01`; day <= turn.to; day = addMonths(day, 1)) {
      months.push(day.slice(0, 7));
    }
    const [tills, ...approved] = await Promise.all([
      this.tills.list(),
      ...months.map((month) => this.plans.approved(month)),
    ]);
    const names = new Map(tills.map((till) => [till.id, till.name]));
    const sales = await this.figures.byDay({
      from: turn.from,
      to: turn.to,
      tillIds: [...names.keys()],
    });
    return requests.map((request) =>
      turnPlanScore(
        request,
        approved.flatMap((plans) => plans.planOf(request.userId, request.positionId) ?? []),
        names,
        sales,
        businessDate(),
      ),
    );
  }

  private async measureSales(
    month: string,
    requests: readonly KpiMeasureRequest[],
  ): Promise<KpiMeasured[]> {
    if (requests.length === 0) return [];
    const range = payrollMonthRange(month);
    const [plans, tills] = await Promise.all([this.plans.approved(month), this.tills.list()]);
    const sales = await this.figures.byDay({
      from: range.from,
      to: range.to,
      tillIds: tills.map((till) => till.id),
    });
    const names = new Map(tills.map((till) => [till.id, till.name]));
    const today = businessDate();
    const races = new Map<string, KpiMeasureRequest[]>();
    const measured: KpiMeasured[] = [];
    for (const request of requests) {
      if (request.source === 'SALES_PLAN') {
        const plan = plans.planOf(request.userId, request.positionId);
        measured.push(planScore(request, plan, names, sales, today));
      } else {
        const key = `${request.positionId}:${request.itemKey}`;
        races.set(key, [...(races.get(key) ?? []), request]);
      }
    }
    for (const runners of races.values()) measured.push(...raceScores(runners, sales, today));
    return measured;
  }
}

function planScore(
  request: KpiMeasureRequest,
  plan: SalesPlanRow | null,
  tills: ReadonlyMap<number, string>,
  sales: readonly TillDaySales[],
  today: string,
): KpiMeasured {
  const { userId, itemKey, span, share } = request;
  if (plan === null) {
    // Without an approved plan the item has no score, and the month's pay waits for one.
    const whole = span.from === null;
    return {
      userId,
      itemKey,
      scorePercent: whole ? FULL : null,
      basis: basisOf('SALES_PLAN', request, null, { plan: null }),
    };
  }
  const actual = salesBetween(
    salesByDay(sales, plan.tillId, plan.userId),
    plan.fromDate,
    plan.toDate,
  );
  const met = planMet({
    actual,
    plan: plan.amount,
    thresholdPercent: request.thresholdPercent,
    to: plan.toDate,
    today,
  });
  const worth = met === null ? null : met ? 100 : 0;
  return {
    userId,
    itemKey,
    scorePercent:
      span.from === null ? FULL : worth === null ? null : kpiPersonScore(worth, span, share),
    basis: basisOf('SALES_PLAN', request, worth === null ? null : worth.toFixed(2), {
      share: share !== null && share.days < share.monthDays ? share : null,
      plan: {
        place: tills.get(plan.tillId) ?? '',
        own: plan.userId !== null,
        from: plan.fromDate,
        to: plan.toDate,
        amount: plan.amount.toFixed(2),
        actual: actual.toFixed(2),
        percent: planFulfilment(actual, plan.amount).toFixed(2),
        met,
      },
    }),
  };
}

/** The plans' share of the counted days of a turn, all or nothing as a month's plan is. */
function turnPlanScore(
  request: KpiMeasureRequest,
  plans: readonly SalesPlanRow[],
  tills: ReadonlyMap<number, string>,
  sales: readonly TillDaySales[],
  today: string,
): KpiMeasured {
  const { userId, itemKey, span } = request;
  const { from, to } = span;
  const target =
    from === null
      ? null
      : turnPlanTarget(
          plans.map((plan) => ({ from: plan.fromDate, to: plan.toDate, amount: plan.amount })),
          from,
          to,
        );
  if (from === null || target === null) {
    return {
      userId,
      itemKey,
      scorePercent: from === null ? FULL : null,
      basis: basisOf('SALES_PLAN', request, null, { plan: null }),
    };
  }
  const inTurn = plans.filter((plan) => plan.fromDate <= to && plan.toDate >= from);
  const actual = inTurn.reduce<Decimal>(
    (sum, plan) =>
      sum.plus(
        salesBetween(
          salesByDay(sales, plan.tillId, plan.userId),
          plan.fromDate > from ? plan.fromDate : from,
          plan.toDate < to ? plan.toDate : to,
        ),
      ),
    new Decimal(0),
  );
  const met = planMet({
    actual,
    plan: target.amount,
    thresholdPercent: request.thresholdPercent,
    to,
    today,
  });
  const worth = met === null ? null : met ? 100 : 0;
  return {
    userId,
    itemKey,
    scorePercent: worth === null ? null : kpiPersonScore(worth, span, null),
    basis: basisOf('SALES_PLAN', request, worth === null ? null : worth.toFixed(2), {
      plan: {
        place: tills.get(inTurn[0]!.tillId) ?? '',
        own: inTurn.every((plan) => plan.userId !== null),
        from,
        to,
        amount: target.amount.toFixed(2),
        actual: actual.toFixed(2),
        percent: planFulfilment(actual, target.amount).toFixed(2),
        met,
      },
    }),
  };
}

/** One race: everyone of a position with the same item, by what they sold in the counted days. */
function raceScores(
  runners: readonly KpiMeasureRequest[],
  sales: readonly TillDaySales[],
  today: string,
): KpiMeasured[] {
  const counted = runners.flatMap(({ span }) => (span.from === null ? [] : [span.from])).sort();
  const from = counted[0];
  const to = runners
    .map(({ span }) => span.to)
    .sort()
    .at(-1)!;
  const sold = (userId: number): Decimal =>
    from === undefined
      ? new Decimal(0)
      : sales
          .filter((row) => row.cashierUserId === userId && row.day >= from && row.day <= to)
          .reduce<Decimal>((sum, row) => sum.plus(row.net), new Decimal(0));
  const entries = runners.map(({ userId }) => ({ userId, sales: sold(userId) }));
  const results = new Map(
    raceResults(entries, runners[0]?.prizes ?? []).map((result) => [result.userId, result]),
  );
  const final = today > to;
  return runners.map((request) => {
    const { userId, itemKey, span } = request;
    const result = results.get(userId)!;
    const amount = new Decimal(request.amount);
    const percent = amount.gt(0) ? result.prize.times(100).div(amount) : new Decimal(0);
    const worth = Decimal.min(KPI_RACE_LIMITS.maxPercent, percent);
    return {
      userId,
      itemKey,
      scorePercent:
        span.from === null
          ? FULL
          : final
            ? kpiPersonScore(worth, span, null, KPI_RACE_LIMITS.maxPercent)
            : null,
      basis: basisOf('SALES_RACE', request, final ? worth.toFixed(2) : null, {
        race: {
          rank: result.rank,
          of: runners.length,
          sales: (entries.find((entry) => entry.userId === userId)?.sales ?? FULL).toFixed(2),
          prize: result.prize.toFixed(2),
          final,
        },
      }),
    };
  });
}
