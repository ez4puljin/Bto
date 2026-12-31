import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import {
  BATCH_LIMITS,
  BATCH_STATUSES,
  type OrderStatus,
  type PickStatus,
  type PrintKind,
} from '@tugeel/shared/sales';
import { businessDate } from '@tugeel/shared/time';
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import { idIn } from '../../../common/db/days';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import {
  type Actor,
  AuditService,
  type AuthContext,
  OrgService,
  UserNamesService,
} from '../../identity';
import { salesOrderLines, salesOrderPicks, salesOrders, salesPickBatches } from '../schema';
import { pickWarehousesSql, SalesAccessService } from './sales-access.service';
import { type OrderDetail, SalesOrderQueryService } from './sales-order-query.service';
import { SalesCardAdvanceService } from './sales-card-advance.service';
import { type PartPickInput, SalesPicksService } from './sales-picks.service';
import { type ProductShelves, SalesOrdersService } from './sales-orders.service';
import { SalesPipelinesService } from './sales-pipelines.service';
import { TransferPapersService } from './transfer-papers.service';

type BatchRow = typeof salesPickBatches.$inferSelect;
type OrderRow = typeof salesOrders.$inferSelect;

/** An order of a batch, as the board, the print and the staff app name it. */
export interface BatchOrder {
  id: number;
  number: string | null;
  status: OrderStatus;
  customerName: string;
  createdById: number | null;
  createdByName: string | null;
  total: Decimal | null;
}

/** One orderer's share of a product in a warehouse: the order's line. */
export interface BatchShare {
  orderId: number;
  lineId: number;
  qtyBase: Decimal;
  /** Reserved (base units): what is picked unless the shelf is short. */
  qtyApproved: Decimal;
  qtyPicked: Decimal | null;
  /** What went into the hall or was sold, as edited since; null until then. */
  qtyDelivered: Decimal | null;
  /** The count confirmed before the part was opened again; null when never confirmed. */
  qtyPickedBefore: Decimal | null;
  /** The ordered quantity in the ordered unit, e.g. «2 хайрцаг». */
  qty: Decimal;
  unitName: string;
  freeQtyBase: Decimal | null;
}

/** A product of a warehouse's sheet: one row, the total to pick and each orderer's share. */
export interface BatchProduct {
  productId: number;
  productSku: string;
  productName: string;
  baseUnitName: string;
  qtyBase: Decimal;
  qtyApproved: Decimal;
  qtyPicked: Decimal | null;
  shares: BatchShare[];
}

/** A warehouse's part of the batch: the parts of every order in that warehouse together. */
export interface BatchWarehouse {
  warehouseId: number;
  warehouseName: string;
  /** OPEN when no part is taken, DONE when every part is, PICKING otherwise. */
  status: PickStatus;
  pickerNames: string[];
  /** The orders with goods in this warehouse, in the batch's order. */
  orderIds: number[];
  products: BatchProduct[];
}

export interface BatchDetail {
  id: number;
  pipelineId: number;
  pipelineName: string | null;
  stageId: number | null;
  stageName: string | null;
  createdByName: string | null;
  createdAt: Date;
  dissolvedAt: Date | null;
  orders: BatchOrder[];
  warehouses: BatchWarehouse[];
}

/** A batch's warehouse on the keeper's work list (the staff app). */
export interface BatchWork {
  batchId: number;
  warehouseId: number;
  warehouseName: string;
  status: PickStatus;
  pickerNames: string[];
  /** The caller holds a part of it being picked. */
  mine: boolean;
  orders: number;
  products: number;
  /** One of its orders is urgent (ADR-0409): it goes first. */
  urgent: boolean;
  stageName: string | null;
}

/** A product's shelves in a warehouse: the proposed one and those holding it. */
export interface BatchPickInfo extends ProductShelves {
  productId: number;
}

/** The statuses whose parts are still worked on. */
const OPEN_ORDERS: readonly OrderStatus[] = ['CONFIRMED', 'PICKING', 'PACKED'];

/**
 * «Ачилтаар бэлдэх» (ADR-0280): several orders of one stage prepared and moved together. Each
 * warehouse picks its goods of every order at once — one sheet, a product once with the total and
 * each orderer's share — and the batch moves over the stages as one card, the stage's action run
 * per order in one transaction (all or none). The orders stay whole and editable; a batch is never
 * deleted. Lock order: the batch row FOR UPDATE, then its orders by id (each through the orders'
 * own paths, which lock the order, then its parts).
 */
@Injectable()
export class SalesBatchesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly access: SalesAccessService,
    private readonly pipelines: SalesPipelinesService,
    private readonly orders: SalesOrdersService,
    private readonly picks: SalesPicksService,
    private readonly advance: SalesCardAdvanceService,
    private readonly queries: SalesOrderQueryService,
    private readonly names: UserNamesService,
    private readonly org: OrgService,
    private readonly papers: TransferPapersService,
  ) {}

  /** A new batch of these orders: one pipeline's stage, live, not in another batch. */
  async create(ctx: AuthContext, orderIds: readonly number[]): Promise<BatchDetail> {
    const ids = [...new Set(orderIds)].sort((a, b) => a - b);
    if (ids.length < BATCH_LIMITS.minOrders) {
      throw invalid('orderIds', 'min', `at least ${BATCH_LIMITS.minOrders} orders`);
    }
    if (ids.length > BATCH_LIMITS.maxOrders) {
      throw invalid('orderIds', 'max', `at most ${BATCH_LIMITS.maxOrders} orders`);
    }
    const batchId = await inTransaction(this.db, async (tx) => {
      const rows = await this.lockJoining(ctx, tx, ids, null);
      const first = rows[0];
      if (!first?.pipelineId) throw invalid('orderIds', 'onBoard', 'orders on a board');
      const [batch] = await tx
        .insert(salesPickBatches)
        .values({ pipelineId: first.pipelineId, createdBy: ctx.userId })
        .returning();
      if (!batch) throw new Error('batch insert returned no row');
      await this.join(tx, batch.id, ids);
      await this.audit.record(tx, ctx, {
        action: 'CREATE',
        entity: 'sales_pick_batches',
        entityId: batch.id,
        after: { orderIds: ids, stageId: first.stageId },
      });
      return batch.id;
    });
    return this.detail(ctx, batchId);
  }

  /** More orders into a live batch: the batch's stage, not in another batch. */
  async add(ctx: AuthContext, id: number, orderIds: readonly number[]): Promise<BatchDetail> {
    const ids = [...new Set(orderIds)].sort((a, b) => a - b);
    if (ids.length === 0) throw invalid('orderIds', 'min', 'an order');
    await inTransaction(this.db, async (tx) => {
      const batch = await this.lockBatch(tx, id);
      const members = await this.membersOf(tx, id);
      if (members.length + ids.length > BATCH_LIMITS.maxOrders) {
        throw invalid('orderIds', 'max', `at most ${BATCH_LIMITS.maxOrders} orders`);
      }
      const stageId = members[0]?.stageId ?? null;
      await this.lockJoining(ctx, tx, ids, { pipelineId: batch.pipelineId, stageId });
      await this.join(tx, id, ids);
      await this.audit.record(tx, ctx, {
        action: 'BATCH_ADD',
        entity: 'sales_pick_batches',
        entityId: id,
        after: { orderIds: ids },
      });
    });
    return this.detail(ctx, id);
  }

  /** An order out of its batch; a batch left with one order is dissolved. */
  async remove(ctx: AuthContext, id: number, orderId: number): Promise<BatchDetail> {
    await inTransaction(this.db, async (tx) => {
      await this.lockBatch(tx, id);
      const members = await this.membersOf(tx, id);
      const member = members.find((order) => order.id === orderId);
      if (!member) throw notFound('order of the batch', orderId);
      await this.assertMayMove(ctx, tx, member);
      await this.leave(tx, [orderId]);
      if (members.length - 1 < BATCH_LIMITS.minOrders) {
        await this.leave(
          tx,
          members.filter((order) => order.id !== orderId).map((order) => order.id),
        );
        await this.markDissolved(tx, ctx, id);
        await this.advance.leftBatchInTx(
          tx,
          ctx,
          members.map((order) => order.id),
        );
      } else {
        await this.advance.leftBatchInTx(tx, ctx, [orderId]);
        // The one taken out may be all the rest of the batch was waiting for.
        await this.advance.batchInTx(tx, ctx, id);
      }
      await this.audit.record(tx, ctx, {
        action: 'BATCH_REMOVE',
        entity: 'sales_pick_batches',
        entityId: id,
        after: { orderId },
      });
    });
    return this.detail(ctx, id);
  }

  /**
   * Every order out of the batch, each a card of its own again: it stays where it is, or stands
   * where its own picking has brought it (ADR-0399 #5).
   */
  async dissolve(ctx: AuthContext, id: number): Promise<void> {
    await inTransaction(this.db, async (tx) => {
      await this.lockBatch(tx, id);
      const members = await this.membersOf(tx, id);
      const first = members[0];
      if (first) await this.assertMayMove(ctx, tx, first);
      await this.leave(
        tx,
        members.map((order) => order.id),
      );
      await this.markDissolved(tx, ctx, id);
      await this.advance.leftBatchInTx(
        tx,
        ctx,
        members.map((order) => order.id),
      );
    });
  }

  /**
   * The batch to a stage: every order moved by the orders' own move, the stage's action run per
   * order (a confirmation, the picking, the sale or the transfer), all in one transaction — one
   * refusal moves none. A CANCEL stage cancels every order with the reason and ends the batch.
   */
  async move(
    ctx: AuthContext,
    id: number,
    input: { stageId: number; fromStageId?: number | null; reason?: string | null },
  ): Promise<{ batch: BatchDetail; print: PrintKind[]; orderIds: number[] }> {
    const result = await inTransaction(this.db, async (tx) => {
      await this.lockBatch(tx, id);
      const members = await this.membersOf(tx, id);
      if (members.length === 0) throw notFound('batch', id);
      const print = new Set<PrintKind>();
      for (const order of members) {
        try {
          for (const kind of await this.orders.moveInTx(tx, ctx, order.id, input, {
            inBatch: true,
          })) {
            print.add(kind);
          }
        } catch (error) {
          // Name the order that stopped the batch: the problem's params carry its number.
          if (error instanceof AppError) {
            throw new AppError(
              error.code,
              error.detail,
              { ...error.params, orderNumber: order.number ?? String(order.id) },
              error.errors,
            );
          }
          throw error;
        }
      }
      const left = await this.membersOf(tx, id);
      if (left.length === 0) await this.markDissolved(tx, ctx, id);
      else if (print.has('PICK_LIST')) {
        await this.advance.askOtherListsInTx(
          tx,
          ctx,
          left.map((order) => order.id),
          id,
        );
      }
      await this.audit.record(tx, ctx, {
        action: 'MOVE',
        entity: 'sales_pick_batches',
        entityId: id,
        after: { stageId: input.stageId, orderIds: members.map((order) => order.id) },
      });
      return { print: [...print], orderIds: members.map((order) => order.id) };
    });
    return { batch: await this.detail(ctx, id), ...result };
  }

  /**
   * A keeper takes the batch's part in their warehouse: every order's part there that is not done
   * is theirs (a lead takes over another picker's part too).
   */
  async take(ctx: AuthContext, id: number, warehouseId: number): Promise<BatchDetail> {
    await inTransaction(this.db, async (tx) => {
      await this.lockBatch(tx, id);
      const members = await this.membersOf(tx, id);
      let taken = 0;
      for (const order of members) {
        if (!OPEN_ORDERS.includes(order.status)) continue;
        if (await this.picks.takeForBatchInTx(tx, ctx, order.id, warehouseId)) taken += 1;
      }
      if (taken === 0) {
        throw new AppError('PICK_STATE_INVALID', 'nothing to take in this warehouse', {
          status: 'DONE',
        });
      }
      await this.advance.batchInTx(tx, ctx, id);
    });
    return this.detail(ctx, id);
  }

  /**
   * The batch's picked counts in a warehouse: every line of every order's part there named once
   * (each orderer's share of a product), each order's part picked through the picking by
   * warehouse — the goods into STAGING under the order's own document, its reservations consumed;
   * an order is PACKED when it was its last part. All parts or none.
   */
  async pick(
    ctx: AuthContext,
    id: number,
    warehouseId: number,
    input: readonly PartPickInput[],
  ): Promise<BatchDetail> {
    await inTransaction(this.db, async (tx) => {
      await this.lockBatch(tx, id);
      const members = await this.membersOf(tx, id);
      const byOrder = await this.picks.openLinesOfInTx(
        tx,
        members.map((order) => order.id),
        warehouseId,
      );
      const owner = new Map<number, number>();
      for (const [orderId, lineIds] of byOrder) {
        for (const lineId of lineIds) owner.set(lineId, orderId);
      }
      if (owner.size === 0) {
        throw new AppError('PICK_STATE_INVALID', 'nothing to pick in this warehouse', {
          status: 'DONE',
        });
      }
      const seen = new Set<number>();
      for (const [index, entry] of input.entries()) {
        if (!owner.has(entry.lineId)) {
          throw invalid(`lines.${index}.lineId`, 'ofPart', "a line of the warehouse's part");
        }
        if (seen.has(entry.lineId)) throw invalid(`lines.${index}.lineId`, 'unique', 'once');
        seen.add(entry.lineId);
      }
      if (seen.size !== owner.size) throw invalid('lines', 'complete', 'every line once');
      for (const order of members) {
        if (!byOrder.has(order.id)) continue;
        await this.picks.pickForBatchInTx(
          tx,
          ctx,
          order.id,
          warehouseId,
          input.filter((entry) => owner.get(entry.lineId) === order.id),
        );
      }
      await this.requestMovementInTx(tx, ctx, id, warehouseId, [...byOrder.keys()]);
      await this.advance.batchInTx(tx, ctx, id);
    });
    return this.detail(ctx, id);
  }

  /**
   * ADR-0413: a hall movement's batch leaves the warehouse on one document, its goods by who ordered
   * them, in the place of one per order; none when nothing was sent.
   */
  private async requestMovementInTx(
    tx: Tx,
    ctx: AuthContext,
    id: number,
    warehouseId: number,
    orderIds: readonly number[],
  ): Promise<void> {
    const [sent] = await tx
      .select({ orderId: salesOrderPicks.orderId })
      .from(salesOrderPicks)
      .where(
        and(
          idIn(salesOrderPicks.orderId, orderIds),
          eq(salesOrderPicks.warehouseId, warehouseId),
          isNotNull(salesOrderPicks.transferId),
        ),
      )
      .orderBy(asc(salesOrderPicks.orderId))
      .limit(1);
    if (!sent) return;
    await this.papers.requestInTx(tx, ctx.userId, [
      { orderId: sent.orderId, batchId: id, warehouseId, kind: 'MOVEMENT', target: null },
    ]);
  }

  /**
   * The shelves of a warehouse's products in the batch: the fixed one, else those holding the
   * product (the pick form's proposal per order line, ADR-0056 #5), once per product.
   */
  async pickInfo(
    ctx: Actor | AuthContext,
    id: number,
    warehouseId: number,
  ): Promise<BatchPickInfo[]> {
    const batch = await this.detail(ctx, id);
    const warehouse = batch.warehouses.find((entry) => entry.warehouseId === warehouseId);
    if (!warehouse) return [];
    const shelves = await this.orders.shelvesOf(
      warehouseId,
      warehouse.products.map((product) => product.productId),
    );
    return [...shelves].map(([productId, entry]) => ({ productId, ...entry }));
  }

  /** The keeper's batches: their warehouses' parts of live batches, not done or done today. */
  async work(ctx: AuthContext): Promise<BatchWork[]> {
    const access = await this.access.load(ctx);
    const today = businessDate();
    const rows = await this.db
      .select({
        batchId: salesOrders.batchId,
        orderId: salesOrders.id,
        stageId: salesOrders.stageId,
        warehouseId: salesOrderPicks.warehouseId,
        status: salesOrderPicks.status,
        pickerId: salesOrderPicks.pickerId,
        doneAt: salesOrderPicks.doneAt,
        urgent: salesOrders.urgent,
      })
      .from(salesOrderPicks)
      .innerJoin(salesOrders, eq(salesOrders.id, salesOrderPicks.orderId))
      .where(
        and(
          sql`${salesOrders.batchId} IS NOT NULL`,
          inArray(salesOrders.status, [...OPEN_ORDERS]),
          isNull(salesOrders.archivedAt),
          access.visibleSql(),
          pickWarehousesSql(ctx),
        ),
      )
      .orderBy(desc(salesOrders.batchId), asc(salesOrderPicks.warehouseId))
      .limit(2000);
    const groups = new Map<string, typeof rows>();
    for (const row of rows) {
      const key = `${row.batchId}:${row.warehouseId}`;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    const warehouseNames = await this.org.warehouseNames(rows.map((row) => row.warehouseId));
    const pickers = await this.names.namesOf(
      rows.flatMap((row) => (row.pickerId === null ? [] : [row.pickerId])),
    );
    const stageNames = new Map<number, string>();
    for (const row of rows) {
      if (row.stageId !== null && !stageNames.has(row.stageId)) {
        stageNames.set(row.stageId, access.stage(row.stageId)?.stage.name ?? '');
      }
    }
    const lineCounts = new Map<string, number[]>();
    if (rows.length > 0) {
      const lines = await this.db
        .select({
          orderId: salesOrderLines.orderId,
          warehouseId: salesOrderLines.warehouseId,
          productId: salesOrderLines.productId,
        })
        .from(salesOrderLines)
        .where(
          idIn(
            salesOrderLines.orderId,
            rows.map((row) => row.orderId),
          ),
        );
      for (const line of lines) {
        const key = `${line.orderId}:${line.warehouseId}`;
        lineCounts.set(key, [...(lineCounts.get(key) ?? []), line.productId]);
      }
    }
    const result: BatchWork[] = [];
    for (const group of groups.values()) {
      const first = group[0];
      if (!first || first.batchId === null) continue;
      const status = combined(group.map((row) => row.status));
      const doneToday = group.every((row) => row.doneAt !== null && ubDay(row.doneAt) === today);
      if (status === 'DONE' && !doneToday) continue;
      const products = new Set<number>();
      for (const row of group) {
        for (const productId of lineCounts.get(`${row.orderId}:${row.warehouseId}`) ?? []) {
          products.add(productId);
        }
      }
      result.push({
        batchId: first.batchId,
        warehouseId: first.warehouseId,
        warehouseName: warehouseNames.get(first.warehouseId) ?? String(first.warehouseId),
        status,
        pickerNames: uniqueNames(
          group.map((row) => row.pickerId),
          pickers,
        ),
        mine: group.some((row) => row.status === 'PICKING' && row.pickerId === ctx.userId),
        orders: new Set(group.map((row) => row.orderId)).size,
        products: products.size,
        urgent: group.some((row) => row.urgent),
        stageName: first.stageId === null ? null : (stageNames.get(first.stageId) ?? null),
      });
    }
    return [...result.filter((row) => row.urgent), ...result.filter((row) => !row.urgent)];
  }

  /**
   * The batch as the caller sees it: its orders and, per warehouse the caller sees, the products
   * once each with the total and every orderer's share. The system (an `Actor`) sees all of it.
   */
  async detail(ctx: Actor | AuthContext, id: number): Promise<BatchDetail> {
    const [batch] = await this.db
      .select()
      .from(salesPickBatches)
      .where(eq(salesPickBatches.id, id));
    if (!batch) throw notFound('batch', id);
    const access = await this.access.load(ctx);
    const pipeline = access.pipeline(batch.pipelineId);
    if (!pipeline || !access.pipelineRights(pipeline).view) throw notFound('batch', id);
    const members = await this.db
      .select({ id: salesOrders.id, createdBy: salesOrders.createdBy })
      .from(salesOrders)
      .where(eq(salesOrders.batchId, id))
      .orderBy(asc(salesOrders.id));
    const memberIds = members.map((row) => row.id);
    const authors = new Map(members.map((row) => [row.id, row.createdBy]));
    const details = await this.queries.batch(ctx, memberIds);
    const names = await this.names.namesOf(batch.createdBy === null ? [] : [batch.createdBy]);
    const stageId = details[0]?.stageId ?? null;
    return {
      id: batch.id,
      pipelineId: batch.pipelineId,
      pipelineName: pipeline.name,
      stageId,
      stageName: details[0]?.stageName ?? null,
      createdByName: batch.createdBy === null ? null : (names.get(batch.createdBy) ?? null),
      createdAt: batch.createdAt,
      dissolvedAt: batch.dissolvedAt,
      orders: details.map((order) => ({
        id: order.id,
        number: order.number,
        status: order.status,
        customerName: order.customerName,
        createdById: authors.get(order.id) ?? null,
        createdByName: order.createdByName,
        total: order.total,
      })),
      warehouses: warehousesOf(details),
    };
  }

  // -------------------------------------------------------------------------------------------

  /**
   * The orders that join a batch, FOR UPDATE in id order: seen by the caller, live, in one stage
   * (the batch's when it has one), in a joining status and in no batch; the caller may move cards
   * of that stage.
   */
  private async lockJoining(
    ctx: AuthContext,
    tx: Tx,
    ids: readonly number[],
    place: { pipelineId: number; stageId: number | null } | null,
  ): Promise<OrderRow[]> {
    const rows = await tx
      .select()
      .from(salesOrders)
      .where(idIn(salesOrders.id, ids))
      .orderBy(asc(salesOrders.id))
      .for('update');
    const access = await this.access.load(ctx, tx);
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const [index, id] of ids.entries()) {
      const row = byId.get(id);
      if (!row || !access.canSee(row)) throw notFound('sales order', id);
      if (row.archivedAt || !BATCH_STATUSES.includes(row.status)) {
        throw new AppError('ORDER_STATE_INVALID', `order ${row.number ?? id} is ${row.status}`, {
          status: row.status,
          expected: 'CONFIRMED',
        });
      }
      if (row.batchId !== null) {
        throw new AppError('ORDER_IN_BATCH', `order ${row.number ?? id} is in another batch`, {
          batchId: row.batchId,
          orderNumber: row.number ?? String(id),
        });
      }
      const pipelineId = place?.pipelineId ?? rows[0]?.pipelineId ?? null;
      const stageId = place ? (place.stageId ?? row.stageId) : (rows[0]?.stageId ?? null);
      if (row.pipelineId === null || row.pipelineId !== pipelineId || row.stageId !== stageId) {
        throw invalid(`orderIds.${index}`, 'sameStage', 'orders of one stage');
      }
    }
    const first = rows[0];
    if (first) await this.assertMayMove(ctx, tx, first);
    return rows;
  }

  /** The caller may move cards into the order's stage (the stage's MOVE right). */
  private async assertMayMove(ctx: AuthContext, tx: Tx, order: OrderRow): Promise<void> {
    if (order.stageId === null) throw invalid('orderIds', 'onBoard', 'orders on a board');
    const { rights } = await this.pipelines.stageFor(ctx, tx, order.stageId);
    if (!rights.move) {
      throw new AppError('FORBIDDEN', 'the stage does not let this role move cards', {
        stageId: order.stageId,
      });
    }
  }

  private async join(tx: Tx, batchId: number, ids: readonly number[]): Promise<void> {
    await tx
      .update(salesOrders)
      .set({ batchId, updatedAt: sql`now()` })
      .where(idIn(salesOrders.id, ids));
  }

  private async leave(tx: Tx, ids: readonly number[]): Promise<void> {
    if (ids.length === 0) return;
    await tx
      .update(salesOrders)
      .set({ batchId: null, updatedAt: sql`now()` })
      .where(idIn(salesOrders.id, ids));
  }

  private async markDissolved(tx: Tx, ctx: AuthContext, id: number): Promise<void> {
    await tx
      .update(salesPickBatches)
      .set({ dissolvedAt: sql`now()`, dissolvedBy: ctx.userId, updatedAt: sql`now()` })
      .where(and(eq(salesPickBatches.id, id), isNull(salesPickBatches.dissolvedAt)));
    await this.audit.record(tx, ctx, {
      action: 'DISSOLVE',
      entity: 'sales_pick_batches',
      entityId: id,
    });
  }

  /** The live batch FOR UPDATE. */
  private async lockBatch(tx: Tx, id: number): Promise<BatchRow> {
    const [batch] = await tx
      .select()
      .from(salesPickBatches)
      .where(eq(salesPickBatches.id, id))
      .for('update');
    if (!batch) throw notFound('batch', id);
    if (batch.dissolvedAt) {
      throw new AppError('BATCH_DISSOLVED', 'the batch was dissolved', { batchId: id });
    }
    return batch;
  }

  /** The batch's orders in id order (the lock order). */
  private membersOf(tx: Tx, id: number): Promise<OrderRow[]> {
    return tx
      .select()
      .from(salesOrders)
      .where(eq(salesOrders.batchId, id))
      .orderBy(asc(salesOrders.id));
  }
}

/** A batch's warehouse status from its orders' parts. */
function combined(statuses: readonly PickStatus[]): PickStatus {
  if (statuses.every((status) => status === 'DONE')) return 'DONE';
  if (statuses.every((status) => status === 'OPEN')) return 'OPEN';
  return 'PICKING';
}

function ubDay(value: Date): string {
  return businessDate(value);
}

function uniqueNames(ids: readonly (number | null)[], names: Map<number, string>): string[] {
  const seen = new Set<string>();
  for (const id of ids) {
    if (id === null) continue;
    const name = names.get(id);
    if (name) seen.add(name);
  }
  return [...seen];
}

/** The warehouses' sheets: per warehouse, each product once with its orderers' shares. */
export function warehousesOf(details: readonly OrderDetail[]): BatchWarehouse[] {
  const warehouses = new Map<number, BatchWarehouse>();
  for (const order of details) {
    for (const part of order.picks) {
      let entry = warehouses.get(part.warehouseId);
      if (!entry) {
        entry = {
          warehouseId: part.warehouseId,
          warehouseName: part.warehouseName,
          status: part.status,
          pickerNames: [],
          orderIds: [],
          products: [],
        };
        warehouses.set(part.warehouseId, entry);
      }
      entry.status = combined([entry.status, part.status]);
      if (part.pickerName && !entry.pickerNames.includes(part.pickerName)) {
        entry.pickerNames.push(part.pickerName);
      }
      if (!entry.orderIds.includes(order.id)) entry.orderIds.push(order.id);
    }
    for (const line of order.lines) {
      const entry = warehouses.get(line.warehouseId);
      if (!entry) continue;
      let product = entry.products.find((p) => p.productId === line.productId);
      if (!product) {
        product = {
          productId: line.productId,
          productSku: line.productSku,
          productName: line.productName,
          baseUnitName: line.baseUnitName,
          qtyBase: new Decimal(0),
          qtyApproved: new Decimal(0),
          qtyPicked: null,
          shares: [],
        };
        entry.products.push(product);
      }
      product.qtyBase = product.qtyBase.plus(line.qtyBase);
      product.qtyApproved = product.qtyApproved.plus(line.qtyApproved);
      if (line.qtyPicked !== null) {
        product.qtyPicked = (product.qtyPicked ?? new Decimal(0)).plus(line.qtyPicked);
      }
      product.shares.push({
        orderId: order.id,
        lineId: line.id,
        qtyBase: line.qtyBase,
        qtyApproved: line.qtyApproved,
        qtyPicked: line.qtyPicked,
        qtyDelivered: line.qtyDelivered,
        qtyPickedBefore: line.qtyPickedBefore,
        qty: line.qty,
        unitName: line.unitName,
        freeQtyBase: line.freeQtyBase,
      });
    }
  }
  const result = [...warehouses.values()].sort((a, b) =>
    a.warehouseName.localeCompare(b.warehouseName, 'mn'),
  );
  for (const entry of result) {
    entry.products.sort((a, b) => a.productName.localeCompare(b.productName, 'mn'));
  }
  return result;
}
