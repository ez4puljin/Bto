import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import {
  PRICE_REVIEW_REASONS,
  type PriceReviewOutcome,
  type PriceReviewReason,
  type ReceiptPriceStatus,
} from '@tugeel/shared/pricing';
import { businessDate } from '@tugeel/shared/time';
import { and, desc, eq, inArray, isNull, lt, not, type SQL, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid } from '../../../common/errors/app-error';
import { CatalogService, UnitConversionService } from '../../catalog';
import { actorUserId, type AuthContext, AuditService, UserNamesService } from '../../identity';
import { awaitsPriceCheck, ReceiptPriceQueryService } from '../../inventory';
import { SuppliersService } from '../../partners';
import { basePriceEvents, basePriceStates, priceReviews } from '../schema';
import { ProductPricesService } from './product-prices.service';
import { LATER_RECEIPT_REASON, SupplierPricingService } from './supplier-pricing.service';

const COSTS = 'inventory.costs.manage';
const MAX_PAGE = 200;
/** Most reviews answered «keep» in one call. */
export const MAX_PRICE_REVIEW_BATCH = 200;

export interface PriceReviewItem {
  eventId: number;
  productId: number;
  sku: string;
  name: string;
  baseUomName: string;
  reason: PriceReviewReason;
  receiptId: number | null;
  receiptNumber: string | null;
  /** The receipt's day, where its goods went and who took them in; empty without a receipt. */
  receiptDate: string | null;
  receiptWarehouses: string[];
  receivers: string[];
  supplierId: number | null;
  supplierName: string | null;
  createdAt: Date;
  /** Today's warehouse price per base unit; null: none. */
  currentPrice: Decimal | null;
  /** The price the supplier's rule would make (a decrease); null without a rule. */
  proposedPrice: Decimal | null;
  /** What the supplier charged per base unit, VAT included; only for cost holders. */
  purchasePrice: string | null;
}

export interface ReceiptPriceReview {
  productId: number;
  status: ReceiptPriceStatus;
  /** REVIEWED: who answered and when. */
  reviewedBy: string | null;
  reviewedAt: Date | null;
  /** Another status: who last answered an earlier price of this receipt, and when. */
  previousBy: string | null;
  previousAt: Date | null;
}

/** One matched note of a receiving day: how many of its prices are reviewed and wait. */
export interface ReceivingPriceReview {
  batchId: number;
  receivingId: number;
  receiptId: number;
  /** False: the accountant has not checked the receipt's prices yet, so nothing waits. */
  checked: boolean;
  reviewed: number;
  waiting: number;
  /** The newest reviewer first. */
  reviewedByNames: string[];
  lastReviewedAt: Date | null;
}

export interface PriceReviewAnswer {
  action: PriceReviewOutcome;
  /** For SET: whole MNT per base unit. */
  price?: string;
  /** For SET: the price profile the person chose with the price (owner 2026-12-17). */
  profileId?: number;
}

/**
 * «Үнэ хянах» (ADR-0307): receipt prices that wait for a person instead of changing by themselves
 * — a price the supplier's rule would lower, and a product its supplier has no rule for. An event
 * waits while it is its product's latest price event and has no answer; a later receipt or a
 * manual price replaces it. Nothing waits before the accountant has checked the receipt's prices
 * (ADR-0384). The answer takes the proposal, keeps today's price or sets another.
 */
@Injectable()
export class PriceReviewsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly catalog: CatalogService,
    private readonly units: UnitConversionService,
    private readonly suppliers: SuppliersService,
    private readonly prices: ProductPricesService,
    private readonly pricing: SupplierPricingService,
    private readonly audit: AuditService,
    private readonly userNames: UserNamesService,
    private readonly receipts: ReceiptPriceQueryService,
  ) {}

  private pendingWhere(reason?: PriceReviewReason): SQL | undefined {
    return and(
      eq(basePriceEvents.kind, 'SKIPPED'),
      inArray(basePriceEvents.reason, reason ? [reason] : [...PRICE_REVIEW_REASONS]),
      isNull(priceReviews.eventId),
      // Receipts posted before ADR-0384 wrote their events before the accountant's price check.
      not(awaitsPriceCheck(basePriceEvents.receiptId)),
    );
  }

  async count(): Promise<{ total: number; decreases: number; noRule: number; repriced: number }> {
    const [row] = await this.db
      .select({
        total: sql<number>`count(*)::int`,
        decreases: sql<number>`count(*) FILTER (WHERE ${basePriceEvents.reason} = 'PRICE_DECREASE')::int`,
        repriced: sql<number>`count(*) FILTER (WHERE ${basePriceEvents.reason} = 'RECEIPT_REPRICED')::int`,
      })
      .from(basePriceEvents)
      .innerJoin(basePriceStates, eq(basePriceStates.lastEventId, basePriceEvents.id))
      .leftJoin(priceReviews, eq(priceReviews.eventId, basePriceEvents.id))
      .where(this.pendingWhere());
    const total = row?.total ?? 0;
    const decreases = row?.decreases ?? 0;
    const repriced = row?.repriced ?? 0;
    return { total, decreases, noRule: total - decreases - repriced, repriced };
  }

  /**
   * Where each product's price of one receipt stands (ADR-0368), for the receipt's own page: the
   * receipt's latest event of the product and its answer. A price changed after an answer waits
   * again, with the earlier answer beside it. Products whose price asks nothing of a person (none
   * printed, taken off the receipt) are absent, and all are until the accountant has checked the
   * receipt's prices (ADR-0384). Holds no price.
   */
  async ofReceipt(receiptId: number): Promise<ReceiptPriceReview[]> {
    if (await this.receipts.awaitsPriceCheck(receiptId)) return [];
    return (await this.ofReceipts([receiptId])).get(receiptId) ?? [];
  }

  /**
   * How far the price review of each matched note of the store's receiving days is (ADR-0403), for
   * the days' own pages, closed ones too. Holds no price.
   */
  async ofReceivingDays(batchIds: readonly number[]): Promise<ReceivingPriceReview[]> {
    const notes = await this.receipts.receiptsOfDays(batchIds);
    const reviews = await this.ofReceipts(
      notes.flatMap((note) => (note.checked ? [note.receiptId] : [])),
    );
    return notes.map((note) => {
      const lines = reviews.get(note.receiptId) ?? [];
      const answers = lines
        .flatMap((line) => {
          const at = line.reviewedAt ?? line.previousAt;
          return at === null ? [] : [{ at, by: line.reviewedBy ?? line.previousBy }];
        })
        .sort((a, b) => b.at.getTime() - a.at.getTime());
      return {
        ...note,
        reviewed: lines.filter((line) => line.status === 'REVIEWED').length,
        waiting: lines.filter((line) => line.status === 'WAITING').length,
        reviewedByNames: [...new Set(answers.flatMap(({ by }) => (by === null ? [] : [by])))],
        lastReviewedAt: answers[0]?.at ?? null,
      };
    });
  }

  private async ofReceipts(
    receiptIds: readonly number[],
  ): Promise<Map<number, ReceiptPriceReview[]>> {
    const byReceipt = new Map<number, ReceiptPriceReview[]>();
    if (receiptIds.length === 0) return byReceipt;
    const rows = await this.db
      .select({
        id: basePriceEvents.id,
        receiptId: basePriceEvents.receiptId,
        productId: basePriceEvents.productId,
        kind: basePriceEvents.kind,
        reason: basePriceEvents.reason,
        lastEventId: basePriceStates.lastEventId,
        reviewedBy: priceReviews.reviewedBy,
        reviewedAt: priceReviews.reviewedAt,
      })
      .from(basePriceEvents)
      .leftJoin(basePriceStates, eq(basePriceStates.productId, basePriceEvents.productId))
      .leftJoin(priceReviews, eq(priceReviews.eventId, basePriceEvents.id))
      .where(inArray(basePriceEvents.receiptId, [...new Set(receiptIds)]))
      .orderBy(desc(basePriceEvents.id));
    const names = await this.userNames.namesOf(
      rows.flatMap((row) => (row.reviewedBy === null ? [] : [row.reviewedBy])),
    );
    const nameOf = (id: number | null) => (id === null ? null : (names.get(id) ?? null));
    const byProduct = new Map<string, typeof rows>();
    for (const row of rows) {
      const key = `${row.receiptId}:${row.productId}`;
      const list = byProduct.get(key);
      if (list) list.push(row);
      else byProduct.set(key, [row]);
    }
    for (const events of byProduct.values()) {
      const [latest, ...earlier] = events;
      if (!latest || latest.receiptId === null) continue;
      const asks = PRICE_REVIEW_REASONS.some((reason) => reason === latest.reason);
      const status: ReceiptPriceStatus | null =
        latest.reviewedAt !== null
          ? 'REVIEWED'
          : latest.kind === 'RECEIPT'
            ? 'AUTO'
            : asks && latest.lastEventId === latest.id
              ? 'WAITING'
              : asks || latest.reason === LATER_RECEIPT_REASON
                ? 'REPLACED'
                : null;
      if (status === null) continue;
      const before =
        status === 'REVIEWED' ? undefined : earlier.find((row) => row.reviewedAt !== null);
      const reviews = byReceipt.get(latest.receiptId) ?? [];
      byReceipt.set(latest.receiptId, reviews);
      reviews.push({
        productId: latest.productId,
        status,
        reviewedBy: nameOf(latest.reviewedBy),
        reviewedAt: latest.reviewedAt,
        previousBy: nameOf(before?.reviewedBy ?? null),
        previousAt: before?.reviewedAt ?? null,
      });
    }
    for (const reviews of byReceipt.values()) reviews.sort((a, b) => a.productId - b.productId);
    return byReceipt;
  }

  async list(
    ctx: AuthContext,
    query: { reason?: PriceReviewReason; cursor?: number | null; limit?: number },
  ): Promise<{ data: PriceReviewItem[]; nextCursor: number | null }> {
    const limit = Math.min(Math.max(query.limit ?? 100, 1), MAX_PAGE);
    const rows = await this.db
      .select({ event: basePriceEvents })
      .from(basePriceEvents)
      .innerJoin(basePriceStates, eq(basePriceStates.lastEventId, basePriceEvents.id))
      .leftJoin(priceReviews, eq(priceReviews.eventId, basePriceEvents.id))
      .where(
        and(
          this.pendingWhere(query.reason),
          query.cursor ? lt(basePriceEvents.id, query.cursor) : undefined,
        ),
      )
      .orderBy(desc(basePriceEvents.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit).map((row) => row.event);
    const productIds = [...new Set(page.map((row) => row.productId))];
    const products = new Map(
      (await this.catalog.getMany(productIds)).map((product) => [product.id, product]),
    );
    const baseUnits = await this.units.currentUnits(productIds);
    const current = await this.prices.inForce(productIds, businessDate());
    const supplierIdOf = (snapshot: unknown): number | null => {
      if (snapshot && typeof snapshot === 'object' && 'supplierId' in snapshot) {
        const value = snapshot.supplierId;
        return typeof value === 'number' ? value : null;
      }
      return null;
    };
    const receiptSuppliers = await this.pricing.supplierOfReceipts(
      page.flatMap((row) => (row.receiptId === null ? [] : [row.receiptId])),
    );
    const receiptFacts = await this.receipts.reviewFactsOf(
      page.flatMap((row) => (row.receiptId === null ? [] : [row.receiptId])),
    );
    const people = await this.userNames.namesOf(
      [...receiptFacts.values()].flatMap((facts) => facts.receiverIds),
    );
    const supplierIds = new Set<number>();
    for (const row of page) {
      const id =
        supplierIdOf(row.ruleSnapshot) ??
        (row.receiptId === null ? null : (receiptSuppliers.get(row.receiptId) ?? null));
      if (id !== null) supplierIds.add(id);
    }
    const supplierNames = new Map(
      (await this.suppliers.getMany([...supplierIds])).map((s) => [s.id, s.name]),
    );
    const showCost = ctx.permissions.has(COSTS);
    return {
      data: page.map((row) => {
        const product = products.get(row.productId);
        const supplierId =
          supplierIdOf(row.ruleSnapshot) ??
          (row.receiptId === null ? null : (receiptSuppliers.get(row.receiptId) ?? null));
        const facts = row.receiptId === null ? undefined : receiptFacts.get(row.receiptId);
        return {
          eventId: row.id,
          productId: row.productId,
          sku: product?.sku ?? '',
          name: product?.name ?? '',
          baseUomName: baseUnits.get(row.productId)?.find((unit) => unit.isBase)?.uomName ?? '',
          reason: row.reason as PriceReviewReason,
          receiptId: row.receiptId,
          receiptNumber: row.receiptNumber,
          receiptDate: facts?.effectiveDate ?? null,
          receiptWarehouses: facts?.warehouses ?? [],
          receivers: (facts?.receiverIds ?? []).flatMap((id) => people.get(id) ?? []),
          supplierId,
          supplierName: supplierId === null ? null : (supplierNames.get(supplierId) ?? null),
          createdAt: row.createdAt,
          currentPrice: current.get(row.productId)?.warehousePrice ?? null,
          proposedPrice: row.newBasePrice,
          purchasePrice: showCost ? row.printedUnitPriceBase : null,
        };
      }),
      nextCursor: rows.length > limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /** Answers one waiting price; 409 PRICE_REVIEW_STALE when it no longer waits. */
  async answer(ctx: AuthContext, eventId: number, input: PriceReviewAnswer): Promise<void> {
    const price = input.action === 'SET' ? new Decimal(input.price ?? 'NaN') : null;
    if (
      input.action === 'SET' &&
      (!price || !price.isFinite() || !price.gt(0) || !price.isInteger())
    ) {
      throw invalid('price', 'wholeMnt', 'positive whole MNT');
    }
    await inTransaction(this.db, async (tx) => {
      await this.pricing.lockInTx(tx);
      const event = await this.pendingInTx(tx, eventId);
      let put: Decimal | null = null;
      if (input.action === 'ACCEPTED') {
        if (!event.newBasePrice) {
          throw invalid('action', 'noProposal', 'this product has no proposed price');
        }
        put = event.newBasePrice;
      } else if (input.action === 'SET') {
        put = price;
      }
      if (put) {
        await this.pricing.putReviewedPriceInTx(
          tx,
          ctx,
          event.productId,
          put,
          await this.supplierOfEvent(event),
          input.action === 'SET' ? (input.profileId ?? null) : null,
        );
      }
      await tx.insert(priceReviews).values({
        eventId,
        productId: event.productId,
        outcome: input.action,
        price: put,
        reviewedBy: actorUserId(ctx),
      });
      await this.audit.record(tx, ctx, {
        action: 'REVIEW',
        entity: 'base_price_events',
        entityId: event.productId,
        after: {
          eventId,
          outcome: input.action,
          price: put?.toFixed(0) ?? null,
          ...(input.action === 'SET' ? { profileId: input.profileId } : {}),
        },
      });
    });
  }

  /** «Хэвээр үлдээх» for many at once; those no longer waiting are skipped. */
  async keepMany(ctx: AuthContext, eventIds: readonly number[]): Promise<{ kept: number }> {
    if (eventIds.length === 0 || eventIds.length > MAX_PRICE_REVIEW_BATCH) {
      throw invalid('eventIds', 'size', `1 to ${MAX_PRICE_REVIEW_BATCH} prices`);
    }
    return inTransaction(this.db, async (tx) => {
      await this.pricing.lockInTx(tx);
      const waiting = await tx
        .select({ id: basePriceEvents.id, productId: basePriceEvents.productId })
        .from(basePriceEvents)
        .innerJoin(basePriceStates, eq(basePriceStates.lastEventId, basePriceEvents.id))
        .leftJoin(priceReviews, eq(priceReviews.eventId, basePriceEvents.id))
        .where(and(this.pendingWhere(), inArray(basePriceEvents.id, [...eventIds])))
        .orderBy(basePriceEvents.id);
      if (waiting.length === 0) return { kept: 0 };
      await tx.insert(priceReviews).values(
        waiting.map((row) => ({
          eventId: row.id,
          productId: row.productId,
          outcome: 'KEPT' as const,
          price: null,
          reviewedBy: actorUserId(ctx),
        })),
      );
      await this.audit.record(tx, ctx, {
        action: 'REVIEW',
        entity: 'base_price_events',
        entityId: waiting[0]?.productId ?? 0,
        after: { outcome: 'KEPT', eventIds: waiting.map((row) => row.id) },
      });
      return { kept: waiting.length };
    });
  }

  private async pendingInTx(
    tx: Parameters<Parameters<typeof inTransaction>[1]>[0],
    eventId: number,
  ): Promise<typeof basePriceEvents.$inferSelect> {
    const [row] = await tx
      .select({ event: basePriceEvents })
      .from(basePriceEvents)
      .innerJoin(basePriceStates, eq(basePriceStates.lastEventId, basePriceEvents.id))
      .leftJoin(priceReviews, eq(priceReviews.eventId, basePriceEvents.id))
      .where(and(this.pendingWhere(), eq(basePriceEvents.id, eventId)));
    if (!row) {
      throw new AppError('PRICE_REVIEW_STALE', `price event ${eventId} no longer waits`, {
        eventId,
      });
    }
    return row.event;
  }

  private async supplierOfEvent(
    event: typeof basePriceEvents.$inferSelect,
  ): Promise<number | null> {
    const snapshot = event.ruleSnapshot as { supplierId?: unknown } | null;
    if (snapshot && typeof snapshot.supplierId === 'number') return snapshot.supplierId;
    if (event.receiptId === null) return null;
    return (await this.pricing.supplierOfReceipts([event.receiptId])).get(event.receiptId) ?? null;
  }
}
