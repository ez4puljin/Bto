import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { and, inArray, isNotNull, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { purchaseOrderSuppliers } from '../schema';

/** The delivery days of a supplier without history (ADR-0257's constant, ADR-0259). */
export const DEFAULT_LEAD_DAYS = 5;
/** The completed deliveries a supplier's lead time is learned from, newest first (ADR-0259). */
export const LEAD_SAMPLES = 5;

/** A supplier's delivery days and how many deliveries said so (0: the default). */
export interface SupplierLead {
  days: number;
  samples: number;
}

export const DEFAULT_LEAD: SupplierLead = { days: DEFAULT_LEAD_DAYS, samples: 0 };

/**
 * The days of a supplier's deliveries (ADR-0259): the median of the elapsed days, rounded up, at
 * least 1; the default without any.
 */
export function leadOfSamples(days: readonly Decimal[]): SupplierLead {
  if (days.length === 0) return DEFAULT_LEAD;
  const sorted = [...days].sort((a, b) => a.comparedTo(b));
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1
      ? (sorted[middle] ?? new Decimal(0))
      : (sorted[middle - 1] ?? new Decimal(0)).plus(sorted[middle] ?? 0).div(2);
  const whole = median.ceil().toNumber();
  return { days: Math.max(1, whole), samples: sorted.length };
}

/**
 * Each supplier's real lead time (ADR-0259): the days between the order supplier reaching
 * «Илгээсэн» and «Ирсэн» over its last `LEAD_SAMPLES` completed deliveries (still at or past
 * «Ирсэн»), whatever the order's archive. One statement over this module's table.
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
    const ranked = executor
      .select({
        supplierId: s.supplierId,
        days: sql<string>`(extract(epoch FROM ${s.arrivedAt} - ${s.sentAt}) / 86400)::numeric(14, 4)::text`.as(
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
          isNotNull(s.sentAt),
          sql`${s.arrivedAt} >= ${s.sentAt}`,
          inArray(s.status, ['ARRIVED', 'ACCOUNTING', 'RECEIVED']),
          supplierIds === undefined ? undefined : inArray(s.supplierId, [...supplierIds]),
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
    for (const [supplierId, days] of samples) result.set(supplierId, leadOfSamples(days));
    return result;
  }
}
