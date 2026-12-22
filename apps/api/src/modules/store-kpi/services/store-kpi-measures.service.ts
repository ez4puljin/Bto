import { Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import {
  KPI_RACE_LIMITS,
  kpiPersonScore,
  payrollMonthRange,
  planFulfilment,
  planMet,
  raceResults,
} from '@tugeel/shared/payroll';
import { businessDate } from '@tugeel/shared/time';
import type { KpiMeasured, KpiMeasureRequest, KpiMeasures } from '../../payroll';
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
