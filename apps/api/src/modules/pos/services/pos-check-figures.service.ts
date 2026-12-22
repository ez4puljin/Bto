import { Inject, Injectable } from '@nestjs/common';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { businessDayOf, onBusinessDays } from '../../../common/db/days';
import { posSaleReviews, posSales, posVoidReviews, posVoids } from '../schema';
import { PosSettingsService } from './pos-settings.service';

/** The approved voids of one cashier on one day. */
export interface CashierDayVoids {
  cashierUserId: number;
  /** The Ulaanbaatar day. */
  day: string;
  count: number;
}

/** One day's camera checks: the receipts asked for and checked, the voids and those checked. */
export interface CameraDay {
  day: string;
  salesDue: number;
  salesChecked: number;
  voids: number;
  voidsChecked: number;
  /** The day's quota of receipts and every void of the day were checked. */
  done: boolean;
}

const count = (value: string | undefined): number => Number.parseInt(value ?? '0', 10);

/**
 * What the KPI measures read from the tills' void log and the camera checks (ADR-0392). Nothing is
 * stored: a check made later counts for the day of its sale or void.
 */
@Injectable()
export class PosCheckFiguresService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly settings: PosSettingsService,
  ) {}

  /** Each approval is one void, whatever it took off: a line, a part of it or the whole cart. */
  async voids(range: { from: string; to: string }): Promise<CashierDayVoids[]> {
    if (range.from > range.to) return [];
    const day = businessDayOf(posVoids.voidedAt);
    const rows = await this.db
      .select({ cashierUserId: posVoids.cashierUserId, day, count: sql<string>`count(*)` })
      .from(posVoids)
      .where(and(isNotNull(posVoids.approvedBy), onBusinessDays(posVoids.voidedAt, range)))
      .groupBy(posVoids.cashierUserId, day);
    return rows.map((row) => ({ ...row, count: count(row.count) }));
  }

  /** Every day of the range with a sale or a void, oldest first. */
  async cameraDays(range: { from: string; to: string }): Promise<CameraDay[]> {
    if (range.from > range.to) return [];
    const settings = await this.settings.get();
    const high = sql`${posSales.total} >= ${settings.saleReviewHighFrom.toFixed(2)}::numeric`;
    const voidDay = businessDayOf(posVoids.voidedAt);
    const [sales, voids] = await Promise.all([
      this.db
        .select({
          day: posSales.soldDay,
          high: sql<string>`count(*) FILTER (WHERE ${high})`,
          low: sql<string>`count(*) FILTER (WHERE NOT (${high}))`,
          highChecked: sql<string>`count(${posSaleReviews.saleId}) FILTER (WHERE ${high})`,
          lowChecked: sql<string>`count(${posSaleReviews.saleId}) FILTER (WHERE NOT (${high}))`,
        })
        .from(posSales)
        .leftJoin(posSaleReviews, eq(posSaleReviews.saleId, posSales.id))
        .where(onBusinessDays(posSales.soldAt, range))
        .groupBy(posSales.soldDay),
      this.db
        .select({
          day: voidDay,
          voids: sql<string>`count(*)`,
          checked: sql<string>`count(${posVoidReviews.voidId})`,
        })
        .from(posVoids)
        .leftJoin(posVoidReviews, eq(posVoidReviews.voidId, posVoids.id))
        .where(onBusinessDays(posVoids.voidedAt, range))
        .groupBy(voidDay),
    ]);
    const days = new Map<string, CameraDay>();
    const of = (day: string): CameraDay => {
      const known = days.get(day) ?? {
        day,
        salesDue: 0,
        salesChecked: 0,
        voids: 0,
        voidsChecked: 0,
        done: false,
      };
      days.set(day, known);
      return known;
    };
    for (const row of sales) {
      const entry = of(row.day);
      // A quiet day asks for no more receipts than it had.
      const highDue = Math.min(settings.saleReviewHighDaily, count(row.high));
      const lowDue = Math.min(settings.saleReviewLowDaily, count(row.low));
      entry.salesDue = highDue + lowDue;
      entry.salesChecked =
        Math.min(highDue, count(row.highChecked)) + Math.min(lowDue, count(row.lowChecked));
    }
    for (const row of voids) {
      const entry = of(row.day);
      entry.voids = count(row.voids);
      entry.voidsChecked = count(row.checked);
    }
    for (const entry of days.values()) {
      entry.done = entry.salesChecked >= entry.salesDue && entry.voidsChecked >= entry.voids;
    }
    return [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
  }
}
