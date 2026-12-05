import { Inject, Injectable } from '@nestjs/common';
import { addDays, businessDate } from '@tugeel/shared/time';
import { sql } from 'drizzle-orm';
import { idIn } from '../../../common/db/days';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { CatalogService } from '../../catalog';
import { type AuthContext, UserNamesService } from '../../identity';
import { PosTillsService } from '../../pos';
import { type PriceChange, type PriceChangeCause, PriceChangesService } from '../../pricing';
import { priceLabelPrints } from '../schema';
import { type LabelTill, PriceLabelsService } from './price-labels.service';
import { type LabelItem, TillPricesService } from './till-prices.service';

/** PRINTED: a label left a printer after the change; PENDING: none yet; NOT_SOLD: no till sells it. */
export const LABEL_STATUSES = ['PRINTED', 'PENDING', 'NOT_SOLD'] as const;
export type LabelStatus = (typeof LABEL_STATUSES)[number];

/** A product whose price changed in the asked days, with its newest change and its label. */
export interface LabelChange {
  productId: number;
  code: string;
  name: string;
  eventId: number;
  cause: PriceChangeCause;
  /** Whole MNT per base unit; null: the product's first price. */
  oldPrice: string | null;
  newPrice: string;
  changedAt: string;
  receiptId: number | null;
  receiptNumber: string | null;
  /** How many times the price changed in the asked days. */
  changes: number;
  status: LabelStatus;
  printedAt: Date | null;
  printedByName: string | null;
  tillCode: string | null;
}

export interface LabelFollowUpCounts {
  changed: number;
  printed: number;
  pending: number;
  notSold: number;
}

/** A till's product that waits for its label, as the staff app lists it. */
export interface PendingLabel {
  item: LabelItem;
  changedAt: string;
  oldPrice: string | null;
}

/** Events read for one answer at most; a longer period says `truncated`. */
const MAX_EVENTS = 5_000;
/** The staff app's list looks this many days back. */
export const PENDING_DAYS = 14;
const MAX_PENDING = 200;

interface LastPrint {
  printedAt: Date;
  printedBy: number;
  tillId: number;
}

/**
 * «Үнийн өөрчлөлт» (ADR-0288): the products whose base price changed (pricing's
 * `base_price_events`, read only through `PriceChangesService`) beside the labels printed since
 * (`price_label_prints`). A product is PRINTED when a label of it left a printer after its newest
 * change in the asked days; a product no active till sells needs no label (NOT_SOLD).
 */
@Injectable()
export class LabelFollowUpService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly priceChanges: PriceChangesService,
    private readonly tillPrices: TillPricesService,
    private readonly tills: PosTillsService,
    private readonly catalog: CatalogService,
    private readonly userNames: UserNamesService,
    private readonly labels: PriceLabelsService,
  ) {}

  /** The products whose price changed in the Ulaanbaatar days asked, newest change first. */
  async changes(range: { dateFrom: string; dateTo: string }): Promise<{
    counts: LabelFollowUpCounts;
    rows: LabelChange[];
    truncated: boolean;
  }> {
    const { newest, times, truncated } = await this.newestChanges(range);
    const productIds = [...newest.keys()];
    const [products, prints, sold, tills] = await Promise.all([
      this.catalog.getMany(productIds),
      this.lastPrints(productIds),
      this.soldSomewhere(productIds),
      this.tills.list(),
    ]);
    const names = await this.userNames.namesOf([...prints.values()].map((p) => p.printedBy));
    const tillCodes = new Map(tills.map((till) => [till.id, till.code]));
    const byId = new Map(products.map((product) => [product.id, product]));
    const rows = [...newest.values()].flatMap((change): LabelChange[] => {
      if (change.newBasePrice === null) return [];
      const print = prints.get(change.productId);
      const printed =
        print !== undefined && print.printedAt.getTime() > Date.parse(change.createdAt);
      const product = byId.get(change.productId);
      return [
        {
          productId: change.productId,
          code: product?.sku ?? '',
          name: product?.name ?? '',
          eventId: change.eventId,
          cause: change.cause,
          oldPrice: change.oldBasePrice,
          newPrice: change.newBasePrice,
          changedAt: change.createdAt,
          receiptId: change.receiptId,
          receiptNumber: change.receiptNumber,
          changes: times.get(change.productId) ?? 1,
          status: printed ? 'PRINTED' : sold.has(change.productId) ? 'PENDING' : 'NOT_SOLD',
          printedAt: printed ? print.printedAt : null,
          printedByName: printed ? (names.get(print.printedBy) ?? null) : null,
          tillCode: printed ? (tillCodes.get(print.tillId) ?? null) : null,
        },
      ];
    });
    return { counts: countsOf(rows), rows, truncated };
  }

  /** One day's counts, for the morning notice. */
  async countsOn(date: string): Promise<LabelFollowUpCounts> {
    return (await this.changes({ dateFrom: date, dateTo: date })).counts;
  }

  /**
   * The caller's till's products whose price changed in the last `PENDING_DAYS` days and whose
   * label nobody printed since, at the till's prices today; the oldest change first.
   */
  async pendingFor(ctx: AuthContext, tillId: number): Promise<PendingLabel[]> {
    const till = await this.labels.till(ctx, tillId);
    const today = businessDate();
    const { newest } = await this.newestChanges({
      dateFrom: addDays(today, -PENDING_DAYS),
      dateTo: today,
    });
    const productIds = [...newest.keys()];
    const prints = await this.lastPrints(productIds);
    const waiting = [...newest.values()]
      .filter((change) => {
        const print = prints.get(change.productId);
        return !print || print.printedAt.getTime() <= Date.parse(change.createdAt);
      })
      .sort((a, b) => a.eventId - b.eventId);
    const items = await this.tillPrices.items(
      till,
      waiting.map((change) => change.productId),
    );
    return waiting
      .flatMap((change, index): PendingLabel[] => {
        const item = items[index];
        return item ? [{ item, changedAt: change.createdAt, oldPrice: change.oldBasePrice }] : [];
      })
      .slice(0, MAX_PENDING);
  }

  /** Each product's newest change in the days asked, and how many it had. */
  private async newestChanges(range: { dateFrom: string; dateTo: string }): Promise<{
    newest: Map<number, PriceChange>;
    times: Map<number, number>;
    truncated: boolean;
  }> {
    const newest = new Map<number, PriceChange>();
    const times = new Map<number, number>();
    let cursor: number | null = null;
    let read = 0;
    for (;;) {
      const page = await this.priceChanges.list({
        dateFrom: range.dateFrom,
        dateTo: range.dateTo,
        limit: 500,
        cursor,
      });
      for (const change of page.data) {
        if (!newest.has(change.productId)) newest.set(change.productId, change);
        times.set(change.productId, (times.get(change.productId) ?? 0) + 1);
      }
      read += page.data.length;
      if (page.nextCursor === null) return { newest, times, truncated: false };
      if (read >= MAX_EVENTS) return { newest, times, truncated: true };
      cursor = page.nextCursor;
    }
  }

  /** Each product's last label that left a printer: a phone's, or a station's finished job. */
  private async lastPrints(productIds: readonly number[]): Promise<Map<number, LastPrint>> {
    if (productIds.length === 0) return new Map();
    const p = priceLabelPrints;
    const result = await this.db.execute<{
      product_id: string | number;
      printed_at: Date | string;
      printed_by: string | number;
      till_id: string | number;
    }>(sql`
      SELECT DISTINCT ON (p.product_id) p.product_id, p.printed_at, p.printed_by, p.till_id
      FROM ${p} p
      LEFT JOIN print_jobs j ON j.id = p.job_id
      WHERE ${idIn(sql`p.product_id`, productIds)} AND (p.job_id IS NULL OR j.status = 'DONE')
      ORDER BY p.product_id, p.printed_at DESC, p.id DESC
    `);
    const int = (value: string | number) => Number.parseInt(String(value), 10);
    return new Map(
      result.rows.map((row) => [
        int(row.product_id),
        {
          printedAt: new Date(row.printed_at),
          printedBy: int(row.printed_by),
          tillId: int(row.till_id),
        },
      ]),
    );
  }

  /** The products some active till sells and prices today. */
  private async soldSomewhere(productIds: readonly number[]): Promise<Set<number>> {
    const active = (await this.tills.list()).filter((till) => till.status === 'ACTIVE');
    return this.tillPrices.soldAt(active, productIds);
  }
}

export function countsOf(rows: readonly { status: LabelStatus }[]): LabelFollowUpCounts {
  const count = (status: LabelStatus) => rows.filter((row) => row.status === status).length;
  return {
    changed: rows.length,
    printed: count('PRINTED'),
    pending: count('PENDING'),
    notSold: count('NOT_SOLD'),
  };
}

export type { LabelTill };
