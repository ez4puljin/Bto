import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import {
  TRANSFER_CHECK_LIMITS,
  TRANSFER_CHECKS_FROM,
  type TransferCheckState,
  type TransferCheckStatus,
} from '@tugeel/shared/sales';
import { addDays, businessDate, businessInstant, isIsoDate } from '@tugeel/shared/time';
import { and, asc, eq, type SQL, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { CatalogService } from '../../catalog';
import { AuditService, type AuthContext, OrgService, UserNamesService } from '../../identity';
import { TransfersService } from '../../inventory';
import { CustomersService } from '../../partners';
import {
  salesOrderLines,
  salesOrderPicks,
  salesOrders,
  salesPipelines,
  salesTransferCheckLines,
  salesTransferChecks,
} from '../schema';
import { SalesAccessService } from './sales-access.service';
import {
  type CorrectionInput,
  SalesTransferCorrectionsService,
} from './sales-transfer-corrections.service';

const CHECK = 'sales.transfers.check';
// Owner 2026-12-17: a part prepared as nothing needs no check, a product not sent is never
// counted, and no count passes what was sent.
/** A keeper confirms their warehouse's part with the picking right as well (ADR-0375 #4). */
const PICK = 'sales.orders.pick';
const ZERO = new Decimal(0);

type OrderRow = typeof salesOrders.$inferSelect;
type CheckRow = typeof salesTransferChecks.$inferSelect;

const int = (value: string | number): number =>
  typeof value === 'number' ? value : Number.parseInt(value, 10);
const at = (value: string | Date | null): Date | null =>
  value === null ? null : value instanceof Date ? value : new Date(value);

/** One transfer order's part from one warehouse, as the lists show it. */
export interface TransferCheckSummary {
  orderId: number;
  orderNumber: string | null;
  batchId: number | null;
  pipelineName: string;
  hallId: number;
  hallName: string;
  warehouseId: number;
  warehouseName: string;
  /** The order's customer: the hall's section that ordered. */
  customerName: string;
  orderedByName: string | null;
  deliveredAt: Date;
  state: TransferCheckState;
  lineCount: number;
  countedLines: number;
  /** Lines whose count is below / above what was sent. */
  shortLines: number;
  overLines: number;
  countedByName: string | null;
  countedAt: Date | null;
  confirmedByName: string | null;
  confirmedAt: Date | null;
  returnReason: string | null;
  /** Delivered before today and not closed yet. */
  late: boolean;
  /** What the caller may do: count (the hall's side) and confirm (the warehouse's side). */
  mayCount: boolean;
  mayConfirm: boolean;
}

export interface TransferCheckLine {
  productId: number;
  sku: string;
  name: string;
  unitName: string;
  /** What the order asked for of this warehouse, in base units. */
  orderedQty: Decimal;
  /** What the warehouse sent: its transfer as it holds now (a closed check keeps its own). */
  sentQty: Decimal;
  /** What the hall counted; null while not scanned. */
  arrivedQty: Decimal | null;
  countedByName: string | null;
  countedAt: Date | null;
}

export interface TransferCheckDetail extends TransferCheckSummary {
  lines: TransferCheckLine[];
  transferNumbers: string[];
}

export interface TransferCheckListQuery {
  /** An Ulaanbaatar day: the parts delivered that day. Without it: today's and every open one. */
  day?: string | undefined;
  /** Only the parts the caller has something to do on. */
  mine?: boolean | undefined;
}

interface PartRow extends Record<string, unknown> {
  order_id: string | number;
  warehouse_id: string | number;
  number: string | null;
  batch_id: string | number | null;
  customer_id: string | number;
  created_by: string | number | null;
  delivered_at: string | Date;
  pipeline_name: string;
  hall_id: string | number;
  check_id: string | number | null;
  status: TransferCheckStatus | null;
  counted_by: string | number | null;
  counted_at: string | Date | null;
  confirmed_by: string | number | null;
  confirmed_at: string | Date | null;
  return_reason: string | null;
  line_count: string | number;
  counted_lines: string | number;
  short_lines: string | number;
  over_lines: string | number;
}

/**
 * «Хөдөлгөөн тулгах» (ADR-0375). A transfer order's TRANSFER stage moves the prepared goods into
 * the hall at once (ADR-0125); afterwards the hall's seller checks each warehouse's part by scan.
 * An equal count closes the part; a difference waits for that warehouse's keeper, whose confirm
 * moves it as an ADR-0314 correction (a shortfall back into the warehouse, a surplus into the
 * hall), or who sends the count back with a reason. Every part delivered from
 * `TRANSFER_CHECKS_FROM` on with something sent is checked. Lock order: the
 * order row FOR UPDATE, then the check, then stock as the correction takes it.
 */
@Injectable()
export class SalesTransferChecksService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly access: SalesAccessService,
    private readonly catalog: CatalogService,
    private readonly org: OrgService,
    private readonly names: UserNamesService,
    private readonly customers: CustomersService,
    private readonly corrections: SalesTransferCorrectionsService,
    private readonly transfers: TransfersService,
  ) {}

  /** The parts of the caller's halls and warehouses: a day's, or today's with every open one. */
  async list(ctx: AuthContext, query: TransferCheckListQuery): Promise<TransferCheckSummary[]> {
    this.assertMayRead(ctx);
    const today = businessDate();
    const from = businessInstant(`${TRANSFER_CHECKS_FROM} 00:00:00`);
    let when: SQL;
    if (query.day !== undefined) {
      if (!isIsoDate(query.day)) throw invalid('day', 'date', 'a day as YYYY-MM-DD');
      const start = businessInstant(`${query.day} 00:00:00`);
      const end = businessInstant(`${addDays(query.day, 1)} 00:00:00`);
      when = sql`a.arrived_at >= ${start} AND a.arrived_at < ${end}`;
    } else {
      const start = businessInstant(`${today} 00:00:00`);
      when = sql`(a.arrived_at >= ${start} OR c.status IS DISTINCT FROM 'DONE')`;
    }
    const scope = ctx.writableWarehouseIds;
    const scoped =
      scope === null
        ? sql`TRUE`
        : scope.size === 0
          ? sql`FALSE`
          : sql`(p.transfer_warehouse_id = ANY(${sql.param([...scope])}::bigint[])
                 OR parts.warehouse_id = ANY(${sql.param([...scope])}::bigint[]))`;
    const rows = await this.partRows(
      this.db,
      sql`a.arrived_at >= ${from} AND ${when} AND ${scoped}`,
    );
    const list = await this.summaries(ctx, rows, today);
    const mine = query.mine === true ? list.filter((row) => this.hasWork(row)) : list;
    return mine.sort(
      (a, b) =>
        b.deliveredAt.getTime() - a.deliveredAt.getTime() ||
        b.orderId - a.orderId ||
        a.warehouseId - b.warehouseId,
    );
  }

  async get(ctx: AuthContext, orderId: number, warehouseId: number): Promise<TransferCheckDetail> {
    this.assertMayRead(ctx);
    return this.detail(this.db, ctx, orderId, warehouseId);
  }

  /**
   * The seller's counts as they scan, saved at once (the phone may die): `qty` null takes a count
   * back; a product the order did not have is added by its count and removed by a null or a 0.
   */
  saveCounts(
    ctx: AuthContext,
    orderId: number,
    warehouseId: number,
    lines: readonly { productId: number; qty: Decimal | null }[],
  ): Promise<TransferCheckDetail> {
    return inTransaction(this.db, async (tx) => {
      const { order, check } = await this.lockForCount(tx, ctx, orderId, warehouseId);
      if (lines.length > TRANSFER_CHECK_LIMITS.maxLines) {
        throw invalid('lines', 'max', `at most ${TRANSFER_CHECK_LIMITS.maxLines} lines`);
      }
      const existing = await tx
        .select()
        .from(salesTransferCheckLines)
        .where(eq(salesTransferCheckLines.checkId, check.id));
      for (const [index, line] of lines.entries()) {
        const row = existing.find((entry) => entry.productId === line.productId);
        // Owner 2026-12-17: a product the warehouse did not send is never counted; the keeper
        // takes it back and brings the ordered one.
        if (!row) {
          throw new AppError('TRANSFER_CHECK_NOT_ON_ORDER', 'the product was not sent', {
            productId: line.productId,
          });
        }
        if (line.qty !== null && (line.qty.isNegative() || line.qty.decimalPlaces() > 3)) {
          throw invalid(`lines.${index}.qty`, 'qty', 'zero or more, at most 3 decimals');
        }
        // Owner 2026-12-17: never more than was sent.
        if (line.qty !== null && line.qty.gt(row.sentQty)) {
          throw invalid(`lines.${index}.qty`, 'max', `at most ${row.sentQty.toFixed()}`);
        }
        await tx
          .update(salesTransferCheckLines)
          .set({
            arrivedQty: line.qty,
            countedBy: line.qty === null ? null : ctx.userId,
            countedAt: line.qty === null ? null : new Date(),
          })
          .where(eq(salesTransferCheckLines.id, row.id));
      }
      await tx
        .update(salesTransferChecks)
        .set({ status: 'COUNTING', updatedAt: new Date() })
        .where(eq(salesTransferChecks.id, check.id));
      return this.detail(tx, ctx, order.id, warehouseId);
    });
  }

  /**
   * The seller's «Батлах»: every line not scanned is «ирээгүй» (0). A part that agrees with what
   * was sent is closed; a difference waits for the warehouse's keeper.
   */
  submit(ctx: AuthContext, orderId: number, warehouseId: number): Promise<TransferCheckDetail> {
    return inTransaction(this.db, async (tx) => {
      const { order, check } = await this.lockForCount(tx, ctx, orderId, warehouseId);
      await tx
        .update(salesTransferCheckLines)
        .set({ arrivedQty: ZERO, countedBy: ctx.userId, countedAt: new Date() })
        .where(
          and(
            eq(salesTransferCheckLines.checkId, check.id),
            sql`${salesTransferCheckLines.arrivedQty} IS NULL`,
          ),
        );
      const sent = await this.sentNow(tx, ctx, order, warehouseId);
      const lines = await tx
        .select()
        .from(salesTransferCheckLines)
        .where(eq(salesTransferCheckLines.checkId, check.id));
      const differs = lines.some(
        (line) => !(line.arrivedQty ?? ZERO).eq(sent.get(line.productId) ?? ZERO),
      );
      const status: TransferCheckStatus = differs ? 'COUNTED' : 'DONE';
      await tx
        .update(salesTransferChecks)
        .set({
          status,
          countedBy: ctx.userId,
          countedAt: new Date(),
          returnReason: null,
          updatedAt: new Date(),
        })
        .where(eq(salesTransferChecks.id, check.id));
      await this.audit.record(tx, ctx, {
        action: 'CHECK_TRANSFER',
        entity: 'sales_orders',
        entityId: order.id,
        after: {
          number: order.number,
          warehouseId,
          status,
          lines: lines.map((line) => ({
            productId: line.productId,
            sent: (sent.get(line.productId) ?? ZERO).toFixed(),
            arrived: (line.arrivedQty ?? ZERO).toFixed(),
          })),
        },
      });
      return this.detail(tx, ctx, order.id, warehouseId);
    });
  }

  /**
   * The keeper's confirm of a counted difference: the counted quantities become what the order
   * moved, through the ADR-0314 correction (a shortfall back from the hall's floor into the
   * warehouse, a surplus from the warehouse onto it), noted with `note`.
   */
  confirm(
    ctx: AuthContext,
    orderId: number,
    warehouseId: number,
    note: string,
  ): Promise<TransferCheckDetail> {
    return inTransaction(this.db, async (tx) => {
      const text = note.trim();
      if (text.length < 1 || text.length > TRANSFER_CHECK_LIMITS.maxReason) {
        throw invalid('note', 'length', 'a note for the correction');
      }
      const { order, check } = await this.lockForKeeper(tx, ctx, orderId, warehouseId);
      const lines = await tx
        .select()
        .from(salesTransferCheckLines)
        .where(eq(salesTransferCheckLines.checkId, check.id));
      const detail = await this.corrections.detailInTx(tx, ctx, order);
      const pushes = (detail?.transfers ?? []).filter(
        (transfer) => transfer.sourceWarehouseId === warehouseId,
      );
      const input: CorrectionInput['lines'][number][] = [];
      for (const line of lines) {
        const arrived = line.arrivedQty ?? ZERO;
        const push = pushes.find((transfer) =>
          transfer.lines.some((entry) => entry.productId === line.productId),
        );
        const held = push?.lines.find((entry) => entry.productId === line.productId);
        if (push && held && !held.qty.eq(arrived)) {
          input.push({
            transferId: push.transferId,
            productId: line.productId,
            expectedQty: held.qty,
            qty: arrived,
          });
        }
      }
      let correctionIds: number[] = [];
      if (input.length > 0) {
        const posted = await this.corrections.postInTx(tx, ctx, order.id, {
          note: text,
          lines: input,
        });
        correctionIds = posted.postedIds;
      }
      await tx
        .update(salesTransferChecks)
        .set({
          status: 'DONE',
          confirmedBy: ctx.userId,
          confirmedAt: new Date(),
          correctionIds,
          updatedAt: new Date(),
        })
        .where(eq(salesTransferChecks.id, check.id));
      await this.audit.record(tx, ctx, {
        action: 'CONFIRM_TRANSFER_CHECK',
        entity: 'sales_orders',
        entityId: order.id,
        after: { number: order.number, warehouseId, note: text, correctionIds },
      });
      return this.detail(tx, ctx, order.id, warehouseId);
    });
  }

  /** The keeper sends the count back to the hall with a reason; the seller counts again. */
  returnCount(
    ctx: AuthContext,
    orderId: number,
    warehouseId: number,
    reason: string,
  ): Promise<TransferCheckDetail> {
    return inTransaction(this.db, async (tx) => {
      const text = reason.trim();
      if (text.length < 1 || text.length > TRANSFER_CHECK_LIMITS.maxReason) {
        throw invalid('reason', 'length', 'why the count goes back');
      }
      const { order, check } = await this.lockForKeeper(tx, ctx, orderId, warehouseId);
      await tx
        .update(salesTransferChecks)
        .set({
          status: 'RETURNED',
          returnReason: text,
          returnedBy: ctx.userId,
          returnedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(salesTransferChecks.id, check.id));
      await this.audit.record(tx, ctx, {
        action: 'RETURN_TRANSFER_CHECK',
        entity: 'sales_orders',
        entityId: order.id,
        after: { number: order.number, warehouseId, reason: text },
      });
      return this.detail(tx, ctx, order.id, warehouseId);
    });
  }

  // ---------------------------------------------------------------------------------------------

  /** The seller's side: the order locked, its check made at the first touch, open for counting. */
  private async lockForCount(
    tx: Tx,
    ctx: AuthContext,
    orderId: number,
    warehouseId: number,
  ): Promise<{ order: OrderRow; check: CheckRow }> {
    const { order, hallId } = await this.lockOrder(tx, ctx, orderId, warehouseId);
    if (!this.mayCount(ctx, hallId)) {
      throw new AppError('FORBIDDEN', 'the hall is outside the caller’s write scope', {
        reason: 'WAREHOUSE_SCOPE',
        warehouseId: hallId,
      });
    }
    let [check] = await tx
      .select()
      .from(salesTransferChecks)
      .where(
        and(
          eq(salesTransferChecks.orderId, order.id),
          eq(salesTransferChecks.warehouseId, warehouseId),
        ),
      )
      .for('update');
    if (!check) {
      const [made] = await tx
        .insert(salesTransferChecks)
        .values({ orderId: order.id, warehouseId, status: 'COUNTING', createdBy: ctx.userId })
        .returning();
      if (!made) throw new Error('transfer check insert returned no row');
      check = made;
      const expected = await this.expectedLines(tx, ctx, order, warehouseId);
      if (expected.length > 0) {
        await tx.insert(salesTransferCheckLines).values(
          expected.map((line) => ({
            checkId: made.id,
            productId: line.productId,
            sentQty: line.sentQty,
          })),
        );
      }
    }
    if (check.status !== 'COUNTING' && check.status !== 'RETURNED') {
      throw new AppError('TRANSFER_CHECK_STATE', `the check is ${check.status}`, {
        status: check.status,
      });
    }
    return { order, check };
  }

  /** The keeper's side: a counted difference of their warehouse. */
  private async lockForKeeper(
    tx: Tx,
    ctx: AuthContext,
    orderId: number,
    warehouseId: number,
  ): Promise<{ order: OrderRow; check: CheckRow }> {
    const { order } = await this.lockOrder(tx, ctx, orderId, warehouseId);
    if (!this.mayConfirm(ctx, warehouseId)) {
      throw new AppError('FORBIDDEN', 'the warehouse is outside the caller’s write scope', {
        reason: 'WAREHOUSE_SCOPE',
        warehouseId,
      });
    }
    const [check] = await tx
      .select()
      .from(salesTransferChecks)
      .where(
        and(
          eq(salesTransferChecks.orderId, order.id),
          eq(salesTransferChecks.warehouseId, warehouseId),
        ),
      )
      .for('update');
    if (!check || check.status !== 'COUNTED') {
      throw new AppError('TRANSFER_CHECK_STATE', 'the check waits for no confirmation', {
        status: check?.status ?? 'NOT_CHECKED',
      });
    }
    return { order, check };
  }

  /** The order FOR UPDATE: delivered by a TRANSFER pipeline since the start, with that warehouse. */
  private async lockOrder(
    tx: Tx,
    ctx: AuthContext,
    orderId: number,
    warehouseId: number,
  ): Promise<{ order: OrderRow; hallId: number }> {
    const [order] = await tx
      .select()
      .from(salesOrders)
      .where(eq(salesOrders.id, orderId))
      .for('update');
    if (!order) throw notFound('sales order', orderId);
    const hallId = await this.hallOf(tx, ctx, order, warehouseId);
    return { order, hallId };
  }

  private async hallOf(
    executor: Db | Tx,
    ctx: AuthContext,
    order: OrderRow,
    warehouseId: number,
  ): Promise<number> {
    const from = businessInstant(`${TRANSFER_CHECKS_FROM} 00:00:00`);
    const pipeline =
      order.pipelineId === null
        ? undefined
        : (await this.access.load(ctx, executor)).pipeline(order.pipelineId);
    // A part reaches the hall with its own push (ADR-0376) or with the whole order.
    const [pick] = await executor
      .select({ transferredAt: salesOrderPicks.transferredAt })
      .from(salesOrderPicks)
      .where(
        and(eq(salesOrderPicks.orderId, order.id), eq(salesOrderPicks.warehouseId, warehouseId)),
      );
    const arrivedAt =
      pick?.transferredAt ?? (order.status === 'DELIVERED' ? order.deliveredAt : null);
    if (
      !pipeline ||
      pipeline.kind !== 'TRANSFER' ||
      pipeline.transferWarehouseId === null ||
      arrivedAt === null ||
      arrivedAt < from
    ) {
      throw new AppError('TRANSFER_CHECK_NOT_FOUND', 'no transfer order to check', {
        orderId: order.id,
      });
    }
    const [part] = await executor
      .select({ id: salesOrderLines.id })
      .from(salesOrderLines)
      .where(
        and(eq(salesOrderLines.orderId, order.id), eq(salesOrderLines.warehouseId, warehouseId)),
      )
      .limit(1);
    if (!part) {
      const [check] = await executor
        .select({ id: salesTransferChecks.id })
        .from(salesTransferChecks)
        .where(
          and(
            eq(salesTransferChecks.orderId, order.id),
            eq(salesTransferChecks.warehouseId, warehouseId),
          ),
        );
      if (!check) {
        throw new AppError('TRANSFER_CHECK_NOT_FOUND', 'the order has no part of that warehouse', {
          orderId: order.id,
        });
      }
    }
    return pipeline.transferWarehouseId;
  }

  private assertMayRead(ctx: AuthContext): void {
    if (!ctx.permissions.has(CHECK) && !ctx.permissions.has(PICK)) {
      throw new AppError('FORBIDDEN', 'the transfer checks need a right', {
        permission: CHECK,
      });
    }
  }

  private mayCount(ctx: AuthContext, hallId: number): boolean {
    return (
      ctx.permissions.has(CHECK) &&
      (ctx.writableWarehouseIds === null || ctx.writableWarehouseIds.has(hallId))
    );
  }

  private mayConfirm(ctx: AuthContext, warehouseId: number): boolean {
    return (
      (ctx.permissions.has(CHECK) || ctx.permissions.has(PICK)) &&
      (ctx.writableWarehouseIds === null || ctx.writableWarehouseIds.has(warehouseId))
    );
  }

  private hasWork(row: TransferCheckSummary): boolean {
    if (row.state === 'COUNTED') return row.mayConfirm;
    if (row.state === 'DONE') return false;
    return row.mayCount;
  }

  /** What the warehouse's transfers of the order hold now, by product (base units). */
  private async sentNow(
    executor: Db | Tx,
    ctx: AuthContext,
    order: OrderRow,
    warehouseId: number,
  ): Promise<Map<number, Decimal>> {
    const detail = await this.corrections.detailInTx(executor, ctx, order);
    const sent = new Map<number, Decimal>();
    for (const transfer of detail?.transfers ?? []) {
      if (transfer.sourceWarehouseId !== warehouseId) continue;
      for (const line of transfer.lines) {
        sent.set(line.productId, (sent.get(line.productId) ?? ZERO).plus(line.qty));
      }
    }
    return sent;
  }

  /** The part's products: what the warehouse sent (more than 0), with what the order asked. */
  private async expectedLines(
    executor: Db | Tx,
    ctx: AuthContext,
    order: OrderRow,
    warehouseId: number,
  ): Promise<{ productId: number; sentQty: Decimal; orderedQty: Decimal }[]> {
    const sent = await this.sentNow(executor, ctx, order, warehouseId);
    const ordered = new Map<number, Decimal>();
    const lines = await executor
      .select({ productId: salesOrderLines.productId, qtyBase: salesOrderLines.qtyBase })
      .from(salesOrderLines)
      .where(
        and(eq(salesOrderLines.orderId, order.id), eq(salesOrderLines.warehouseId, warehouseId)),
      )
      .orderBy(asc(salesOrderLines.lineNo));
    for (const line of lines) {
      ordered.set(line.productId, (ordered.get(line.productId) ?? ZERO).plus(line.qtyBase));
    }
    // Owner 2026-12-17: what was prepared as 0 is not checked.
    return [...sent]
      .filter(([, qty]) => qty.gt(0))
      .map(([productId, qty]) => ({
        productId,
        sentQty: qty,
        orderedQty: ordered.get(productId) ?? ZERO,
      }));
  }

  private async detail(
    executor: Db | Tx,
    ctx: AuthContext,
    orderId: number,
    warehouseId: number,
  ): Promise<TransferCheckDetail> {
    const [order] = await executor.select().from(salesOrders).where(eq(salesOrders.id, orderId));
    if (!order) throw notFound('sales order', orderId);
    const hallId = await this.hallOf(executor, ctx, order, warehouseId);
    const scope = ctx.writableWarehouseIds;
    if (scope !== null && !scope.has(hallId) && !scope.has(warehouseId)) {
      throw new AppError('FORBIDDEN', 'neither side of the check is in the caller’s scope', {
        reason: 'WAREHOUSE_SCOPE',
        warehouseId,
      });
    }
    const rows = await this.partRows(
      executor,
      sql`o.id = ${order.id} AND parts.warehouse_id = ${warehouseId}`,
    );
    const [summary] = await this.summaries(ctx, rows, businessDate(), executor);
    if (!summary) throw notFound('transfer check', orderId);

    const expected = await this.expectedLines(executor, ctx, order, warehouseId);
    const [check] = await executor
      .select()
      .from(salesTransferChecks)
      .where(
        and(
          eq(salesTransferChecks.orderId, order.id),
          eq(salesTransferChecks.warehouseId, warehouseId),
        ),
      );
    const stored = check
      ? await executor
          .select()
          .from(salesTransferCheckLines)
          .where(eq(salesTransferCheckLines.checkId, check.id))
          .orderBy(asc(salesTransferCheckLines.id))
      : [];
    const closed = check?.status === 'DONE';
    const productIds = [
      ...new Set([...expected.map((line) => line.productId), ...stored.map((l) => l.productId)]),
    ];
    const products = new Map(
      (await this.catalog.getMany(productIds, executor)).map((p) => [p.id, p]),
    );
    const counters = await this.names.namesOf(
      stored.map((line) => line.countedBy).filter((id): id is number => id !== null),
      executor,
    );
    const lines: TransferCheckLine[] = productIds.map((productId) => {
      const want = expected.find((line) => line.productId === productId);
      const own = stored.find((line) => line.productId === productId);
      const product = products.get(productId);
      return {
        productId,
        sku: product?.sku ?? '',
        name: product?.name ?? '',
        unitName: product?.baseUnit.uomName ?? '',
        orderedQty: want?.orderedQty ?? ZERO,
        sentQty: closed && own ? own.sentQty : (want?.sentQty ?? own?.sentQty ?? ZERO),
        arrivedQty: own?.arrivedQty ?? null,
        countedByName: own?.countedBy ? (counters.get(own.countedBy) ?? null) : null,
        countedAt: own?.countedAt ?? null,
      };
    });
    const numbers = (await this.transfers.pushesNoted(order.number ?? '', executor))
      .filter((transfer) => transfer.sourceWarehouseId === warehouseId)
      .map((transfer) => transfer.number ?? '')
      .filter((number) => number !== '');
    return { ...summary, lines, transferNumbers: numbers };
  }

  /**
   * One row per order and source warehouse that reached the hall, with its check's figures (`where`
   * over o, p, parts, a, c): a part arrives with its own push (ADR-0376) or with the order's
   * TRANSFER stage; `a.arrived_at` is when.
   */
  private async partRows(executor: Db | Tx, where: SQL): Promise<PartRow[]> {
    const { rows } = await executor.execute<PartRow>(sql`
      SELECT o.id AS order_id, parts.warehouse_id, o.number, o.batch_id, o.customer_id,
             o.created_by, a.arrived_at AS delivered_at, p.name AS pipeline_name,
             p.transfer_warehouse_id AS hall_id, c.id AS check_id, c.status, c.counted_by,
             c.counted_at, c.confirmed_by, c.confirmed_at, c.return_reason,
             coalesce(f.line_count, parts.line_count) AS line_count,
             coalesce(f.counted_lines, 0) AS counted_lines,
             coalesce(f.short_lines, 0) AS short_lines,
             coalesce(f.over_lines, 0) AS over_lines
        FROM ${salesOrders} o
        JOIN ${salesPipelines} p ON p.id = o.pipeline_id AND p.kind = 'TRANSFER'
             AND p.transfer_warehouse_id IS NOT NULL
        JOIN LATERAL (
              SELECT l.warehouse_id, count(DISTINCT l.product_id) AS line_count
                FROM ${salesOrderLines} l
               WHERE l.order_id = o.id AND l.qty_delivered > 0
               GROUP BY l.warehouse_id
              UNION
              SELECT x.warehouse_id, 0 FROM ${salesTransferChecks} x
               WHERE x.order_id = o.id
                 AND NOT EXISTS (SELECT 1 FROM ${salesOrderLines} l2
                                  WHERE l2.order_id = o.id AND l2.warehouse_id = x.warehouse_id
                                    AND l2.qty_delivered > 0)
             ) parts ON TRUE
        LEFT JOIN ${salesOrderPicks} pk ON pk.order_id = o.id AND pk.warehouse_id = parts.warehouse_id
        CROSS JOIN LATERAL (
              SELECT CASE WHEN pk.transferred_at IS NOT NULL THEN pk.transferred_at
                          WHEN o.status = 'DELIVERED' THEN o.delivered_at END AS arrived_at
             ) a
        LEFT JOIN ${salesTransferChecks} c ON c.order_id = o.id AND c.warehouse_id = parts.warehouse_id
        LEFT JOIN LATERAL (
              SELECT count(*) AS line_count,
                     count(*) FILTER (WHERE cl.arrived_qty IS NOT NULL) AS counted_lines,
                     count(*) FILTER (WHERE cl.arrived_qty < cl.sent_qty) AS short_lines,
                     count(*) FILTER (WHERE cl.arrived_qty > cl.sent_qty) AS over_lines
                FROM ${salesTransferCheckLines} cl WHERE cl.check_id = c.id
             ) f ON c.id IS NOT NULL
       WHERE a.arrived_at IS NOT NULL AND ${where}
       ORDER BY a.arrived_at DESC, o.id DESC, parts.warehouse_id
       LIMIT 1000
    `);
    return rows;
  }

  private async summaries(
    ctx: AuthContext,
    rows: readonly PartRow[],
    today: string,
    executor: Db | Tx = this.db,
  ): Promise<TransferCheckSummary[]> {
    if (rows.length === 0) return [];
    const warehouses = new Map(
      (await this.org.listWarehouses({}, executor)).map((w) => [w.id, w.name]),
    );
    const customers = new Map(
      (
        await this.customers.getMany(
          [...new Set(rows.map((row) => int(row.customer_id)))],
          executor,
        )
      ).map((customer) => [customer.id, customer.name]),
    );
    const userIds = rows.flatMap((row) =>
      [row.created_by, row.counted_by, row.confirmed_by]
        .filter((value): value is string | number => value !== null)
        .map(int),
    );
    const names = await this.names.namesOf([...new Set(userIds)], executor);
    const nameOf = (value: string | number | null) =>
      value === null ? null : (names.get(int(value)) ?? null);
    const todayStart = businessInstant(`${today} 00:00:00`);
    return rows.map((row) => {
      const hallId = int(row.hall_id);
      const warehouseId = int(row.warehouse_id);
      const deliveredAt = at(row.delivered_at) ?? new Date(0);
      const state: TransferCheckState = row.status ?? 'NOT_CHECKED';
      return {
        orderId: int(row.order_id),
        orderNumber: row.number,
        batchId: row.batch_id === null ? null : int(row.batch_id),
        pipelineName: row.pipeline_name,
        hallId,
        hallName: warehouses.get(hallId) ?? '',
        warehouseId,
        warehouseName: warehouses.get(warehouseId) ?? '',
        customerName: customers.get(int(row.customer_id)) ?? '',
        orderedByName: nameOf(row.created_by),
        deliveredAt,
        state,
        lineCount: int(row.line_count),
        countedLines: int(row.counted_lines),
        shortLines: int(row.short_lines),
        overLines: int(row.over_lines),
        countedByName: nameOf(row.counted_by),
        countedAt: at(row.counted_at),
        confirmedByName: nameOf(row.confirmed_by),
        confirmedAt: at(row.confirmed_at),
        returnReason: row.return_reason,
        late: state !== 'DONE' && deliveredAt < todayStart,
        mayCount:
          (state === 'NOT_CHECKED' || state === 'COUNTING' || state === 'RETURNED') &&
          this.mayCount(ctx, hallId),
        mayConfirm: state === 'COUNTED' && this.mayConfirm(ctx, warehouseId),
      };
    });
  }
}
