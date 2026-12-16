import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { CatalogService } from '../../catalog';
import type { Actor } from '../../identity';
import { ReceiptPrintedRepairService } from '../../inventory';
import { basePriceEvents } from '../schema';
import { SupplierPricingService } from './supplier-pricing.service';

export type RevisedReceiptRepairOutcome =
  /** A new event replaced the receipt's earlier one: the review shows the corrected price. */
  | 'REPRICED'
  /** The receipt had no event for the product (a line an edit added): it has one now. */
  | 'ADDED'
  /** Only the line's printed reference was corrected; pricing had nothing to write. */
  | 'LINE_ONLY'
  /** A line without a price, or a bonus line: nothing was touched. */
  | 'LEFT';

export interface RevisedReceiptRepairRow {
  receiptNumber: string;
  productId: number;
  sku: string;
  name: string;
  outcome: RevisedReceiptRepairOutcome;
  /** The supplier price per base unit on the receipt's last event before; null: none. */
  priceBefore: string | null;
  /** The supplier price per base unit on the product's new event; null: no new event. */
  priceAfter: string | null;
  /** RECEIPT: the sale price changed too; SKIPPED: it waits in the review. */
  eventKind: 'RECEIPT' | 'SKIPPED' | null;
  linesFixed: number;
  linesFrozen: number;
}

export interface RevisedReceiptRepairResult {
  applied: boolean;
  receipts: number;
  rows: RevisedReceiptRepairRow[];
}

/** Ends a dry run's transaction with what it would have done. */
class DryRun extends Error {
  constructor(readonly outcome: RevisedReceiptRepairResult) {
    super('dry run');
  }
}

/**
 * The one-time repair of receipts edited before ADR-0363: inventory corrects the stale printed
 * references of their lines, then every such receipt's products go through the pricing hook's
 * REVISED phase, exactly as an edit does now. So the same rules hold: only while the receipt is
 * still the product's latest, nobody set the price since and the supplier price really differs
 * from the receipt's last event. One transaction; a dry run rolls it back and reports the same
 * rows. Running it again finds nothing to do.
 */
@Injectable()
export class RevisedReceiptRepairService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly catalog: CatalogService,
    private readonly printed: ReceiptPrintedRepairService,
    private readonly pricing: SupplierPricingService,
  ) {}

  async run(
    actor: Actor,
    options: {
      dryRun: boolean;
      receiptNumbers?: readonly string[];
      /** Price a costed receipt's stale lines by their own price; only for receipts named. */
      costedByOwnPrice?: boolean;
    },
  ): Promise<RevisedReceiptRepairResult> {
    if (options.costedByOwnPrice && !options.receiptNumbers?.length) {
      throw new Error('costed receipts are repaired only by number');
    }
    try {
      return await inTransaction(this.db, async (tx) => {
        const repairs = await this.printed.repairInTx(tx, actor, {
          ...(options.receiptNumbers ? { receiptNumbers: options.receiptNumbers } : {}),
          costedByOwnPrice: options.costedByOwnPrice ?? false,
        });
        const rows: RevisedReceiptRepairRow[] = [];
        for (const repair of repairs) {
          const { facts } = repair;
          const productIds = [...new Set(facts.lines.map((line) => line.productId))].sort(
            (a, b) => a - b,
          );
          const before = await this.latestInTx(tx, facts.receiptId, productIds);
          if (facts.lines.length > 0) await this.pricing.applyInTx(tx, actor, facts);
          const after = await this.latestInTx(tx, facts.receiptId, productIds);
          const products = new Map(
            (await this.catalog.getMany([...productIds, ...repair.leftProductIds], tx)).map(
              (product) => [product.id, product],
            ),
          );
          const row = (
            productId: number,
            rest: Pick<
              RevisedReceiptRepairRow,
              'outcome' | 'priceBefore' | 'priceAfter' | 'eventKind'
            >,
          ): RevisedReceiptRepairRow => ({
            receiptNumber: facts.receiptNumber,
            productId,
            sku: products.get(productId)?.sku ?? '',
            name: products.get(productId)?.name ?? '',
            linesFixed: repair.fixedLines.filter((line) => line.productId === productId).length,
            linesFrozen: repair.frozenLines.filter((line) => line.productId === productId).length,
            ...rest,
          });
          for (const productId of productIds) {
            const was = before.get(productId);
            const now = after.get(productId);
            const written = now !== undefined && now.id !== was?.id;
            const fixed = repair.fixedLines.some((line) => line.productId === productId);
            const frozen = repair.frozenLines.some((line) => line.productId === productId);
            if (!written && !fixed && !frozen) continue;
            rows.push(
              row(productId, {
                outcome: written ? (was ? 'REPRICED' : 'ADDED') : 'LINE_ONLY',
                priceBefore: was?.printedUnitPriceBase ?? null,
                priceAfter: written ? now.printedUnitPriceBase : null,
                eventKind: written && now.kind !== 'MANUAL' ? now.kind : null,
              }),
            );
          }
          for (const productId of repair.leftProductIds) {
            rows.push(
              row(productId, {
                outcome: 'LEFT',
                priceBefore: null,
                priceAfter: null,
                eventKind: null,
              }),
            );
          }
        }
        const outcome: RevisedReceiptRepairResult = {
          applied: !options.dryRun,
          receipts: repairs.length,
          rows,
        };
        if (options.dryRun) throw new DryRun(outcome);
        return outcome;
      });
    } catch (error) {
      if (error instanceof DryRun) return error.outcome;
      throw error;
    }
  }

  /** Each product's newest event of the receipt. */
  private async latestInTx(
    tx: Tx,
    receiptId: number,
    productIds: readonly number[],
  ): Promise<Map<number, typeof basePriceEvents.$inferSelect>> {
    const found = new Map<number, typeof basePriceEvents.$inferSelect>();
    if (productIds.length === 0) return found;
    const rows = await tx
      .select({ event: basePriceEvents })
      .from(basePriceEvents)
      .where(
        and(
          eq(basePriceEvents.receiptId, receiptId),
          inArray(basePriceEvents.productId, [...productIds]),
        ),
      )
      .orderBy(desc(basePriceEvents.id));
    for (const { event } of rows)
      if (!found.has(event.productId)) found.set(event.productId, event);
    return found;
  }
}

/** The rows as the command prints them. */
export function describeRevisedReceiptRepair(result: RevisedReceiptRepairResult): string[] {
  const price = (value: string | null) =>
    value === null ? '-' : value.replace(/(\.\d{2})\d+$/, '$1');
  const lines = result.rows.map((row) =>
    [
      row.receiptNumber,
      row.sku,
      row.outcome,
      `${price(row.priceBefore)} -> ${price(row.priceAfter)}`,
      row.eventKind === 'RECEIPT' ? 'SALE PRICE CHANGED' : '',
      row.linesFixed > 0 ? `lines fixed ${row.linesFixed}` : '',
      row.linesFrozen > 0 ? `lines frozen (costed) ${row.linesFrozen}` : '',
      row.name,
    ]
      .filter((part) => part !== '')
      .join('  '),
  );
  const count = (outcome: RevisedReceiptRepairOutcome) =>
    result.rows.filter((row) => row.outcome === outcome).length;
  return [
    ...lines,
    `edited receipts read: ${result.receipts}; repriced ${count('REPRICED')}, added ${count('ADDED')}, line only ${count('LINE_ONLY')}, left ${count('LEFT')}; sale prices changed ${result.rows.filter((row) => row.eventKind === 'RECEIPT').length}`,
    result.applied
      ? 'Written.'
      : 'Dry run: nothing was written. Run again with --apply to write it.',
  ];
}
