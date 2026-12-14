import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import {
  type SaleKind,
  type SaleReviewBand,
  type SaleReviewDay,
  type SaleReviewSort,
  type TenderKind,
  type VoidReviewOutcome,
} from '@tugeel/shared/pos';
import { addDays, businessDate } from '@tugeel/shared/time';
import { and, asc, desc, eq, type SQL, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import { idIn, onBusinessDays } from '../../../common/db/days';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { invalid, notFound } from '../../../common/errors/app-error';
import { DEFAULT_PAGE_LIMIT, decodeCursor, encodeCursor } from '../../../common/pagination/page';
import { AuditService, type AuthContext, UserNamesService } from '../../identity';
import { posSaleLines, posSaleReviews, posSales, posTenders, posTills } from '../schema';
import { PosSettingsService } from './pos-settings.service';

export interface SaleReviewTender {
  kind: TenderKind;
  paymentTypeName: string | null;
  amount: Decimal;
  /** Cash handed over (the change is the difference); null on any other tender. */
  tendered: Decimal | null;
}

export interface SaleReviewRow {
  id: number;
  number: string;
  kind: SaleKind;
  tillId: number;
  tillCode: string;
  cashierUserId: number;
  cashierName: string | null;
  soldAt: Date;
  soldDay: string;
  total: Decimal;
  band: SaleReviewBand;
  lineCount: number;
  tenders: SaleReviewTender[];
  reviewedByName: string | null;
  reviewedAt: Date | null;
  reviewOutcome: VoidReviewOutcome | null;
  reviewNote: string | null;
}

export interface SaleReviewLine {
  lineNo: number;
  productSku: string;
  productName: string;
  uomName: string;
  qty: Decimal;
  unitPrice: Decimal;
  discountAmount: Decimal;
  total: Decimal;
}

export interface SaleReviewDetail extends SaleReviewRow {
  subtotal: Decimal;
  discountTotal: Decimal;
  approvedByName: string | null;
  customerName: string | null;
  lines: SaleReviewLine[];
}

export interface SaleReviewQuery {
  day: SaleReviewDay;
  tillId?: number;
  cashierUserId?: number;
  reviewed?: boolean;
  band?: SaleReviewBand;
  outcome?: VoidReviewOutcome;
  sort?: SaleReviewSort;
  cursor?: string;
  limit?: number;
}

export interface SaleReviewOverview {
  day: string;
  highFrom: Decimal;
  salesCount: number;
  reviewedCount: number;
  issueCount: number;
  high: { reviewed: number; target: number; available: number };
  low: { reviewed: number; target: number; available: number };
  tills: { id: number; code: string }[];
  cashiers: { id: number; name: string }[];
}

const AMOUNT_CURSOR = /^\d{1,14}(\.\d{1,2})?$/;
const TIME_CURSOR = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

/**
 * «Касс камер хяналт» (ADR-0343, owner 2026-12-12): the camera operator's list of yesterday's and
 * today's till sales, filtered by till, cashier, amount band and checked or not, sorted by amount
 * or time; one sale with its goods, payments and time; «Шалгасан» once with what was found and a
 * few words; and the day's count against the quota of high- and low-amount receipts checked.
 */
@Injectable()
export class PosSaleReviewsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly names: UserNamesService,
    private readonly settings: PosSettingsService,
  ) {}

  /** The boundary and the quota the admin set on «Посын тохиргоо» (owner 2026-12-14). */
  private async quota(): Promise<{ highFrom: Decimal; high: number; low: number }> {
    const settings = await this.settings.get();
    return {
      highFrom: settings.saleReviewHighFrom,
      high: settings.saleReviewHighDaily,
      low: settings.saleReviewLowDaily,
    };
  }

  /** The Ulaanbaatar date of «Өнөөдөр» or «Өчигдөр». */
  dayOf(day: SaleReviewDay, now: Date = new Date()): string {
    const today = businessDate(now);
    return day === 'TODAY' ? today : addDays(today, -1);
  }

  async overview(day: SaleReviewDay): Promise<SaleReviewOverview> {
    const date = this.dayOf(day);
    const onDay = this.onDay(date);
    const quota = await this.quota();
    const high = sql`${posSales.total} >= ${quota.highFrom.toFixed(2)}::numeric`;
    const [counts] = await this.db
      .select({
        sales: sql<string>`count(*)`,
        reviewed: sql<string>`count(${posSaleReviews.saleId})`,
        issues: sql<string>`count(*) FILTER (WHERE ${posSaleReviews.outcome} = 'ISSUE')`,
        high: sql<string>`count(*) FILTER (WHERE ${high})`,
        highReviewed: sql<string>`count(${posSaleReviews.saleId}) FILTER (WHERE ${high})`,
        lowReviewed: sql<string>`count(${posSaleReviews.saleId}) FILTER (WHERE NOT (${high}))`,
      })
      .from(posSales)
      .leftJoin(posSaleReviews, eq(posSaleReviews.saleId, posSales.id))
      .where(onDay);
    const count = (value: string | undefined) => Number.parseInt(value ?? '0', 10);
    const sales = count(counts?.sales);
    const highCount = count(counts?.high);
    const people = await this.db
      .selectDistinct({ tillId: posSales.tillId, cashierUserId: posSales.cashierUserId })
      .from(posSales)
      .where(onDay);
    const tillIds = [...new Set(people.map((row) => row.tillId))];
    const tills =
      tillIds.length === 0
        ? []
        : await this.db
            .select({ id: posTills.id, code: posTills.code })
            .from(posTills)
            .where(idIn(posTills.id, tillIds))
            .orderBy(asc(posTills.code));
    const cashierIds = [...new Set(people.map((row) => row.cashierUserId))];
    const names = await this.names.namesOf(cashierIds);
    return {
      day: date,
      highFrom: quota.highFrom,
      salesCount: sales,
      reviewedCount: count(counts?.reviewed),
      issueCount: count(counts?.issues),
      high: {
        reviewed: count(counts?.highReviewed),
        target: quota.high,
        available: highCount,
      },
      low: {
        reviewed: count(counts?.lowReviewed),
        target: quota.low,
        available: sales - highCount,
      },
      tills,
      cashiers: cashierIds
        .map((id) => ({ id, name: names.get(id) ?? String(id) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  async list(
    query: SaleReviewQuery,
  ): Promise<{ data: SaleReviewRow[]; nextCursor: string | null }> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const sort = query.sort ?? 'AMOUNT';
    const { highFrom } = await this.quota();
    const filters: SQL[] = [this.onDay(this.dayOf(query.day))];
    if (query.tillId) filters.push(eq(posSales.tillId, query.tillId));
    if (query.cashierUserId) filters.push(eq(posSales.cashierUserId, query.cashierUserId));
    if (query.band === 'HIGH') {
      filters.push(sql`${posSales.total} >= ${highFrom.toFixed(2)}::numeric`);
    }
    if (query.band === 'LOW') {
      filters.push(sql`${posSales.total} < ${highFrom.toFixed(2)}::numeric`);
    }
    if (query.reviewed === true) filters.push(sql`${posSaleReviews.saleId} IS NOT NULL`);
    if (query.reviewed === false) filters.push(sql`${posSaleReviews.saleId} IS NULL`);
    if (query.outcome) filters.push(eq(posSaleReviews.outcome, query.outcome));
    const after = decodeCursor(query.cursor);
    if (after) {
      const value = after.v;
      const id = after.id;
      const shape = sort === 'AMOUNT' ? AMOUNT_CURSOR : TIME_CURSOR;
      if (typeof value !== 'string' || typeof id !== 'number' || !shape.test(value)) {
        throw invalid('cursor', 'cursor', 'cursor of another list');
      }
      filters.push(
        sort === 'AMOUNT'
          ? sql`(${posSales.total}, ${posSales.id}) < (${value}::numeric, ${id}::bigint)`
          : sql`(${posSales.soldAt}, ${posSales.id}) < (${value}::timestamptz, ${id}::bigint)`,
      );
    }
    const rows = await this.db
      .select({ sale: posSales, review: posSaleReviews })
      .from(posSales)
      .leftJoin(posSaleReviews, eq(posSaleReviews.saleId, posSales.id))
      .where(and(...filters))
      .orderBy(
        ...(sort === 'AMOUNT'
          ? [desc(posSales.total), desc(posSales.id)]
          : [desc(posSales.soldAt), desc(posSales.id)]),
      )
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor =
      rows.length > limit && last
        ? encodeCursor({
            v: sort === 'AMOUNT' ? last.sale.total.toFixed(2) : last.sale.soldAt.toISOString(),
            id: last.sale.id,
          })
        : null;
    return { data: await this.rows(page, highFrom), nextCursor };
  }

  async get(id: number): Promise<SaleReviewDetail> {
    const [found] = await this.db
      .select({ sale: posSales, review: posSaleReviews })
      .from(posSales)
      .leftJoin(posSaleReviews, eq(posSaleReviews.saleId, posSales.id))
      .where(eq(posSales.id, id));
    if (!found) throw notFound('pos_sale', id);
    const [row] = await this.rows([found], (await this.quota()).highFrom);
    if (!row) throw notFound('pos_sale', id);
    const lines = await this.db
      .select()
      .from(posSaleLines)
      .where(eq(posSaleLines.saleId, id))
      .orderBy(asc(posSaleLines.lineNo));
    const approvedBy = found.sale.approvedBy;
    return {
      ...row,
      subtotal: found.sale.subtotal,
      discountTotal: found.sale.discountTotal,
      approvedByName:
        approvedBy === null
          ? null
          : ((await this.names.namesOf([approvedBy])).get(approvedBy) ?? null),
      customerName: found.sale.customerName,
      lines: lines.map((line) => ({
        lineNo: line.lineNo,
        productSku: line.productSku,
        productName: line.productName,
        uomName: line.uomName,
        qty: line.qty,
        unitPrice: line.unitPrice,
        discountAmount: line.discountAmount,
        total: line.total,
      })),
    };
  }

  /**
   * «Шалгасан»: what the camera operator found and a few words. Once only: a sale already checked
   * keeps its first check, and the answer shows it.
   */
  async review(
    actor: AuthContext,
    id: number,
    input: { outcome: VoidReviewOutcome; note: string },
  ): Promise<SaleReviewDetail> {
    const note = input.note.trim();
    if (note.length === 0) throw invalid('note', 'required', 'a few words on what was seen');
    await inTransaction(this.db, async (tx) => {
      const [sale] = await tx
        .select({ id: posSales.id, total: posSales.total })
        .from(posSales)
        .where(eq(posSales.id, id));
      if (!sale) throw notFound('pos_sale', id);
      const [inserted] = await tx
        .insert(posSaleReviews)
        .values({ saleId: id, reviewedBy: actor.userId, outcome: input.outcome, note })
        .onConflictDoNothing({ target: posSaleReviews.saleId })
        .returning({ saleId: posSaleReviews.saleId });
      if (inserted) {
        await this.audit.record(tx, actor, {
          action: 'REVIEW',
          entity: 'pos_sales',
          entityId: id,
          after: { reviewedBy: actor.userId, outcome: input.outcome, note },
        });
      }
    });
    return this.get(id);
  }

  /** One Ulaanbaatar day's sales: the till's own day, kept near `sold_at` for the index. */
  private onDay(date: string): SQL {
    return and(
      eq(posSales.soldDay, date),
      onBusinessDays(posSales.soldAt, { from: addDays(date, -1), to: addDays(date, 1) }),
    ) as SQL;
  }

  private async rows(
    found: {
      sale: typeof posSales.$inferSelect;
      review: typeof posSaleReviews.$inferSelect | null;
    }[],
    highFrom: Decimal,
  ): Promise<SaleReviewRow[]> {
    if (found.length === 0) return [];
    const ids = found.map((row) => row.sale.id);
    const tills = new Map(
      (
        await this.db
          .select({ id: posTills.id, code: posTills.code })
          .from(posTills)
          .where(idIn(posTills.id, [...new Set(found.map((row) => row.sale.tillId))]))
      ).map((till) => [till.id, till.code]),
    );
    const lineCounts = new Map(
      (
        await this.db
          .select({ saleId: posSaleLines.saleId, count: sql<string>`count(*)` })
          .from(posSaleLines)
          .where(idIn(posSaleLines.saleId, ids))
          .groupBy(posSaleLines.saleId)
      ).map((row) => [row.saleId, Number.parseInt(row.count, 10)]),
    );
    const tenders = await this.db
      .select()
      .from(posTenders)
      .where(idIn(posTenders.saleId, ids))
      .orderBy(asc(posTenders.saleId), asc(posTenders.tenderNo));
    const names = await this.names.namesOf([
      ...new Set(
        found.flatMap((row) => [
          row.sale.cashierUserId,
          ...(row.review ? [row.review.reviewedBy] : []),
        ]),
      ),
    ]);
    return found.map(({ sale, review }) => ({
      id: sale.id,
      number: sale.number,
      kind: sale.kind,
      tillId: sale.tillId,
      tillCode: tills.get(sale.tillId) ?? '',
      cashierUserId: sale.cashierUserId,
      cashierName: names.get(sale.cashierUserId) ?? null,
      soldAt: sale.soldAt,
      soldDay: sale.soldDay,
      total: sale.total,
      band: sale.total.gte(highFrom) ? 'HIGH' : 'LOW',
      lineCount: lineCounts.get(sale.id) ?? 0,
      tenders: tenders
        .filter((tender) => tender.saleId === sale.id)
        .map((tender) => ({
          kind: tender.kind,
          paymentTypeName: tender.paymentTypeName,
          amount: tender.amount,
          tendered: tender.tendered,
        })),
      reviewedByName: review ? (names.get(review.reviewedBy) ?? null) : null,
      reviewedAt: review?.reviewedAt ?? null,
      reviewOutcome: review?.outcome ?? null,
      reviewNote: review?.note ?? null,
    }));
  }
}
