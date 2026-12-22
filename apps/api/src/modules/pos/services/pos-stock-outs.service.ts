import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { CatalogService } from '../../catalog';
import { type AuthContext, AuditService, OrgService, UserNamesService } from '../../identity';
import {
  posHallSkips,
  posStockOutCharges,
  posStockOutRules,
  type StockOutPeakWindow,
} from '../schema';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_WINDOWS = 12;

export interface StockOutRulesInput {
  peakWindows: StockOutPeakWindow[];
  restockHours: number | null;
}

export interface StockOutRulesView extends StockOutRulesInput {
  warehouseId: number;
  warehouseName: string;
}

export interface StockOutChargeInput {
  warehouseId: number;
  productId: number;
  /** The moment the hall reached zero, as «Тасарсан бараа» gave it (ISO). */
  outAt: string;
  userIds: number[];
  note?: string | null;
}

/** «HH:MM» as minutes since midnight. */
function minutes(value: string): number {
  return Number.parseInt(value.slice(0, 2), 10) * 60 + Number.parseInt(value.slice(3, 5), 10);
}

/** The windows as stored: days sorted and unique, «HH:MM» checked, start before end. */
export function cleanWindows(windows: readonly StockOutPeakWindow[]): StockOutPeakWindow[] {
  if (windows.length > MAX_WINDOWS) {
    throw invalid('peakWindows', 'max', `at most ${MAX_WINDOWS} windows`);
  }
  return windows.map((window, index) => {
    const days = [...new Set(window.days)].sort((a, b) => a - b);
    if (days.length === 0 || days.some((day) => !Number.isInteger(day) || day < 1 || day > 7)) {
      throw invalid(`peakWindows.${index}.days`, 'isoWeekdays', 'weekdays 1 (Monday) to 7');
    }
    if (!TIME.test(window.from) || !TIME.test(window.to)) {
      throw invalid(`peakWindows.${index}`, 'time', 'times as HH:MM');
    }
    if (minutes(window.from) >= minutes(window.to)) {
      throw invalid(`peakWindows.${index}.to`, 'afterFrom', 'the end comes after the start');
    }
    return { days, from: window.from, to: window.to };
  });
}

/**
 * «Тасарсан бараа» at the halls (ADR-0337): each hall's peak hours and restock deadline, and the
 * outages a floor organiser charges to the staff chosen by hand. An outage is found in the ledger
 * as ADR-0334 reads it: the hall's outgoing movement at that moment left nothing.
 */
@Injectable()
export class PosStockOutsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly org: OrgService,
    private readonly audit: AuditService,
    private readonly names: UserNamesService,
    private readonly catalog: CatalogService,
  ) {}

  /** Every active hall with its rules (empty where none are set). */
  async rules(): Promise<StockOutRulesView[]> {
    const halls = (await this.org.listWarehouses({ kind: 'STORE' })).filter(
      (warehouse) => warehouse.status === 'ACTIVE',
    );
    const rows = await this.db.select().from(posStockOutRules);
    return halls
      .map((hall) => {
        const row = rows.find((rule) => rule.warehouseId === hall.id);
        return {
          warehouseId: hall.id,
          warehouseName: hall.name,
          peakWindows: row?.peakWindows ?? [],
          restockHours: row?.restockHours ?? null,
        };
      })
      .sort((a, b) => a.warehouseName.localeCompare(b.warehouseName));
  }

  async setRules(ctx: AuthContext, warehouseId: number, input: StockOutRulesInput): Promise<void> {
    const warehouse = await this.org.getWarehouse(warehouseId);
    if (warehouse.kind !== 'STORE') {
      throw invalid('warehouseId', 'store', 'peak hours belong to a supermarket hall');
    }
    const peakWindows = cleanWindows(input.peakWindows);
    const restockHours = input.restockHours;
    if (
      restockHours !== null &&
      (!Number.isInteger(restockHours) || restockHours < 1 || restockHours > 720)
    ) {
      throw invalid('restockHours', 'range', '1 to 720 hours');
    }
    const values = { peakWindows, restockHours };
    await inTransaction(this.db, async (tx) => {
      await tx
        .insert(posStockOutRules)
        .values({ warehouseId, ...values, updatedBy: ctx.userId })
        .onConflictDoUpdate({
          target: posStockOutRules.warehouseId,
          set: { ...values, updatedBy: ctx.userId, updatedAt: sql`now()` },
        });
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'pos_stock_out_rules',
        entityId: warehouseId,
        after: values,
      });
    });
  }

  /** The active staff a charge may name. */
  async staff(): Promise<{ id: number; fullName: string }[]> {
    return (await this.names.allStaff())
      .filter((user) => user.status === 'ACTIVE')
      .map((user) => ({ id: user.id, fullName: user.fullName }))
      .sort((a, b) => a.fullName.localeCompare(b.fullName));
  }

  /**
   * «Хариуцлага тооцох»: the outage is checked against the ledger and the hall's rules (it began
   * in a peak window, or lasted past the restock hours); each chosen person gets a charge, once.
   * Answers the ids of the new charges.
   */
  async charge(ctx: AuthContext, input: StockOutChargeInput): Promise<number[]> {
    const userIds = [...new Set(input.userIds)];
    if (userIds.length === 0) throw invalid('userIds', 'min', 'choose the staff');
    if (userIds.length > 20) throw invalid('userIds', 'max', 'at most 20 people');
    const note = input.note?.trim() || null;
    if (note !== null && note.length > 500) throw invalid('note', 'maxLength', 'at most 500');
    // The ledger's moment to the microsecond: never through a JS Date, which keeps milliseconds.
    const outAt = input.outAt;
    if (Number.isNaN(Date.parse(outAt))) throw invalid('outAt', 'isIso', 'an ISO time');
    const warehouse = await this.org.getWarehouse(input.warehouseId);
    if (warehouse.kind !== 'STORE') {
      throw invalid('warehouseId', 'store', 'charges are for a supermarket hall');
    }
    const people = await this.names.summariesOf(userIds);
    for (const id of userIds) {
      if (people.get(id)?.status !== 'ACTIVE') throw notFound('user', id);
    }
    const found = await this.db.execute(sql`
      WITH o AS (
        SELECT l.posted_at
          FROM public.stock_ledger l
         WHERE l.warehouse_id = ${input.warehouseId}::bigint AND l.product_id = ${input.productId}::bigint
           AND l.posted_at = ${outAt}::timestamptz AND l.qty_base < 0
         LIMIT 1),
      back AS (
        SELECT min(l.posted_at) AS back_at
          FROM public.stock_ledger l
         WHERE l.warehouse_id = ${input.warehouseId}::bigint AND l.product_id = ${input.productId}::bigint
           AND l.posted_at > ${outAt}::timestamptz AND l.qty_base > 0),
      r AS (SELECT * FROM public.pos_stock_out_rules WHERE warehouse_id = ${input.warehouseId}::bigint)
      SELECT (SELECT count(*) FROM o) AS found,
             coalesce((SELECT EXISTS (
               SELECT 1 FROM r, jsonb_array_elements(r.peak_windows) w
                WHERE (w->'days') @> to_jsonb(extract(isodow FROM o.posted_at AT TIME ZONE 'Asia/Ulaanbaatar')::int)
                  AND (o.posted_at AT TIME ZONE 'Asia/Ulaanbaatar')::time >= (w->>'from')::time
                  AND (o.posted_at AT TIME ZONE 'Asia/Ulaanbaatar')::time < (w->>'to')::time)
               FROM o), false) AS peak,
             coalesce((SELECT coalesce(back.back_at, now()) - o.posted_at
                              >= make_interval(hours => r.restock_hours)
                         FROM o, back, r WHERE r.restock_hours IS NOT NULL), false) AS late`);
    const facts = found.rows[0] as { found: unknown; peak: unknown; late: unknown } | undefined;
    if (!facts || String(facts.found) === '0') {
      throw new AppError('STOCK_OUT_NOT_FOUND', 'no outage of the product at that moment', {
        warehouseId: input.warehouseId,
        productId: input.productId,
      });
    }
    const peak = facts.peak === true;
    const late = facts.late === true;
    if (!peak && !late) {
      throw new AppError('STOCK_OUT_NOT_LIABLE', 'neither in peak hours nor past the deadline');
    }
    return inTransaction(this.db, async (tx) => {
      const existing = await tx
        .select({ userId: posStockOutCharges.userId })
        .from(posStockOutCharges)
        .where(
          and(
            eq(posStockOutCharges.warehouseId, input.warehouseId),
            eq(posStockOutCharges.productId, input.productId),
            sql`${posStockOutCharges.outAt} = ${outAt}::timestamptz`,
            inArray(posStockOutCharges.userId, userIds),
            isNull(posStockOutCharges.cancelledAt),
          ),
        );
      const taken = new Set(existing.map((row) => row.userId));
      const fresh = userIds.filter((id) => !taken.has(id));
      if (fresh.length === 0) return [];
      const rows = await tx
        .insert(posStockOutCharges)
        .values(
          fresh.map((userId) => ({
            warehouseId: input.warehouseId,
            productId: input.productId,
            outAt: sql`${outAt}::timestamptz`,
            peak,
            late,
            userId,
            note,
            createdBy: ctx.userId,
          })),
        )
        .returning({ id: posStockOutCharges.id });
      await this.audit.recordMany(
        tx,
        ctx,
        rows.map((row, index) => ({
          action: 'CREATE',
          entity: 'pos_stock_out_charges',
          entityId: row.id,
          after: { ...input, userId: fresh[index], peak, late, note },
        })),
      );
      return rows.map((row) => row.id);
    });
  }

  /** Takes a charge back (a wrong person): cancelled, kept. */
  async cancel(ctx: AuthContext, id: number): Promise<void> {
    await inTransaction(this.db, async (tx) => {
      const [row] = await tx
        .update(posStockOutCharges)
        .set({ cancelledAt: sql`now()`, cancelledBy: ctx.userId })
        .where(and(eq(posStockOutCharges.id, id), isNull(posStockOutCharges.cancelledAt)))
        .returning({ id: posStockOutCharges.id });
      if (!row) throw notFound('stock out charge', id);
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'pos_stock_out_charges',
        entityId: id,
        after: { cancelled: true },
      });
    });
  }

  /**
   * «Заалд гаргахгүй» (ADR-0390): takes products no hall sells off «Заалд гараагүй», or puts them
   * back. Answers how many changed.
   */
  async setHallSkips(
    ctx: AuthContext,
    productIds: readonly number[],
    skip: boolean,
  ): Promise<number> {
    const ids = [...new Set(productIds)].sort((a, b) => a - b);
    const known = new Set((await this.catalog.getMany(ids)).map((product) => product.id));
    for (const id of ids) if (!known.has(id)) throw notFound('product', id);
    return inTransaction(this.db, async (tx) => {
      const changed = skip
        ? await tx
            .insert(posHallSkips)
            .values(ids.map((productId) => ({ productId, createdBy: ctx.userId })))
            .onConflictDoNothing({ target: posHallSkips.productId })
            .returning({ productId: posHallSkips.productId })
        : await tx
            .delete(posHallSkips)
            .where(inArray(posHallSkips.productId, ids))
            .returning({ productId: posHallSkips.productId });
      await this.audit.recordMany(
        tx,
        ctx,
        changed.flatMap(({ productId }) =>
          productId === null
            ? []
            : [
                {
                  action: 'UPDATE' as const,
                  entity: 'pos_hall_skips',
                  entityId: productId,
                  after: { skip },
                },
              ],
        ),
      );
      return changed.length;
    });
  }
}
