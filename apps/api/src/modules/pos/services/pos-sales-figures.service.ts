import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { eq, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { idIn, onBusinessDays } from '../../../common/db/days';
import { posOfficeReturns, posSales } from '../schema';

/** What one cashier sold at one till on one day, returns taken off. */
export interface TillDaySales {
  tillId: number;
  cashierUserId: number;
  /** The Ulaanbaatar day. */
  day: string;
  net: Decimal;
}

/**
 * The tills' net sales by day, till and cashier (ADR-0386): the receipts' totals as the customer
 * paid them, less the returns. A return is taken off the cashier who made the sale, on the day of
 * the return, whoever took the goods back; one made at the office (ADR-0350) counts less the goods
 * given for it. Nothing is stored: a deleted sale is simply gone.
 */
@Injectable()
export class PosSalesFiguresService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async byDay(filter: {
    from: string;
    to: string;
    tillIds: readonly number[];
  }): Promise<TillDaySales[]> {
    if (filter.tillIds.length === 0 || filter.from > filter.to) return [];
    const original = alias(posSales, 'original');
    const cashier = sql<number>`coalesce(${original.cashierUserId}, ${posSales.cashierUserId})`;
    const [sales, office] = await Promise.all([
      this.db
        .select({
          tillId: posSales.tillId,
          cashierUserId: cashier.mapWith(Number),
          day: posSales.soldDay,
          net: sql<string>`sum(CASE WHEN ${posSales.kind} = 'RETURN' THEN -${posSales.total} ELSE ${posSales.total} END)`,
        })
        .from(posSales)
        .leftJoin(original, eq(original.id, posSales.refundsSaleId))
        .where(
          sql`${idIn(posSales.tillId, filter.tillIds)} AND ${onBusinessDays(posSales.soldAt, filter)}`,
        )
        .groupBy(posSales.tillId, cashier, posSales.soldDay),
      this.db
        .select({
          tillId: posSales.tillId,
          cashierUserId: posSales.cashierUserId,
          day: posOfficeReturns.returnedDay,
          net: sql<string>`sum(${posOfficeReturns.givenTotal} - ${posOfficeReturns.returnedTotal})`,
        })
        .from(posOfficeReturns)
        .innerJoin(posSales, eq(posSales.id, posOfficeReturns.saleId))
        .where(
          sql`${idIn(posSales.tillId, filter.tillIds)} AND ${posOfficeReturns.returnedDay} BETWEEN ${filter.from} AND ${filter.to}`,
        )
        .groupBy(posSales.tillId, posSales.cashierUserId, posOfficeReturns.returnedDay),
    ]);
    const byKey = new Map<string, TillDaySales>();
    for (const row of [...sales, ...office]) {
      const key = `${row.tillId}:${row.cashierUserId}:${row.day}`;
      const known = byKey.get(key);
      if (known) known.net = known.net.plus(row.net);
      else byKey.set(key, { ...row, net: new Decimal(row.net) });
    }
    return [...byKey.values()].sort(
      (a, b) =>
        a.day.localeCompare(b.day) || a.tillId - b.tillId || a.cashierUserId - b.cashierUserId,
    );
  }
}
