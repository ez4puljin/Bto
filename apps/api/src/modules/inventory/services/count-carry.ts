import { Decimal } from '@tugeel/shared/money';
import { and, asc, eq, gt, gte, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';
import type { Tx } from '../../../common/db/db.types';
import { AppError } from '../../../common/errors/app-error';
import type { Actor, AuditService } from '../../identity';
import { stockCountLines, stocktakes } from '../schema';

/**
 * A count of a day posts on that day (ADR-0407), so the closing balance of every later day moves
 * with it. The open counts of the same warehouse compared with that day or a later one follow at
 * once: what they expect of a product already counted changes by what was posted. One that is
 * already posted for a later day corrected the same stock from the balance without this count, so posting this one
 * after it would take the difference twice: refused, naming the later count.
 */
export async function carryIntoLaterCounts(
  tx: Tx,
  actor: Actor,
  audit: AuditService,
  count: { id: number; warehouseId: number; balanceDate: string | null },
  number: string,
  deltas: ReadonlyMap<number, Decimal>,
): Promise<void> {
  const productIds = [...deltas].filter(([, qty]) => !qty.isZero()).map(([id]) => id);
  if (count.balanceDate === null || productIds.length === 0) return;
  const later = await tx
    .select({
      id: stocktakes.id,
      number: stocktakes.number,
      status: stocktakes.status,
      balanceDate: stocktakes.balanceDate,
    })
    .from(stocktakes)
    .where(
      and(
        eq(stocktakes.kind, 'PRODUCT'),
        eq(stocktakes.warehouseId, count.warehouseId),
        ne(stocktakes.id, count.id),
        or(
          and(
            gte(stocktakes.balanceDate, count.balanceDate),
            inArray(stocktakes.status, ['COUNTING', 'REVIEW']),
          ),
          // One of the same day is inside the balance this count was compared with.
          and(gt(stocktakes.balanceDate, count.balanceDate), eq(stocktakes.status, 'APPROVED')),
        ),
      ),
    )
    .orderBy(asc(stocktakes.id))
    .for('update');
  for (const other of later) {
    const lines = await tx
      .select()
      .from(stockCountLines)
      .where(
        and(
          eq(stockCountLines.stocktakeId, other.id),
          inArray(stockCountLines.productId, productIds),
          // An uncounted product an approval left alone was compared with nothing.
          other.status === 'APPROVED'
            ? isNotNull(stockCountLines.differenceQty)
            : isNotNull(stockCountLines.expectedQty),
        ),
      )
      .orderBy(asc(stockCountLines.productId))
      .for('update');
    if (lines.length === 0) continue;
    if (other.status === 'APPROVED') {
      throw new AppError(
        'COUNT_LATER_POSTED',
        `stock count ${other.id} of ${other.balanceDate} is already posted`,
        { number: other.number, date: other.balanceDate },
      );
    }
    for (const line of lines) {
      const delta = deltas.get(line.productId);
      if (!delta || line.expectedQty === null) continue;
      await tx
        .update(stockCountLines)
        .set({ expectedQty: line.expectedQty.plus(delta), updatedAt: sql`now()` })
        .where(eq(stockCountLines.id, line.id));
    }
    await audit.record(tx, actor, {
      action: 'UPDATE',
      entity: 'stocktakes',
      entityId: other.id,
      after: { earlierCount: number, products: lines.length },
    });
  }
}
