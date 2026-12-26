import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { businessDayOf, onBusinessDays } from '../../../common/db/days';
import { type STOCKTAKE_STATUSES, stocktakes } from '../schema';

export interface BegunStockCount {
  id: number;
  number: string | null;
  warehouseId: number;
  /** The Ulaanbaatar day it began. */
  day: string;
  status: (typeof STOCKTAKE_STATUSES)[number];
}

/** The product counts as other modules ask for them: which began where, and are they approved. */
@Injectable()
export class StockCountsReaderService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** The counts begun in those warehouses on those days, a cancelled one aside. */
  async begun(
    warehouseIds: readonly number[],
    range: { from: string; to: string },
  ): Promise<BegunStockCount[]> {
    if (warehouseIds.length === 0 || range.from > range.to) return [];
    return this.db
      .select({
        id: stocktakes.id,
        number: stocktakes.number,
        warehouseId: stocktakes.warehouseId,
        day: businessDayOf(stocktakes.startedAt),
        status: stocktakes.status,
      })
      .from(stocktakes)
      .where(
        and(
          eq(stocktakes.kind, 'PRODUCT'),
          ne(stocktakes.status, 'CANCELLED'),
          inArray(stocktakes.warehouseId, [...warehouseIds]),
          onBusinessDays(stocktakes.startedAt, range),
        ),
      )
      .orderBy(asc(stocktakes.id));
  }
}
