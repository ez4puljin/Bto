import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { BUSINESS_TZ } from '@tugeel/shared/time';
import { eq, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { idIn, onBusinessDays } from '../../../common/db/days';
import { CatalogService } from '../../catalog';
import { posOfficeReturnLines, posOfficeReturns, posSaleLines, posSales } from '../schema';

/** What one cashier sold at one till on one day, returns taken off. */
export interface TillDaySales {
  tillId: number;
  cashierUserId: number;
  /** The Ulaanbaatar day. */
  day: string;
  net: Decimal;
}

/** What one till sold in one hour (0–23, Ulaanbaatar) of a day, returns taken off. */
export interface TillHourSales {
  tillId: number;
  hour: number;
  net: Decimal;
}

/** A product as the tills sold it in some days, returns taken off. */
export interface TillProductSales {
  productId: number;
  sku: string;
  name: string;
  /** The base unit `qty` counts in. */
  uomName: string;
  thumbUrl: string | null;
  qty: Decimal;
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
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly catalog: CatalogService,
  ) {}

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

  /** One day hour by hour; the same money as `byDay`, a return in the hour it was made. */
  async byHour(filter: { day: string; tillIds: readonly number[] }): Promise<TillHourSales[]> {
    if (filter.tillIds.length === 0) return [];
    const days = { from: filter.day, to: filter.day };
    const { rows } = await this.db.execute<{ till_id: number; hour: number; net: string }>(sql`
      SELECT till_id::int AS till_id, hour, sum(net)::text AS net
      FROM (
        SELECT ${posSales.tillId} AS till_id,
               extract(hour FROM ${posSales.soldAt} AT TIME ZONE ${BUSINESS_TZ})::int AS hour,
               CASE WHEN ${posSales.kind} = 'RETURN' THEN -${posSales.total} ELSE ${posSales.total} END AS net
        FROM ${posSales}
        WHERE ${idIn(posSales.tillId, filter.tillIds)} AND ${onBusinessDays(posSales.soldAt, days)}
        UNION ALL
        SELECT ${posSales.tillId},
               extract(hour FROM ${posOfficeReturns.createdAt} AT TIME ZONE ${BUSINESS_TZ})::int,
               ${posOfficeReturns.givenTotal} - ${posOfficeReturns.returnedTotal}
        FROM ${posOfficeReturns} JOIN ${posSales} ON ${posSales.id} = ${posOfficeReturns.saleId}
        WHERE ${idIn(posSales.tillId, filter.tillIds)} AND ${posOfficeReturns.returnedDay} = ${filter.day}
      ) AS moves
      GROUP BY till_id, hour
      ORDER BY till_id, hour`);
    return rows.map((row) => ({ tillId: row.till_id, hour: row.hour, net: new Decimal(row.net) }));
  }

  /**
   * The best sellers of some days, once by what they brought and once by how many base units went;
   * a product that came back as much as it went is on neither list.
   */
  async topProducts(filter: {
    from: string;
    to: string;
    tillIds: readonly number[];
    limit: number;
  }): Promise<{ byAmount: TillProductSales[]; byQty: TillProductSales[] }> {
    if (filter.tillIds.length === 0 || filter.from > filter.to) return { byAmount: [], byQty: [] };
    const { rows } = await this.db.execute<{
      product_id: number;
      qty: string;
      net: string;
      amount_rank: number;
      qty_rank: number;
    }>(sql`
      WITH moves AS (
        SELECT ${posSaleLines.productId} AS product_id,
               CASE WHEN ${posSales.kind} = 'RETURN' THEN -1 ELSE 1 END AS sign,
               ${posSaleLines.qtyBase} AS qty, ${posSaleLines.total} AS net
        FROM ${posSaleLines} JOIN ${posSales} ON ${posSales.id} = ${posSaleLines.saleId}
        WHERE ${idIn(posSales.tillId, filter.tillIds)} AND ${onBusinessDays(posSales.soldAt, filter)}
        UNION ALL
        SELECT ${posOfficeReturnLines.productId},
               CASE WHEN ${posOfficeReturnLines.side} = 'RETURNED' THEN -1 ELSE 1 END,
               ${posOfficeReturnLines.qtyBase}, ${posOfficeReturnLines.total}
        FROM ${posOfficeReturnLines}
        JOIN ${posOfficeReturns} ON ${posOfficeReturns.id} = ${posOfficeReturnLines.returnId}
        JOIN ${posSales} ON ${posSales.id} = ${posOfficeReturns.saleId}
        WHERE ${idIn(posSales.tillId, filter.tillIds)}
          AND ${posOfficeReturns.returnedDay} BETWEEN ${filter.from} AND ${filter.to}
      ), sums AS (
        SELECT product_id, sum(sign * qty) AS qty, sum(sign * net) AS net
        FROM moves GROUP BY product_id
      ), ranked AS (
        SELECT *, row_number() OVER (ORDER BY net DESC, qty DESC, product_id) AS amount_rank,
               row_number() OVER (ORDER BY qty DESC, net DESC, product_id) AS qty_rank
        FROM sums
      )
      SELECT product_id::int AS product_id, qty::text AS qty, net::text AS net,
             amount_rank::int AS amount_rank, qty_rank::int AS qty_rank
      FROM ranked
      WHERE amount_rank <= ${filter.limit} OR qty_rank <= ${filter.limit}`);
    const products = new Map(
      (await this.catalog.getMany(rows.map((row) => row.product_id))).map((row) => [row.id, row]),
    );
    const sales = rows.flatMap((row) => {
      const product = products.get(row.product_id);
      if (!product) return [];
      return [
        {
          amountRank: row.amount_rank,
          qtyRank: row.qty_rank,
          sold: {
            productId: product.id,
            sku: product.sku,
            name: product.name,
            uomName: product.baseUnit.uomName,
            thumbUrl: product.thumbUrl,
            qty: new Decimal(row.qty),
            net: new Decimal(row.net),
          },
        },
      ];
    });
    return {
      byAmount: sales
        .filter((row) => row.amountRank <= filter.limit && row.sold.net.gt(0))
        .sort((a, b) => a.amountRank - b.amountRank)
        .map((row) => row.sold),
      byQty: sales
        .filter((row) => row.qtyRank <= filter.limit && row.sold.qty.gt(0))
        .sort((a, b) => a.qtyRank - b.qtyRank)
        .map((row) => row.sold),
    };
  }
}
