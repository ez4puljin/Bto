import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { and, inArray, isNotNull, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { purchaseOrderSuppliers } from '../schema';

/** The delivery days of a supplier without history (ADR-0257's constant, ADR-0259). */
export const DEFAULT_LEAD_DAYS = 5;
/** The days to the next order of a supplier without history (ADR-0258's constant, ADR-0264). */
export const DEFAULT_CYCLE_DAYS = 15;
/** The safety days of a supplier with fewer than `SAFETY_MIN_SAMPLES` deliveries (ADR-0264). */
export const DEFAULT_SAFETY_DAYS = 7;
/** The completed deliveries a supplier's lead time is learned from, newest first (ADR-0259). */
export const LEAD_SAMPLES = 5;
/** The shortest lead a supplier is given, days: a delivery within hours still takes a part of one. */
export const MIN_LEAD_DAYS = 0.5;
/** The orders whose gaps teach the cycle, newest first (ADR-0264): 6 orders, 5 gaps. */
export const CYCLE_ORDERS = 6;
/** The cycle is learned from this many gaps or more; fewer keep the default. */
export const CYCLE_MIN_GAPS = 2;
/** The learned cycle stays within these days. */
export const CYCLE_MIN_DAYS = 3;
export const CYCLE_MAX_DAYS = 45;
/** The safety days are learned from this many deliveries or more. */
export const SAFETY_MIN_SAMPLES = 3;
/** Safety = the slowest delivery's delay beyond the usual one + this many days, kept in range. */
export const SAFETY_BASE_DAYS = 3;
export const SAFETY_MIN_DAYS = 3;
export const SAFETY_MAX_DAYS = 14;

/**
 * A supplier's delivery days and how many deliveries said so (0: the default), the days between
 * its orders and the safety days (ADR-0264: learned from its own history).
 */
export interface SupplierLead {
  /** Days from the supplier's line being opened on an order («Бэлдэж») to «Ирсэн», 1 decimal. */
  days: number;
  samples: number;
  /** The usual days between two orders of the supplier. */
  cycleDays: number;
  /** How many gaps between orders said so (0: the default). */
  cycleSamples: number;
  /** Stock kept beyond the delivery days against a late delivery. */
  safetyDays: number;
}

export const DEFAULT_LEAD: SupplierLead = {
  days: DEFAULT_LEAD_DAYS,
  samples: 0,
  cycleDays: DEFAULT_CYCLE_DAYS,
  cycleSamples: 0,
  safetyDays: DEFAULT_SAFETY_DAYS,
};

function median(values: readonly Decimal[]): Decimal {
  const sorted = [...values].sort((a, b) => a.comparedTo(b));
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? new Decimal(0))
    : (sorted[middle - 1] ?? new Decimal(0)).plus(sorted[middle] ?? 0).div(2);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * The days of a supplier's deliveries (ADR-0259, ADR-0264): the median of the elapsed days,
 * rounded up to one decimal, at least half a day; the safety days from the slowest of them beyond
 * the median. `gaps` are the days between its orders: their median, rounded up, is the cycle.
 */
export function leadOfSamples(
  days: readonly Decimal[],
  gaps: readonly Decimal[] = [],
): SupplierLead {
  let lead = DEFAULT_LEAD_DAYS;
  let safety = DEFAULT_SAFETY_DAYS;
  if (days.length > 0) {
    const middle = median(days);
    lead = Math.max(MIN_LEAD_DAYS, middle.toDecimalPlaces(1, Decimal.ROUND_UP).toNumber());
    if (days.length >= SAFETY_MIN_SAMPLES) {
      const slowest = days.reduce((max, day) => (day.gt(max) ? day : max), new Decimal(0));
      const late = slowest.minus(middle).ceil().toNumber();
      safety = clamp(late + SAFETY_BASE_DAYS, SAFETY_MIN_DAYS, SAFETY_MAX_DAYS);
    }
  }
  let cycle = DEFAULT_CYCLE_DAYS;
  if (gaps.length >= CYCLE_MIN_GAPS) {
    cycle = clamp(median(gaps).ceil().toNumber(), CYCLE_MIN_DAYS, CYCLE_MAX_DAYS);
  }
  return {
    days: lead,
    samples: days.length,
    cycleDays: cycle,
    cycleSamples: gaps.length >= CYCLE_MIN_GAPS ? gaps.length : 0,
    safetyDays: safety,
  };
}

/**
 * Each supplier's real lead time, cycle and safety (ADR-0259, ADR-0264): the days between the
 * supplier's line being opened on an order («Бэлдэж») and «Ирсэн» over its last `LEAD_SAMPLES`
 * completed deliveries (still at or past «Ирсэн»), whatever the order's archive; the days between
 * its last `CYCLE_ORDERS` orders. Two statements over this module's table.
 */
@Injectable()
export class SupplierLeadTimesService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** The lead of each supplier asked for (`undefined`: every supplier with history). */
  async leadsOf(
    supplierIds?: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<Map<number, SupplierLead>> {
    const result = new Map<number, SupplierLead>();
    if (supplierIds !== undefined && supplierIds.length === 0) return result;
    const s = purchaseOrderSuppliers;
    const only = supplierIds === undefined ? undefined : inArray(s.supplierId, [...supplierIds]);
    const ranked = executor
      .select({
        supplierId: s.supplierId,
        days: sql<string>`(extract(epoch FROM ${s.arrivedAt} - ${s.createdAt}) / 86400)::numeric(14, 4)::text`.as(
          'days',
        ),
        rank: sql<number>`row_number() OVER (PARTITION BY ${s.supplierId} ORDER BY ${s.arrivedAt} DESC, ${s.id} DESC)`.as(
          'rank',
        ),
      })
      .from(s)
      .where(
        and(
          isNotNull(s.arrivedAt),
          sql`${s.arrivedAt} >= ${s.createdAt}`,
          inArray(s.status, ['ARRIVED', 'ACCOUNTING', 'RECEIVED']),
          only,
        ),
      )
      .as('ranked');
    const rows = await executor
      .select({ supplierId: ranked.supplierId, days: ranked.days })
      .from(ranked)
      .where(sql`${ranked.rank} <= ${LEAD_SAMPLES}`);
    const samples = new Map<number, Decimal[]>();
    for (const row of rows) {
      const list = samples.get(row.supplierId) ?? [];
      list.push(new Decimal(row.days));
      samples.set(row.supplierId, list);
    }

    // The days between consecutive orders of the supplier, its newest orders first.
    const orders = executor
      .select({
        supplierId: s.supplierId,
        gap: sql<
          string | null
        >`(extract(epoch FROM ${s.createdAt} - lag(${s.createdAt}) OVER (PARTITION BY ${s.supplierId} ORDER BY ${s.createdAt}, ${s.id})) / 86400)::numeric(14, 4)::text`.as(
          'gap',
        ),
        rank: sql<number>`row_number() OVER (PARTITION BY ${s.supplierId} ORDER BY ${s.createdAt} DESC, ${s.id} DESC)`.as(
          'rank',
        ),
      })
      .from(s)
      .where(only)
      .as('orders');
    const gapRows = await executor
      .select({ supplierId: orders.supplierId, gap: orders.gap })
      .from(orders)
      .where(sql`${orders.rank} < ${CYCLE_ORDERS} AND ${orders.gap} IS NOT NULL`);
    const gaps = new Map<number, Decimal[]>();
    for (const row of gapRows) {
      if (row.gap === null) continue;
      const list = gaps.get(row.supplierId) ?? [];
      list.push(new Decimal(row.gap));
      gaps.set(row.supplierId, list);
    }

    for (const supplierId of new Set([...samples.keys(), ...gaps.keys()])) {
      result.set(
        supplierId,
        leadOfSamples(samples.get(supplierId) ?? [], gaps.get(supplierId) ?? []),
      );
    }
    return result;
  }
}
