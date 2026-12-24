import { Inject, Injectable } from '@nestjs/common';
import { and, countDistinct, eq, isNotNull, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { businessDayOf, onBusinessDays } from '../../../common/db/days';
import {
  goodsReceiptRevisions,
  goodsReceipts,
  storeReceivingLineCorrections,
  storeReceivingLines,
  storeReceivings,
} from '../schema';

/** The lines a seller entered that the organiser matched on one day. */
export interface SellerDayLines {
  userId: number;
  /** The Ulaanbaatar day the receiving was matched. */
  day: string;
  lines: number;
  /** Of them, those whose quantity or price was corrected, and those deleted as the seller's error. */
  wrong: number;
}

/** A product of a posted receipt somebody edited later. */
export interface EditedReceiptProduct {
  /** Who booked the receipt, not who edited it. */
  userId: number;
  receiptId: number;
  productSku: string;
  /** The day of the edit; the first one when the product was edited more than once. */
  day: string;
}

interface Range {
  from: string;
  to: string;
}

const int = (value: string): number => Number.parseInt(value, 10);

/**
 * What the KPI measures read from the goods received (ADR-0392): how much of the sellers' entry the
 * floor organiser had to correct, and what of a booked receipt was edited afterwards.
 */
@Injectable()
export class ReceivingFiguresService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * A line the organiser changed counts once, however often it was changed. A deleted line counts
   * only when its reason says the seller erred, and then among all the lines too.
   */
  async sellerLines(range: Range): Promise<SellerDayLines[]> {
    if (range.from > range.to) return [];
    const day = businessDayOf(storeReceivings.approvedAt);
    const matched = and(
      eq(storeReceivings.status, 'APPROVED'),
      onBusinessDays(storeReceivings.approvedAt, range),
    );
    const [kept, deleted] = await Promise.all([
      this.db
        .select({
          userId: storeReceivingLines.enteredBy,
          day,
          lines: sql<string>`count(*)`,
          wrong: sql<string>`count(*) FILTER (WHERE ${storeReceivingLines.correctionCount} > 0)`,
        })
        .from(storeReceivingLines)
        .innerJoin(storeReceivings, eq(storeReceivings.id, storeReceivingLines.receivingId))
        .where(and(matched, isNotNull(storeReceivingLines.enteredBy)))
        .groupBy(storeReceivingLines.enteredBy, day),
      this.db
        .select({
          userId: storeReceivingLineCorrections.enteredBy,
          day,
          lines: countDistinct(storeReceivingLineCorrections.lineId),
        })
        .from(storeReceivingLineCorrections)
        .innerJoin(
          storeReceivings,
          eq(storeReceivings.id, storeReceivingLineCorrections.receivingId),
        )
        .where(
          and(
            matched,
            isNotNull(storeReceivingLineCorrections.enteredBy),
            eq(storeReceivingLineCorrections.deleteReason, 'SELLER_ERROR'),
          ),
        )
        .groupBy(storeReceivingLineCorrections.enteredBy, day),
    ]);
    const days = new Map<string, SellerDayLines>();
    const add = (userId: number | null, date: string, lines: number, wrong: number) => {
      if (userId === null) return;
      const key = `${userId}:${date}`;
      const entry = days.get(key) ?? { userId, day: date, lines: 0, wrong: 0 };
      entry.lines += lines;
      entry.wrong += wrong;
      days.set(key, entry);
    };
    for (const row of kept) add(row.userId, row.day, int(row.lines), int(row.wrong));
    for (const row of deleted) add(row.userId, row.day, row.lines, row.lines);
    return [...days.values()];
  }

  /**
   * The products edited on booked receipts, one row per receipt and product. A changed note or
   * delivery-note date is text, not a product, and is left out; so is a line that only moved to
   * another warehouse.
   */
  async receiptEdits(range: Range): Promise<EditedReceiptProduct[]> {
    if (range.from > range.to) return [];
    const edited = sql<string>`change ->> 'productSku'`;
    const rows = await this.db
      .select({
        userId: goodsReceipts.postedBy,
        receiptId: goodsReceipts.id,
        productSku: edited,
        day: sql<string>`min(${businessDayOf(goodsReceiptRevisions.createdAt)})`,
      })
      .from(goodsReceiptRevisions)
      .innerJoin(goodsReceipts, eq(goodsReceipts.id, goodsReceiptRevisions.receiptId))
      .innerJoin(sql`jsonb_array_elements(${goodsReceiptRevisions.changes}) AS change`, sql`true`)
      .where(
        and(
          isNotNull(goodsReceipts.postedBy),
          onBusinessDays(goodsReceiptRevisions.createdAt, range),
          sql`change ->> 'kind' IN ('ADDED', 'REMOVED', 'CHANGED')`,
          // Goods that only changed their warehouse are no mistake of the person who booked them.
          sql`NOT (change ->> 'warehouseNameBefore' IS NOT NULL
            AND change ->> 'qtyBefore' IS NOT DISTINCT FROM change ->> 'qtyAfter'
            AND change ->> 'priceBefore' IS NOT DISTINCT FROM change ->> 'priceAfter')`,
        ),
      )
      .groupBy(goodsReceipts.postedBy, goodsReceipts.id, edited);
    return rows.flatMap((row) => (row.userId === null ? [] : [{ ...row, userId: row.userId }]));
  }
}
