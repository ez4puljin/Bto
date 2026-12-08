import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import type { StoreReceivingBatchStatus } from '@tugeel/shared/inventory';
import { and, desc, eq, gte, inArray, lt, lte, type SQL, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { DEFAULT_PAGE_LIMIT, decodeCursor, toPage } from '../../../common/pagination/page';
import {
  actorUserId,
  type AuthContext,
  AuditService,
  OrgService,
  ScopeService,
  UserNamesService,
} from '../../identity';
import { SuppliersService } from '../../partners';
import {
  goodsReceipts,
  storeReceivingBatches,
  storeReceivingLineCorrections,
  storeReceivingLines,
  storeReceivingStaffDaily,
  storeReceivings,
} from '../schema';
import { optionalText } from './support';

const MANAGE = 'inventory.store_receivings.manage';
const APPROVE = 'inventory.store_receivings.approve';
const PRICE_ALERTS = 'inventory.store_receivings.price_alerts';
const COSTS = 'inventory.costs.manage';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;

type BatchRow = typeof storeReceivingBatches.$inferSelect;

export interface StoreReceivingBatchInput {
  warehouseId: number;
  /** YYYY-MM-DD, the Ulaanbaatar day of the deliveries. */
  businessDate: string;
  note?: string | null;
}

export interface StoreReceivingBatchSummary {
  id: number;
  warehouseId: number;
  warehouseName: string;
  businessDate: string;
  note: string | null;
  status: StoreReceivingBatchStatus;
  createdByName: string | null;
  createdAt: Date;
  closedAt: Date | null;
  /** Suppliers entered (not cancelled). */
  supplierCount: number;
  /** Of them matched («Тулгасан»). */
  matchedCount: number;
  lineCount: number;
  totalAmount: Decimal;
}

export interface StoreReceivingBatchSupplier {
  /** The store receiving holding this supplier's goods. */
  receivingId: number;
  supplierId: number;
  supplierName: string;
  status: 'OPEN' | 'SUBMITTED' | 'APPROVED' | 'CANCELLED';
  supplierDocNo: string | null;
  lineCount: number;
  totalQtyBase: Decimal;
  totalAmount: Decimal;
  /** The sellers who entered its lines. */
  enteredByNames: string[];
  corrections: number;
  approvedAt: Date | null;
  approvedByName: string | null;
  receiptId: number | null;
  receiptNumber: string | null;
}

export interface StoreReceivingBatchDetail extends StoreReceivingBatchSummary {
  suppliers: StoreReceivingBatchSupplier[];
}

export interface StoreReceivingBatchQuery {
  status?: StoreReceivingBatchStatus;
  warehouseId?: number;
  cursor?: string;
  limit?: number;
}

export interface StoreReceivingStaffStat {
  userId: number;
  name: string;
  linesMatched: number;
  qtyMatched: Decimal;
  amountMatched: Decimal;
  linesCorrected: number;
  corrections: number;
  suppliersMatched: number;
}

export interface StoreReceivingStats {
  month: string;
  staff: StoreReceivingStaffStat[];
  days: { date: string; linesMatched: number; corrections: number; amountMatched: Decimal }[];
}

/**
 * The day's store receiving (ADR-0307): the floor organizer opens a batch for a day and a
 * supermarket place; sellers pick a supplier inside it and enter its goods (each supplier one
 * store receiving, ADR-0272's lines); the organizer matches each supplier against its delivery note
 * (`StoreReceivingsService.approve`), which posts its receipt, and closes the batch. The month's
 * work per person comes from `store_receiving_staff_daily`, kept for a later KPI system.
 */
@Injectable()
export class StoreReceivingBatchesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly org: OrgService,
    private readonly scope: ScopeService,
    private readonly suppliers: SuppliersService,
    private readonly userNames: UserNamesService,
  ) {}

  async list(
    ctx: AuthContext,
    query: StoreReceivingBatchQuery,
  ): Promise<{ data: StoreReceivingBatchSummary[]; nextCursor: string | null }> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const filters: SQL[] = [];
    const visible = await this.visibleWarehouses(ctx);
    if (visible !== null) {
      if (visible.length === 0) return { data: [], nextCursor: null };
      filters.push(inArray(storeReceivingBatches.warehouseId, visible));
    }
    if (query.status) filters.push(eq(storeReceivingBatches.status, query.status));
    if (query.warehouseId) filters.push(eq(storeReceivingBatches.warehouseId, query.warehouseId));
    const after = decodeCursor(query.cursor);
    if (typeof after?.id === 'number') filters.push(lt(storeReceivingBatches.id, after.id));
    const rows = await this.db
      .select()
      .from(storeReceivingBatches)
      .where(and(...filters))
      .orderBy(desc(storeReceivingBatches.id))
      .limit(limit + 1);
    const page = toPage(rows, limit, (row) => ({ id: row.id }));
    return { data: await this.summaries(this.db, page.data), nextCursor: page.nextCursor };
  }

  async get(
    ctx: AuthContext,
    id: number,
    executor: Db | Tx = this.db,
  ): Promise<StoreReceivingBatchDetail> {
    const row = await this.row(executor, id);
    this.assertVisible(ctx, row);
    const [summary] = await this.summaries(executor, [row]);
    if (!summary) throw notFound('store receiving batch', id);
    return { ...summary, suppliers: await this.suppliersOf(executor, id) };
  }

  async create(
    ctx: AuthContext,
    input: StoreReceivingBatchInput,
  ): Promise<StoreReceivingBatchDetail> {
    this.assertMayApprove(ctx);
    if (!DAY.test(input.businessDate)) {
      throw invalid('businessDate', 'date', 'a day as YYYY-MM-DD');
    }
    const note = optionalText(input.note) ?? null;
    if (note !== null && note.length > 500)
      throw invalid('note', 'tooLong', 'at most 500 characters');
    return inTransaction(this.db, async (tx) => {
      const warehouse = await this.org.getWarehouse(input.warehouseId, tx);
      if (warehouse.kind !== 'STORE' || warehouse.status !== 'ACTIVE') {
        throw invalid(
          'warehouseId',
          'store',
          'goods are received here only into a store warehouse',
        );
      }
      this.scope.assertCanWriteWarehouse(ctx, input.warehouseId);
      const [row] = await tx
        .insert(storeReceivingBatches)
        .values({
          warehouseId: input.warehouseId,
          businessDate: input.businessDate,
          note,
          createdBy: actorUserId(ctx),
        })
        .returning();
      if (!row) throw new Error('store receiving batch insert returned no row');
      await this.audit.record(tx, ctx, {
        action: 'CREATE',
        entity: 'store_receiving_batches',
        entityId: row.id,
        after: row,
      });
      return this.get(ctx, row.id, tx);
    });
  }

  /**
   * A seller (or the organizer) starts or joins a supplier inside an OPEN batch: its OPEN store
   * receiving, made the first time. Two sellers choosing the same supplier at once land in one.
   */
  async openSupplier(
    ctx: AuthContext,
    id: number,
    supplierId: number,
  ): Promise<{ receivingId: number }> {
    if (!ctx.permissions.has(MANAGE) && !ctx.permissions.has(APPROVE)) {
      throw new AppError('FORBIDDEN', 'store receivings are the sellers’ and organizers’', {
        permission: MANAGE,
      });
    }
    return inTransaction(this.db, async (tx) => {
      const batch = await this.lock(tx, id);
      this.scope.assertCanWriteWarehouse(ctx, batch.warehouseId);
      assertOpen(batch);
      const [existing] = await tx
        .select({ id: storeReceivings.id })
        .from(storeReceivings)
        .where(
          and(
            eq(storeReceivings.batchId, id),
            eq(storeReceivings.supplierId, supplierId),
            eq(storeReceivings.status, 'OPEN'),
          ),
        );
      if (existing) return { receivingId: existing.id };
      await this.suppliers.assertActive(tx, supplierId);
      const [row] = await tx
        .insert(storeReceivings)
        .values({
          warehouseId: batch.warehouseId,
          supplierId,
          batchId: id,
          note: batch.note,
          createdBy: actorUserId(ctx),
        })
        .returning();
      if (!row) throw new Error('store receiving insert returned no row');
      await this.audit.record(tx, ctx, {
        action: 'CREATE',
        entity: 'store_receivings',
        entityId: row.id,
        after: row,
      });
      await this.touch(tx, id);
      return { receivingId: row.id };
    });
  }

  /**
   * OPEN → CLOSED: every supplier with goods is matched; suppliers left empty are cancelled.
   */
  async close(ctx: AuthContext, id: number): Promise<StoreReceivingBatchDetail> {
    this.assertMayApprove(ctx);
    return inTransaction(this.db, async (tx) => {
      const batch = await this.lock(tx, id);
      this.scope.assertCanWriteWarehouse(ctx, batch.warehouseId);
      assertOpen(batch);
      const open = await this.openChildren(tx, id);
      if (open.some((child) => child.lines > 0)) {
        throw new AppError(
          'STORE_RECEIVING_BATCH_OPEN_SUPPLIERS',
          `batch ${id} has open suppliers`,
          {
            count: open.filter((child) => child.lines > 0).length,
          },
        );
      }
      await this.cancelChildren(
        tx,
        ctx,
        open.map((child) => child.id),
      );
      await this.finish(tx, ctx, batch, 'CLOSED');
      return this.get(ctx, id, tx);
    });
  }

  /** OPEN → CANCELLED while nothing in it is matched; its open suppliers are cancelled with it. */
  async cancel(ctx: AuthContext, id: number): Promise<StoreReceivingBatchDetail> {
    this.assertMayApprove(ctx);
    return inTransaction(this.db, async (tx) => {
      const batch = await this.lock(tx, id);
      this.scope.assertCanWriteWarehouse(ctx, batch.warehouseId);
      assertOpen(batch);
      const [matched] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(storeReceivings)
        .where(and(eq(storeReceivings.batchId, id), eq(storeReceivings.status, 'APPROVED')));
      if ((matched?.n ?? 0) > 0) {
        throw new AppError('STORE_RECEIVING_BATCH_STATUS', `batch ${id} has matched suppliers`, {
          status: 'MATCHED',
        });
      }
      const open = await this.openChildren(tx, id);
      await this.cancelChildren(
        tx,
        ctx,
        open.map((child) => child.id),
      );
      await this.finish(tx, ctx, batch, 'CANCELLED');
      return this.get(ctx, id, tx);
    });
  }

  /**
   * A month's work per person (ADR-0307) from the kept daily numbers: lines matched, their base
   * quantity and amount, lines the organizer corrected, and suppliers matched.
   */
  async stats(ctx: AuthContext, month: string): Promise<StoreReceivingStats> {
    if (!MONTH.test(month)) throw invalid('month', 'month', 'a month as YYYY-MM');
    if (
      !ctx.permissions.has(APPROVE) &&
      !ctx.permissions.has(PRICE_ALERTS) &&
      !ctx.permissions.has(COSTS)
    ) {
      throw new AppError('FORBIDDEN', 'the organizers read the receiving work', {
        permission: APPROVE,
      });
    }
    const from = `${month}-01`;
    const to = lastDayOf(month);
    const range = and(
      gte(storeReceivingStaffDaily.workDate, from),
      lte(storeReceivingStaffDaily.workDate, to),
    );
    const people = await this.db
      .select({
        userId: storeReceivingStaffDaily.userId,
        linesMatched: sql<number>`sum(${storeReceivingStaffDaily.linesMatched})::int`,
        qtyMatched: sql<string>`sum(${storeReceivingStaffDaily.qtyMatched})::text`,
        amountMatched: sql<string>`sum(${storeReceivingStaffDaily.amountMatched})::text`,
        linesCorrected: sql<number>`sum(${storeReceivingStaffDaily.linesCorrected})::int`,
        corrections: sql<number>`sum(${storeReceivingStaffDaily.corrections})::int`,
        suppliersMatched: sql<number>`sum(${storeReceivingStaffDaily.suppliersMatched})::int`,
      })
      .from(storeReceivingStaffDaily)
      .where(range)
      .groupBy(storeReceivingStaffDaily.userId);
    const days = await this.db
      .select({
        date: storeReceivingStaffDaily.workDate,
        linesMatched: sql<number>`sum(${storeReceivingStaffDaily.linesMatched})::int`,
        corrections: sql<number>`sum(${storeReceivingStaffDaily.corrections})::int`,
        amountMatched: sql<string>`sum(${storeReceivingStaffDaily.amountMatched})::text`,
      })
      .from(storeReceivingStaffDaily)
      .where(range)
      .groupBy(storeReceivingStaffDaily.workDate)
      .orderBy(storeReceivingStaffDaily.workDate);
    const names = await this.userNames.namesOf(people.map((row) => row.userId));
    return {
      month,
      staff: people
        .map((row) => ({
          userId: row.userId,
          name: names.get(row.userId) ?? '',
          linesMatched: row.linesMatched,
          qtyMatched: new Decimal(row.qtyMatched ?? 0),
          amountMatched: new Decimal(row.amountMatched ?? 0),
          linesCorrected: row.linesCorrected,
          corrections: row.corrections,
          suppliersMatched: row.suppliersMatched,
        }))
        .sort((a, b) => b.linesMatched - a.linesMatched || a.name.localeCompare(b.name)),
      days: days.map((row) => ({
        date: row.date,
        linesMatched: row.linesMatched,
        corrections: row.corrections,
        amountMatched: new Decimal(row.amountMatched ?? 0),
      })),
    };
  }

  // ------------------------------------------------------------------------------------------

  private async visibleWarehouses(ctx: AuthContext): Promise<number[] | null> {
    if (ctx.permissions.has(PRICE_ALERTS) || ctx.permissions.has(COSTS)) return null;
    return (await this.org.listWarehouses({ kind: 'STORE' }))
      .filter((warehouse) => this.scope.canWriteWarehouse(ctx, warehouse.id))
      .map((warehouse) => warehouse.id);
  }

  private assertVisible(ctx: AuthContext, row: BatchRow): void {
    if (ctx.permissions.has(PRICE_ALERTS) || ctx.permissions.has(COSTS)) return;
    if (!ctx.permissions.has(MANAGE) && !ctx.permissions.has(APPROVE)) {
      throw new AppError('FORBIDDEN', 'store receivings are the sellers’ and organizers’', {
        permission: MANAGE,
      });
    }
    this.scope.assertCanWriteWarehouse(ctx, row.warehouseId);
  }

  private assertMayApprove(ctx: AuthContext): void {
    if (!ctx.permissions.has(APPROVE)) {
      throw new AppError('FORBIDDEN', 'only the floor organizer opens and closes a receiving', {
        permission: APPROVE,
      });
    }
  }

  private async row(executor: Db | Tx, id: number): Promise<BatchRow> {
    const [row] = await executor
      .select()
      .from(storeReceivingBatches)
      .where(eq(storeReceivingBatches.id, id));
    if (!row) throw notFound('store receiving batch', id);
    return row;
  }

  private async lock(tx: Tx, id: number): Promise<BatchRow> {
    const [row] = await tx
      .select()
      .from(storeReceivingBatches)
      .where(eq(storeReceivingBatches.id, id))
      .for('update');
    if (!row) throw notFound('store receiving batch', id);
    return row;
  }

  private async touch(tx: Tx, id: number): Promise<void> {
    await tx
      .update(storeReceivingBatches)
      .set({ updatedAt: sql`now()` })
      .where(eq(storeReceivingBatches.id, id));
  }

  private async openChildren(tx: Tx, id: number): Promise<{ id: number; lines: number }[]> {
    const children = await tx
      .select({ id: storeReceivings.id })
      .from(storeReceivings)
      .where(
        and(
          eq(storeReceivings.batchId, id),
          inArray(storeReceivings.status, ['OPEN', 'SUBMITTED']),
        ),
      )
      .orderBy(storeReceivings.id)
      .for('update');
    if (children.length === 0) return [];
    const counts = new Map(
      (
        await tx
          .select({ id: storeReceivingLines.receivingId, lines: sql<number>`count(*)::int` })
          .from(storeReceivingLines)
          .where(
            inArray(
              storeReceivingLines.receivingId,
              children.map((child) => child.id),
            ),
          )
          .groupBy(storeReceivingLines.receivingId)
      ).map((row) => [row.id, row.lines]),
    );
    return children.map((child) => ({ id: child.id, lines: counts.get(child.id) ?? 0 }));
  }

  private async cancelChildren(tx: Tx, ctx: AuthContext, ids: readonly number[]): Promise<void> {
    for (const childId of ids) {
      await tx
        .update(storeReceivings)
        .set({ status: 'CANCELLED', updatedAt: sql`now()` })
        .where(eq(storeReceivings.id, childId));
      await this.audit.record(tx, ctx, {
        action: 'CANCEL',
        entity: 'store_receivings',
        entityId: childId,
      });
    }
  }

  private async finish(
    tx: Tx,
    ctx: AuthContext,
    batch: BatchRow,
    status: 'CLOSED' | 'CANCELLED',
  ): Promise<void> {
    await tx
      .update(storeReceivingBatches)
      .set({ status, closedAt: sql`now()`, closedBy: actorUserId(ctx), updatedAt: sql`now()` })
      .where(eq(storeReceivingBatches.id, batch.id));
    await this.audit.record(tx, ctx, {
      action: status === 'CLOSED' ? 'CLOSE' : 'CANCEL',
      entity: 'store_receiving_batches',
      entityId: batch.id,
      before: batch,
    });
  }

  private async summaries(
    executor: Db | Tx,
    rows: readonly BatchRow[],
  ): Promise<StoreReceivingBatchSummary[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const totals = new Map(
      (
        await executor
          .select({
            batchId: storeReceivings.batchId,
            suppliers: sql<number>`count(DISTINCT ${storeReceivings.id})
              FILTER (WHERE ${storeReceivings.status} <> 'CANCELLED')::int`,
            matched: sql<number>`count(DISTINCT ${storeReceivings.id})
              FILTER (WHERE ${storeReceivings.status} = 'APPROVED')::int`,
            lines: sql<number>`count(${storeReceivingLines.id})
              FILTER (WHERE ${storeReceivings.status} <> 'CANCELLED')::int`,
            amount: sql<string>`coalesce(sum(${storeReceivingLines.amount})
              FILTER (WHERE ${storeReceivings.status} <> 'CANCELLED'), 0)::text`,
          })
          .from(storeReceivings)
          .leftJoin(storeReceivingLines, eq(storeReceivingLines.receivingId, storeReceivings.id))
          .where(inArray(storeReceivings.batchId, ids))
          .groupBy(storeReceivings.batchId)
      ).map((row) => [row.batchId, row]),
    );
    const warehouseNames = new Map<number, string>();
    for (const warehouseId of new Set(rows.map((row) => row.warehouseId))) {
      warehouseNames.set(warehouseId, (await this.org.getWarehouse(warehouseId, executor)).name);
    }
    const names = await this.userNames.namesOf(
      [...new Set(rows.flatMap((row) => (row.createdBy === null ? [] : [row.createdBy])))],
      executor,
    );
    return rows.map((row) => {
      const total = totals.get(row.id);
      return {
        id: row.id,
        warehouseId: row.warehouseId,
        warehouseName: warehouseNames.get(row.warehouseId) ?? '',
        businessDate: row.businessDate,
        note: row.note,
        status: row.status,
        createdByName: row.createdBy === null ? null : (names.get(row.createdBy) ?? null),
        createdAt: row.createdAt,
        closedAt: row.closedAt,
        supplierCount: total?.suppliers ?? 0,
        matchedCount: total?.matched ?? 0,
        lineCount: total?.lines ?? 0,
        totalAmount: new Decimal(total?.amount ?? 0),
      };
    });
  }

  private async suppliersOf(
    executor: Db | Tx,
    batchId: number,
  ): Promise<StoreReceivingBatchSupplier[]> {
    const rows = await executor
      .select()
      .from(storeReceivings)
      .where(eq(storeReceivings.batchId, batchId))
      .orderBy(storeReceivings.id);
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const totals = new Map(
      (
        await executor
          .select({
            id: storeReceivingLines.receivingId,
            lines: sql<number>`count(*)::int`,
            qty: sql<string>`coalesce(sum(${storeReceivingLines.qtyBase}), 0)::text`,
            amount: sql<string>`coalesce(sum(${storeReceivingLines.amount}), 0)::text`,
            enteredBy: sql<
              (number | string)[]
            >`array_remove(array_agg(DISTINCT ${storeReceivingLines.enteredBy}), NULL)`,
          })
          .from(storeReceivingLines)
          .where(inArray(storeReceivingLines.receivingId, ids))
          .groupBy(storeReceivingLines.receivingId)
      ).map((row) => [row.id, row]),
    );
    const corrections = new Map(
      (
        await executor
          .select({
            id: storeReceivingLineCorrections.receivingId,
            n: sql<number>`count(*)::int`,
          })
          .from(storeReceivingLineCorrections)
          .where(inArray(storeReceivingLineCorrections.receivingId, ids))
          .groupBy(storeReceivingLineCorrections.receivingId)
      ).map((row) => [row.id, row.n]),
    );
    const receiptIds = rows.flatMap((row) => (row.receiptId === null ? [] : [row.receiptId]));
    const receiptNumbers = new Map(
      receiptIds.length === 0
        ? []
        : (
            await executor
              .select({ id: goodsReceipts.id, number: goodsReceipts.number })
              .from(goodsReceipts)
              .where(inArray(goodsReceipts.id, receiptIds))
          ).map((row) => [row.id, row.number]),
    );
    const supplierNames = new Map(
      (await this.suppliers.getMany([...new Set(rows.map((row) => row.supplierId))], executor)).map(
        (supplier) => [supplier.id, supplier.name],
      ),
    );
    const enteredIds = (id: number): number[] =>
      (totals.get(id)?.enteredBy ?? []).map((value) => Number.parseInt(String(value), 10));
    const userIds = new Set<number>();
    for (const row of rows) {
      for (const userId of enteredIds(row.id)) userIds.add(userId);
      if (row.approvedBy !== null) userIds.add(row.approvedBy);
    }
    const names = await this.userNames.namesOf([...userIds], executor);
    return rows.map((row) => {
      const total = totals.get(row.id);
      return {
        receivingId: row.id,
        supplierId: row.supplierId,
        supplierName: supplierNames.get(row.supplierId) ?? '',
        status: row.status,
        supplierDocNo: row.supplierDocNo,
        lineCount: total?.lines ?? 0,
        totalQtyBase: new Decimal(total?.qty ?? 0),
        totalAmount: new Decimal(total?.amount ?? 0),
        enteredByNames: enteredIds(row.id)
          .map((userId) => names.get(userId) ?? '')
          .filter((name) => name !== ''),
        corrections: corrections.get(row.id) ?? 0,
        approvedAt: row.approvedAt,
        approvedByName: row.approvedBy === null ? null : (names.get(row.approvedBy) ?? null),
        receiptId: row.receiptId,
        receiptNumber: row.receiptId === null ? null : (receiptNumbers.get(row.receiptId) ?? null),
      };
    });
  }
}

function assertOpen(batch: BatchRow): void {
  if (batch.status !== 'OPEN') {
    throw new AppError('STORE_RECEIVING_BATCH_STATUS', `batch ${batch.id} is ${batch.status}`, {
      status: batch.status,
    });
  }
}

/** The last day of a YYYY-MM month. */
function lastDayOf(month: string): string {
  const [year, mon] = month.split('-').map((part) => Number.parseInt(part, 10));
  const days = new Date(Date.UTC(year ?? 2000, mon ?? 1, 0)).getUTCDate();
  return `${month}-${String(days).padStart(2, '0')}`;
}
