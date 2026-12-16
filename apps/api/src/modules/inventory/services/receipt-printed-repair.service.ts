import { Injectable } from '@nestjs/common';
import type { Decimal } from '@tugeel/shared/money';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../../../common/db/db.types';
import { type Actor, AuditService } from '../../identity';
import type { SupplierReceiptPricingFacts } from '../hooks';
import { goodsReceiptLines, goodsReceiptRevisions, goodsReceipts } from '../schema';

type LineRow = typeof goodsReceiptLines.$inferSelect;

/** One edited receipt as the repair leaves it, ready for the pricing hook's REVISED phase. */
export interface RevisedReceiptRepair {
  facts: SupplierReceiptPricingFacts;
  /** The lines whose printed supplier reference was replaced by the line's own price. */
  fixedLines: { lineId: number; productId: number }[];
  /** Products left alone: a line without a price, or a bonus line. */
  leftProductIds: number[];
  /** Stale lines of a costed receipt, whose printed reference the database keeps frozen. */
  frozenLines: { lineId: number; productId: number }[];
}

/**
 * The one-time repair of receipts edited before ADR-0363 (`pricing/cli/repair-revised-receipts`).
 * An edit then copied the replaced line's printed supplier reference onto the new line, so a line
 * whose price was corrected kept the wrong reference. For every POSTED receipt that has an edit,
 * each live, arrived, priced line whose reference no longer says its own price per base unit gets
 * its reference from that price, as `ReceiptsService.revise` does now. Only on a receipt that is
 * not costed yet: after the first costing the reference is frozen (`receipt_printed_price_guard`)
 * and such a line is reported instead; with `costedByOwnPrice` its own price still goes to pricing,
 * while the line itself stays as it is. Moves no stock, cost or payable.
 */
@Injectable()
export class ReceiptPrintedRepairService {
  constructor(private readonly audit: AuditService) {}

  async repairInTx(
    tx: Tx,
    actor: Actor,
    filter: { receiptNumbers?: readonly string[]; costedByOwnPrice?: boolean } = {},
  ): Promise<RevisedReceiptRepair[]> {
    const headers = await tx
      .select()
      .from(goodsReceipts)
      .where(
        and(
          eq(goodsReceipts.status, 'POSTED'),
          sql`EXISTS (SELECT 1 FROM ${goodsReceiptRevisions} WHERE ${goodsReceiptRevisions.receiptId} = ${goodsReceipts.id})`,
          filter.receiptNumbers && filter.receiptNumbers.length > 0
            ? inArray(goodsReceipts.number, [...filter.receiptNumbers])
            : undefined,
        ),
      )
      .orderBy(goodsReceipts.id)
      .for('update');
    const repairs: RevisedReceiptRepair[] = [];
    for (const header of headers) {
      if (header.number === null || header.postedAt === null) continue;
      const lines = (
        await tx
          .select()
          .from(goodsReceiptLines)
          .where(
            and(eq(goodsReceiptLines.receiptId, header.id), isNull(goodsReceiptLines.supersededAt)),
          )
          .orderBy(goodsReceiptLines.id)
      ).filter((line) => line.qtyBase.gt(0));
      const left = new Set(
        lines.filter((line) => line.freeGoods || ownBasis(line) === null).map((l) => l.productId),
      );
      const fixedLines: RevisedReceiptRepair['fixedLines'] = [];
      const frozenLines: RevisedReceiptRepair['frozenLines'] = [];
      const standing: SupplierReceiptPricingFacts['lines'][number][] = [];
      const before: unknown[] = [];
      const after: unknown[] = [];
      for (const line of lines) {
        if (left.has(line.productId)) continue;
        const own = ownBasis(line);
        if (own === null) continue;
        let basis =
          line.printedUnitPrice !== null && line.printedPriceFactor !== null
            ? { amount: line.printedUnitPrice, qtyBase: line.printedPriceFactor }
            : null;
        const stale =
          basis === null || !basis.amount.times(own.qtyBase).eq(own.amount.times(basis.qtyBase));
        if (stale && header.costingVersion === 0) {
          await tx
            .update(goodsReceiptLines)
            .set({ printedUnitPrice: own.amount, printedPriceFactor: own.qtyBase })
            .where(eq(goodsReceiptLines.id, line.id));
          before.push({
            lineId: line.id,
            printedUnitPrice: line.printedUnitPrice,
            printedPriceFactor: line.printedPriceFactor,
          });
          after.push({
            lineId: line.id,
            printedUnitPrice: own.amount,
            printedPriceFactor: own.qtyBase,
          });
          fixedLines.push({ lineId: line.id, productId: line.productId });
          basis = own;
        } else if (stale) {
          frozenLines.push({ lineId: line.id, productId: line.productId });
          // Without a reference of its own the line's price is the reference, as in the receipt.
          basis = filter.costedByOwnPrice ? own : (basis ?? own);
        }
        if (basis === null) continue;
        standing.push({
          receiptLineId: line.id,
          productId: line.productId,
          qtyBase: line.qtyBase,
          printedUnitPriceBase: basis.amount.div(basis.qtyBase),
          printedPriceAmount: basis.amount,
          printedPriceQtyBase: basis.qtyBase,
        });
      }
      if (fixedLines.length > 0) {
        await this.audit.record(tx, actor, {
          action: 'REPAIR',
          entity: 'goods_receipts',
          entityId: header.id,
          before: { lines: before },
          after: { lines: after, reason: 'ADR-0363 printed references of an edited receipt' },
        });
      }
      repairs.push({
        facts: {
          receiptId: header.id,
          receiptNumber: header.number,
          supplierId: header.supplierId,
          postedAt: header.postedAt,
          phase: 'REVISED',
          lines: standing,
        },
        fixedLines,
        leftProductIds: [...left].sort((a, b) => a - b),
        frozenLines,
      });
    }
    return repairs;
  }
}

/** The line's own price as a printed reference: the unit price over the unit's factor. */
function ownBasis(
  line: Pick<LineRow, 'docUnitPrice' | 'docAmount' | 'factorSnapshot' | 'qtyBase'>,
): { amount: Decimal; qtyBase: Decimal } | null {
  if (line.docUnitPrice !== null)
    return { amount: line.docUnitPrice, qtyBase: line.factorSnapshot };
  if (line.docAmount !== null && line.qtyBase.gt(0))
    return { amount: line.docAmount, qtyBase: line.qtyBase };
  return null;
}
