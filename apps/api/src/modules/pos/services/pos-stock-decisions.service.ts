import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { STOCK_DECISION_LIMITS as LIMITS, type StockDecisionKind } from '@tugeel/shared/pos';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { businessDayOf, onBusinessDays } from '../../../common/db/days';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { CatalogService } from '../../catalog';
import { type AuthContext, AuditService, OrgService, UserNamesService } from '../../identity';
import { posStockCharges, posStockDecisions, type StockDecisionFacts } from '../schema';
import { PosOverstockService } from './pos-overstock.service';

export interface StockDecisionItem {
  warehouseId: number;
  productId: number;
  /** OUTAGE: the moment the hall reached zero, as «Тасарсан бараа» gave it (ISO, microseconds). */
  outAt?: string | null;
}

export interface StockDecisionInput {
  kind: StockDecisionKind;
  items: readonly StockDecisionItem[];
  /** Who answers for it and what each loses; none: nobody. One item at a time. */
  charges: readonly { userId: number; amount: string }[];
  note: string | null;
}

/** A decision as «Хариуцлага» lists it. */
export interface StockDecisionView {
  id: number;
  kind: StockDecisionKind;
  warehouseId: number;
  warehouseName: string;
  productId: number;
  sku: string;
  productName: string;
  outAt: string | null;
  facts: StockDecisionFacts;
  note: string | null;
  decidedByName: string | null;
  decidedAt: Date;
  charges: { userId: number; name: string; amount: string }[];
}

/** What the decisions of one Ulaanbaatar day take off a person's KPI (ADR-0395). */
export interface PersonStockCharge {
  userId: number;
  day: string;
  kind: StockDecisionKind;
  amount: Decimal;
}

interface NewDecision {
  warehouseId: number;
  productId: number;
  outAt: string | null;
  arrivalId: number | null;
  facts: StockDecisionFacts;
}

/**
 * The floor organiser's decisions on the halls' outages and overstock (ADR-0395): each is closed
 * either as nobody's fault, many at once, or with the people who answer for it and an amount typed
 * for each. What is decided is checked against the ledger; one already decided is left as it is.
 * A decision belongs to the month it is made in; payroll's side is `store-kpi`'s.
 */
@Injectable()
export class PosStockDecisionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly org: OrgService,
    private readonly audit: AuditService,
    private readonly names: UserNamesService,
    private readonly catalog: CatalogService,
    private readonly overstock: PosOverstockService,
  ) {}

  /** Records the decisions; answers how many were made and how many no longer stood. */
  async decide(
    ctx: AuthContext,
    input: StockDecisionInput,
    /** The first counted day of the KPIs: an outage before it is nobody's any more. */
    countedFrom: string | null,
  ): Promise<{ ids: number[]; skipped: number }> {
    const items = await this.checkedItems(input);
    const charges = await this.checkedCharges(input);
    const note = input.note?.trim() || null;
    if (note !== null && note.length > LIMITS.maxNote) {
      throw invalid('note', 'maxLength', `at most ${LIMITS.maxNote}`);
    }
    const fresh =
      input.kind === 'OUTAGE'
        ? await this.outages(items, countedFrom)
        : await this.overstocked(items);
    const ids = await inTransaction(this.db, async (tx) => {
      if (fresh.length === 0) return [];
      const made = await tx
        .insert(posStockDecisions)
        .values(
          fresh.map((item) => ({
            ...item,
            // Never through a JS Date, which keeps milliseconds: the report joins by this moment.
            outAt: item.outAt === null ? null : sql`${item.outAt}::timestamptz`,
            kind: input.kind,
            note,
            decidedBy: ctx.userId,
          })),
        )
        .onConflictDoNothing()
        .returning({ id: posStockDecisions.id, productId: posStockDecisions.productId });
      if (made.length === 0) return [];
      if (charges.length > 0) {
        await tx
          .insert(posStockCharges)
          .values(charges.map((charge) => ({ ...charge, decisionId: made[0]!.id })));
      }
      await this.audit.recordMany(
        tx,
        ctx,
        made.map((row) => ({
          action: 'CREATE',
          entity: 'pos_stock_decision',
          entityId: row.id,
          after: {
            kind: input.kind,
            productId: row.productId,
            note,
            charges: charges.map((charge) => ({ ...charge, amount: charge.amount.toFixed(2) })),
          },
        })),
      );
      return made.map((row) => row.id);
    });
    if (ids.length === 0) {
      throw new AppError('STOCK_DECISION_STALE', 'already decided, or it no longer stands');
    }
    return { ids, skipped: items.length - ids.length };
  }

  /** A decision with who was charged, for the month's lock; not found once cancelled. */
  async one(id: number): Promise<{ day: string; userIds: number[] }> {
    const [row] = await this.db
      .select({ day: businessDayOf(posStockDecisions.decidedAt) })
      .from(posStockDecisions)
      .where(and(eq(posStockDecisions.id, id), isNull(posStockDecisions.cancelledAt)));
    if (!row) throw notFound('stock_decision', id);
    const charged = await this.db
      .select({ userId: posStockCharges.userId })
      .from(posStockCharges)
      .where(eq(posStockCharges.decisionId, id));
    return { day: row.day, userIds: charged.map((charge) => charge.userId) };
  }

  /** Takes a decision back: it stays, cancelled, and the goods wait for a decision again. */
  async cancel(ctx: AuthContext, id: number): Promise<void> {
    await inTransaction(this.db, async (tx) => {
      const [row] = await tx
        .update(posStockDecisions)
        .set({ cancelledAt: sql`now()`, cancelledBy: ctx.userId })
        .where(and(eq(posStockDecisions.id, id), isNull(posStockDecisions.cancelledAt)))
        .returning({ id: posStockDecisions.id });
      if (!row) throw notFound('stock_decision', id);
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'pos_stock_decision',
        entityId: id,
        after: { cancelled: true },
      });
    });
  }

  /** The decisions made in the days, newest first; `charged`: only those somebody (`userId`) answers for. */
  async list(
    range: { from: string; to: string },
    filter: { charged: boolean; limit: number; userId?: number },
  ): Promise<StockDecisionView[]> {
    const rows = await this.db
      .select({
        id: posStockDecisions.id,
        kind: posStockDecisions.kind,
        warehouseId: posStockDecisions.warehouseId,
        productId: posStockDecisions.productId,
        outAt: posStockDecisions.outAt,
        facts: posStockDecisions.facts,
        note: posStockDecisions.note,
        decidedBy: posStockDecisions.decidedBy,
        decidedAt: posStockDecisions.decidedAt,
      })
      .from(posStockDecisions)
      .where(
        and(
          isNull(posStockDecisions.cancelledAt),
          onBusinessDays(posStockDecisions.decidedAt, range),
          filter.charged
            ? sql`EXISTS (SELECT 1 FROM ${posStockCharges} WHERE ${posStockCharges.decisionId} = ${posStockDecisions.id}
                    AND (${filter.userId ?? null}::bigint IS NULL OR ${posStockCharges.userId} = ${filter.userId ?? null}::bigint))`
            : undefined,
        ),
      )
      .orderBy(desc(posStockDecisions.id))
      .limit(filter.limit);
    if (rows.length === 0) return [];
    const [charges, products, halls] = await Promise.all([
      this.db
        .select()
        .from(posStockCharges)
        .where(
          inArray(
            posStockCharges.decisionId,
            rows.map((row) => row.id),
          ),
        ),
      this.catalog.getMany([...new Set(rows.map((row) => row.productId))]),
      this.org.listWarehouses({ kind: 'STORE' }),
    ]);
    const names = await this.names.namesOf([
      ...rows.map((row) => row.decidedBy),
      ...charges.map((charge) => charge.userId),
    ]);
    const product = new Map(products.map((row) => [row.id, row]));
    const hall = new Map(halls.map((row) => [row.id, row.name]));
    return rows.map(({ decidedBy, outAt, ...row }) => ({
      ...row,
      warehouseName: hall.get(row.warehouseId) ?? '',
      sku: product.get(row.productId)?.sku ?? '',
      productName: product.get(row.productId)?.name ?? '',
      outAt: outAt?.toISOString() ?? null,
      decidedByName: names.get(decidedBy) ?? null,
      charges: charges
        .filter((charge) => charge.decisionId === row.id)
        .map((charge) => ({
          userId: charge.userId,
          name: names.get(charge.userId) ?? '',
          amount: charge.amount.toFixed(2),
        }))
        .sort((a, b) => a.name.localeCompare(b.name, 'mn')),
    }));
  }

  /** What was charged to people by the decisions standing of each day, for their KPI. */
  async charges(range: { from: string; to: string }): Promise<PersonStockCharge[]> {
    if (range.from > range.to) return [];
    return this.db
      .select({
        userId: posStockCharges.userId,
        day: businessDayOf(posStockDecisions.decidedAt),
        kind: posStockDecisions.kind,
        amount: posStockCharges.amount,
      })
      .from(posStockCharges)
      .innerJoin(posStockDecisions, eq(posStockDecisions.id, posStockCharges.decisionId))
      .where(
        and(
          isNull(posStockDecisions.cancelledAt),
          onBusinessDays(posStockDecisions.decidedAt, range),
        ),
      )
      .orderBy(posStockCharges.decisionId, posStockCharges.userId);
  }

  private async checkedItems(input: StockDecisionInput): Promise<StockDecisionItem[]> {
    const { items, kind } = input;
    if (items.length === 0) throw invalid('items', 'min', 'choose the goods');
    if (items.length > LIMITS.maxItems) {
      throw invalid('items', 'max', `at most ${LIMITS.maxItems}`);
    }
    if (input.charges.length > 0 && items.length > 1) {
      throw invalid('items', 'max', 'one product at a time is charged to people');
    }
    items.forEach((item, index) => {
      const named = kind === 'OUTAGE' && !Number.isNaN(Date.parse(item.outAt ?? ''));
      if (kind === 'OUTAGE' && !named) throw invalid(`items.${index}.outAt`, 'isIso', 'when');
    });
    const halls = new Set((await this.org.listWarehouses({ kind: 'STORE' })).map(({ id }) => id));
    if (items.some((item) => !halls.has(item.warehouseId))) {
      throw invalid('items', 'store', 'decisions are for a supermarket hall');
    }
    const keyOf = (item: StockDecisionItem) =>
      [item.warehouseId, item.productId, kind === 'OUTAGE' ? item.outAt : ''].join(':');
    return [...new Map(items.map((item) => [keyOf(item), item])).values()];
  }

  private async checkedCharges(
    input: StockDecisionInput,
  ): Promise<{ userId: number; amount: Decimal }[]> {
    if (input.charges.length > LIMITS.maxPeople) {
      throw invalid('charges', 'max', `at most ${LIMITS.maxPeople} people`);
    }
    const charges = input.charges.map((charge) => ({
      userId: charge.userId,
      amount: new Decimal(charge.amount),
    }));
    if (new Set(charges.map((charge) => charge.userId)).size !== charges.length) {
      throw invalid('charges', 'unique', 'a person once');
    }
    charges.forEach((charge, index) => {
      if (!charge.amount.gt(0)) throw invalid(`charges.${index}.amount`, 'min', 'above zero');
    });
    const people = await this.names.summariesOf(charges.map((charge) => charge.userId));
    for (const { userId } of charges) {
      if (people.get(userId)?.status !== 'ACTIVE') throw notFound('user', userId);
    }
    return charges;
  }

  /** The outages the ledger knows at those moments, on or after the first counted day. */
  private async outages(
    items: readonly StockDecisionItem[],
    countedFrom: string | null,
    executor: Db | Tx = this.db,
  ): Promise<NewDecision[]> {
    const { rows } = await executor.execute<{ n: string; back_at: Date | string | null }>(sql`
      SELECT i.n, (SELECT min(l.posted_at) FROM public.stock_ledger l
                    WHERE l.warehouse_id = i.warehouse_id AND l.product_id = i.product_id
                      AND l.posted_at > i.out_at AND l.qty_base > 0) AS back_at
        FROM unnest(${sql.param(items.map((item) => item.warehouseId))}::bigint[],
                    ${sql.param(items.map((item) => item.productId))}::bigint[],
                    ${sql.param(items.map((item) => item.outAt))}::timestamptz[])
             WITH ORDINALITY AS i(warehouse_id, product_id, out_at, n)
       WHERE EXISTS (SELECT 1 FROM public.stock_ledger l
                      WHERE l.warehouse_id = i.warehouse_id AND l.product_id = i.product_id
                        AND l.posted_at = i.out_at AND l.qty_base < 0)
         AND i.out_at >= (coalesce(${countedFrom}::date, 'infinity'::date))::timestamp
                           AT TIME ZONE 'Asia/Ulaanbaatar'
       ORDER BY i.n`);
    return rows.map((row) => {
      const item = items[Number.parseInt(row.n, 10) - 1]!;
      return {
        warehouseId: item.warehouseId,
        productId: item.productId,
        outAt: item.outAt ?? null,
        arrivalId: null,
        facts: { backAt: row.back_at === null ? null : new Date(row.back_at).toISOString() },
      };
    });
  }

  private async overstocked(items: readonly StockDecisionItem[]): Promise<NewDecision[]> {
    return (await this.overstock.current(items)).map((row) => ({
      warehouseId: row.warehouseId,
      productId: row.productId,
      outAt: null,
      arrivalId: row.arrivalId,
      facts: {
        onHand: row.onHand.toFixed(3),
        soldPerDay: row.soldPerDay.toFixed(3),
        excess: row.excess.toFixed(3),
        ...(row.amount === null ? {} : { amount: row.amount.toFixed(2) }),
      },
    }));
  }
}
