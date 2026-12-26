import { Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { planFulfilment } from '@tugeel/shared/payroll';
import {
  SALES_PROGRESS_TOP,
  type SalesPlanMode,
  type SalesProgressPeriod,
  type SalesProgressState,
} from '@tugeel/shared/pos';
import { addDays, businessDate, businessDateTime } from '@tugeel/shared/time';
import { type AuthContext, UserNamesService } from '../../identity';
import { WorkforceService } from '../../hr';
import {
  PosSalesFiguresService,
  PosTillsService,
  type TillDaySales,
  type TillProductSales,
} from '../../pos';
import { expectedByNow, progressRange, progressState, salesByDay } from '../plan-figures';
import { type SalesPlanEntry, SalesPlansService } from './sales-plans.service';

export interface SalesProgressEntry {
  /** Null: the whole till. */
  userId: number | null;
  name: string | null;
  /** The caller's own plan. */
  mine: boolean;
  from: string;
  to: string;
  /** The approved plan; null while there is none. */
  plan: string | null;
  actual: string;
  percent: string | null;
  state: SalesProgressState | null;
  /** What the days already over should have brought by an even pace; null unless it runs. */
  expected: string | null;
  /** Today's sales, and what today must bring to stay on the plan; null unless it runs. */
  today: string | null;
  todayNeeded: string | null;
  daysLeft: number;
  forecast: string | null;
}

export interface SalesProgressPlace {
  tillId: number;
  name: string;
  mode: SalesPlanMode;
  /** The caller's KPI reads this till's plan. */
  mine: boolean;
  /** A till planned by cashier: its cashiers' plans together. */
  total: { plan: string; actual: string; percent: string } | null;
  entries: SalesProgressEntry[];
}

/** What one cashier sold at a till over the period. */
export interface SalesProgressCashier {
  userId: number;
  name: string;
  /** «Ахлах касс» (ADR-0294), as «Кассчид» marks them. */
  senior: boolean;
  mine: boolean;
  net: string;
}

export interface SalesProgressTill {
  tillId: number;
  name: string;
  net: string;
  nets: string[];
  /** Whoever sold there, the most first. */
  cashiers: SalesProgressCashier[];
}

export interface SalesProgress {
  /** When it was read. */
  at: Date;
  period: SalesProgressPeriod;
  from: string;
  to: string;
  /** The month whose plans are shown. */
  month: string;
  places: SalesProgressPlace[];
  /** The chart's columns: hours `00`–`23` for TODAY, else days. */
  points: string[];
  /** Each till that is planned or sold something, its net sales in all and by point. */
  tills: SalesProgressTill[];
}

export interface SalesProgressProducts {
  from: string;
  to: string;
  byAmount: TillProductSales[];
  byQty: TillProductSales[];
}

/**
 * «Борлуулалтын биелэлт» (ADR-0394): how far the approved plans got, what the tills sell and which
 * goods sell best, for every staff member. It only reads; nothing about a draft plan, a plan's
 * history or a person's pay is in it.
 */
@Injectable()
export class SalesProgressService {
  constructor(
    private readonly plans: SalesPlansService,
    private readonly tills: PosTillsService,
    private readonly figures: PosSalesFiguresService,
    private readonly workforce: WorkforceService,
    private readonly names: UserNamesService,
  ) {}

  /** Whether a till's plan concerns this person: their KPI, their own plan, or they keep the plans. */
  async concerns(ctx: AuthContext): Promise<boolean> {
    if (ctx.permissions.has('pos.plans.view') || ctx.permissions.has('pos.plans.manage')) {
      return true;
    }
    return this.plans.concerns(ctx.userId, await this.positionOf(ctx.userId), businessDate());
  }

  async progress(ctx: AuthContext, period: SalesProgressPeriod): Promise<SalesProgress> {
    const at = new Date();
    const today = businessDate(at);
    const range = progressRange(period, today);
    const month = range.to.slice(0, 7);
    const [view, tills, positionId] = await Promise.all([
      this.plans.month(month),
      this.tills.saleContexts(),
      this.positionOf(ctx.userId),
    ]);
    const tillIds = tills.map((till) => till.id);
    const [days, hours] = await Promise.all([
      this.figures.byDay({ ...range, tillIds }),
      period === 'TODAY' ? this.figures.byHour({ day: today, tillIds }) : null,
    ]);
    const cashiers = await this.cashiersByTill(ctx, days);

    const entryOf = (tillId: number, entry: SalesPlanEntry): SalesProgressEntry => {
      const actual = new Decimal(entry.actual);
      const plan =
        entry.plan?.status === 'APPROVED'
          ? { from: entry.from, to: entry.to, amount: new Decimal(entry.plan.amount) }
          : null;
      const running = plan !== null && today >= plan.from && today <= plan.to;
      const todayNet = salesByDay(days, tillId, entry.userId).get(today) ?? new Decimal(0);
      return {
        userId: entry.userId,
        name: entry.name,
        mine: entry.userId === ctx.userId,
        from: entry.from,
        to: entry.to,
        plan: plan && plan.amount.toFixed(2),
        actual: entry.actual,
        percent: plan && entry.percent,
        state: plan && progressState(plan, actual, today),
        // Whole tögrög, like the amount a day still needs.
        expected: running
          ? expectedByNow(plan, today).toDecimalPlaces(0, Decimal.ROUND_UP).toFixed(2)
          : null,
        today: running ? todayNet.toFixed(2) : null,
        todayNeeded: running
          ? Decimal.max(0, plan.amount.minus(actual).plus(todayNet))
              .div(entry.daysLeft)
              .toDecimalPlaces(0, Decimal.ROUND_UP)
              .toFixed(2)
          : null,
        daysLeft: plan ? entry.daysLeft : 0,
        forecast: plan && entry.forecast,
      };
    };

    const places = view.places.flatMap((place): SalesProgressPlace[] => {
      if (place.mode === null) return [];
      const entries = place.entries.map((entry) => entryOf(place.tillId, entry));
      const planned = entries.filter((entry) => entry.plan !== null);
      const sum = (values: readonly (string | null)[]) =>
        values.reduce<Decimal>((total, value) => total.plus(value ?? 0), new Decimal(0));
      const plan = sum(planned.map((entry) => entry.plan));
      const actual = sum(planned.map((entry) => entry.actual));
      return [
        {
          tillId: place.tillId,
          name: place.name,
          mode: place.mode,
          mine:
            entries.some((entry) => entry.mine) ||
            place.positions.some((position) => position.id === positionId),
          total:
            place.mode === 'PERSON' && planned.length > 1
              ? {
                  plan: plan.toFixed(2),
                  actual: actual.toFixed(2),
                  percent: planFulfilment(actual, plan).toFixed(2),
                }
              : null,
          entries,
        },
      ];
    });

    const cells = hours
      ? hours.map((row) => ({ ...row, point: hourPoint(row.hour) }))
      : days.map((row) => ({ ...row, point: row.day }));
    const points = hours
      ? hourPoints(
          hours.map((row) => row.hour),
          Number.parseInt(businessDateTime(at).slice(11, 13), 10),
        )
      : daysFrom(range.from, range.to);
    const plannedTills = new Set(places.map((place) => place.tillId));
    return {
      at,
      period,
      ...range,
      month,
      places,
      points,
      tills: tills.flatMap((till) => {
        const own = cells.filter((cell) => cell.tillId === till.id);
        if (own.length === 0 && !plannedTills.has(till.id)) return [];
        const nets = new Map<string, Decimal>();
        let net = new Decimal(0);
        for (const cell of own) {
          net = net.plus(cell.net);
          nets.set(cell.point, (nets.get(cell.point) ?? new Decimal(0)).plus(cell.net));
        }
        return [
          {
            tillId: till.id,
            name: till.name,
            net: net.toFixed(2),
            nets: points.map((point) => (nets.get(point) ?? new Decimal(0)).toFixed(2)),
            cashiers: cashiers.get(till.id) ?? [],
          },
        ];
      }),
    };
  }

  /** The best sellers of a period, at every till or at one. */
  async products(
    period: SalesProgressPeriod,
    tillId: number | null,
  ): Promise<SalesProgressProducts> {
    const range = progressRange(period, businessDate());
    const tillIds = (await this.tills.saleContexts())
      .map((till) => till.id)
      .filter((id) => tillId === null || id === tillId);
    return {
      ...range,
      ...(await this.figures.topProducts({ ...range, tillIds, limit: SALES_PROGRESS_TOP })),
    };
  }

  /** Each till's cashiers by what they sold, the most first; the seniors as «Кассчид» marks them. */
  private async cashiersByTill(
    ctx: AuthContext,
    days: readonly TillDaySales[],
  ): Promise<Map<number, SalesProgressCashier[]>> {
    const sums = new Map<number, Map<number, Decimal>>();
    for (const row of days) {
      const till = sums.get(row.tillId) ?? new Map<number, Decimal>();
      till.set(row.cashierUserId, (till.get(row.cashierUserId) ?? new Decimal(0)).plus(row.net));
      sums.set(row.tillId, till);
    }
    const userIds = [...new Set(days.map((row) => row.cashierUserId))];
    const [names, seniors] = await Promise.all([
      this.names.namesOf(userIds),
      this.names.holdersOf('pos.approval.codes', userIds),
    ]);
    return new Map(
      [...sums].map(([tillId, till]) => [
        tillId,
        [...till]
          .sort(([a, netA], [b, netB]) => netB.comparedTo(netA) || a - b)
          .map(([userId, net]) => ({
            userId,
            name: names.get(userId) ?? String(userId),
            senior: seniors.has(userId),
            mine: userId === ctx.userId,
            net: net.toFixed(2),
          })),
      ]),
    );
  }

  private async positionOf(userId: number): Promise<number | null> {
    const staff = await this.workforce.employees();
    return staff.find((person) => person.userId === userId)?.positionId ?? null;
  }
}

const hourPoint = (hour: number): string => String(hour).padStart(2, '0');

/** From the first hour anything was sold (9 at the latest) to now, or to the last sale. */
function hourPoints(sold: readonly number[], now: number): string[] {
  const first = Math.min(9, now, ...sold);
  const last = Math.max(now, ...sold);
  return Array.from({ length: last - first + 1 }, (_, index) => hourPoint(first + index));
}

function daysFrom(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  return days;
}
