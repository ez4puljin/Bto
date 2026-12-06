import { Inject, Injectable } from '@nestjs/common';
import { BUSINESS_TZ } from '@tugeel/shared/time';
import { and, desc, inArray, lt, type SQL, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { basePriceEvents } from '../schema';

export const PRICE_CHANGE_CAUSES = [
  'RECEIPT',
  'NEW_PRODUCT',
  'RULE_CHANGE',
  'ERKHET',
  'MANUAL',
] as const;
export type PriceChangeCause = (typeof PRICE_CHANGE_CAUSES)[number];
export const MAX_PRICE_CHANGES_PAGE = 500;

export interface PriceChange {
  /** The stable id of the change: `base_price_events.id`. */
  eventId: number;
  productId: number;
  kind: 'RECEIPT' | 'MANUAL';
  cause: PriceChangeCause;
  /** Whole MNT per base unit; null: the product had no price before. */
  oldBasePrice: string | null;
  newBasePrice: string | null;
  /** The business day the price took force. */
  validFrom: string;
  createdAt: string;
  createdBy: number | null;
  receiptId: number | null;
  receiptNumber: string | null;
  supplierId: number | null;
}

export interface PriceChangesQuery {
  /** Ulaanbaatar business days of the change's moment, both included. */
  dateFrom?: string;
  dateTo?: string;
  productIds?: readonly number[];
  /** The last `eventId` of the page before. */
  cursor?: number | null;
  limit?: number;
}

/**
 * The one list of price changes (ADR-0287 #5): every real change of a product's base selling
 * price, automatic or by a person, newest first. It reads `base_price_events` (ADR-0246), which
 * every writer of a warehouse price feeds; a receipt that wrote no price and a write that left
 * the price as it was are not changes.
 */
@Injectable()
export class PriceChangesService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async list(
    query: PriceChangesQuery = {},
    executor: Db | Tx = this.db,
  ): Promise<{ data: PriceChange[]; nextCursor: number | null }> {
    const limit = Math.min(Math.max(query.limit ?? 100, 1), MAX_PRICE_CHANGES_PAGE);
    const day = sql`(${basePriceEvents.createdAt} AT TIME ZONE ${BUSINESS_TZ})::date`;
    const where: SQL[] = [
      sql`${basePriceEvents.kind} <> 'SKIPPED'`,
      sql`${basePriceEvents.oldBasePrice} IS DISTINCT FROM ${basePriceEvents.newBasePrice}`,
    ];
    if (query.dateFrom) where.push(sql`${day} >= ${query.dateFrom}::date`);
    if (query.dateTo) where.push(sql`${day} <= ${query.dateTo}::date`);
    if (query.productIds) {
      if (query.productIds.length === 0) return { data: [], nextCursor: null };
      where.push(inArray(basePriceEvents.productId, [...new Set(query.productIds)]));
    }
    if (query.cursor != null) where.push(lt(basePriceEvents.id, query.cursor));
    const rows = await executor
      .select()
      .from(basePriceEvents)
      .where(and(...where))
      .orderBy(desc(basePriceEvents.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    return {
      data: page.map((row) => ({
        eventId: row.id,
        productId: row.productId,
        kind: row.kind === 'RECEIPT' ? 'RECEIPT' : 'MANUAL',
        cause: causeOf(row),
        oldBasePrice: row.oldBasePrice?.toFixed(0) ?? null,
        newBasePrice: row.newBasePrice?.toFixed(0) ?? null,
        validFrom: row.validFrom,
        createdAt: row.createdAt.toISOString(),
        createdBy: row.createdBy,
        receiptId: row.receiptId,
        receiptNumber: row.receiptNumber,
        supplierId: supplierOf(row.ruleSnapshot),
      })),
      nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
    };
  }
}

/** The reason of a price written at registration while ADR-0287 #3 stood (withdrawn 2026-12-06); old events keep it. */
export const REGISTRATION_REASON = 'REGISTRATION';
/** The reason of a price worked out again after the supplier's lines changed (ADR-0287 #6). */
export const RULE_CHANGE_REASON = 'RULE_CHANGE';

function causeOf(row: typeof basePriceEvents.$inferSelect): PriceChangeCause {
  if (row.kind === 'RECEIPT') return row.oldBasePrice === null ? 'NEW_PRODUCT' : 'RECEIPT';
  if (row.reason === REGISTRATION_REASON) return 'NEW_PRODUCT';
  if (row.reason === RULE_CHANGE_REASON) return 'RULE_CHANGE';
  // A job's write has no user: the nightly Erkhet sync is the only job that prices (ADR-0277).
  return row.createdBy === null ? 'ERKHET' : 'MANUAL';
}

function supplierOf(snapshot: unknown): number | null {
  if (snapshot === null || typeof snapshot !== 'object') return null;
  const id = (snapshot as { supplierId?: unknown }).supplierId;
  return typeof id === 'number' ? id : null;
}
