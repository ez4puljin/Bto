import { Inject, Injectable } from '@nestjs/common';
import type { OrderStatus, StageAction } from '@tugeel/shared/sales';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { idIn } from '../../../common/db/days';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AuditService, type AuthContext } from '../../identity';
import { TransfersService } from '../../inventory';
import {
  orderStatusEvents,
  salesOrderLines,
  salesOrderPicks,
  salesOrders,
  salesPickBatches,
  salesPipelines,
  salesStageMoves,
  salesStages,
} from '../schema';
import type { TransferPaperTarget } from '../hooks';
import { isBoundKeeper, SalesAccessService } from './sales-access.service';
import { TransferPapersService } from './transfer-papers.service';

type OrderRow = typeof salesOrders.$inferSelect;

/** What the warehouse did to an order: its pick list printed, a part begun, every part done. */
export type AdvanceStep = 'PRINTED' | 'PICKING' | 'PREPARED';

type StageRow = Pick<typeof salesStages.$inferSelect, 'id' | 'action' | 'printPickList'>;

/**
 * The stages a card may pass or enter by itself: none that sells, transfers or cancels. A hall
 * movement whose goods are all in the hall is the one exception (`closeInTx`).
 */
const PASSABLE: ReadonlySet<StageAction> = new Set<StageAction>(['NONE', 'CONFIRM', 'PICK']);

/** The orders a warehouse works on: confirmed, not sold yet. */
const OPEN_ORDERS: readonly OrderStatus[] = ['CONFIRMED', 'PICKING', 'PACKED'];

/**
 * A card moves forward by itself while its order is prepared (ADR-0399, owner 2026-12-25): into the
 * stage its pipeline names for the step. Only forward, never past or into a stage that sells,
 * transfers or cancels: those stay a person's press, as does every move back. Only a hall movement
 * ends by itself (ADR-0413): its goods left warehouse by warehouse already. The caller holds the
 * order FOR UPDATE; the row it passes is kept in step with what is written.
 */
@Injectable()
export class SalesCardAdvanceService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly access: SalesAccessService,
    private readonly transfers: TransfersService,
    private readonly papers: TransferPapersService,
  ) {}

  /**
   * A keeper's pick lists hold their own warehouse's goods alone (ADR-0415): when their press sends
   * orders to be prepared, the lists of the other warehouses' open parts are asked for here, on those
   * warehouses' printers or, without one, on the lead's PC (ADR-0411). Nothing for anyone who prints
   * every part themselves.
   */
  async askOtherListsInTx(
    tx: Tx,
    ctx: AuthContext,
    orderIds: readonly number[],
    batchId: number | null,
  ): Promise<void> {
    if (!isBoundKeeper(ctx)) return;
    const access = await this.access.load(ctx, tx);
    const parts = await tx
      .select({
        orderId: salesOrderPicks.orderId,
        warehouseId: salesOrderPicks.warehouseId,
        pipelineId: salesOrders.pipelineId,
        createdBy: salesOrders.createdBy,
      })
      .from(salesOrderPicks)
      .innerJoin(salesOrders, eq(salesOrders.id, salesOrderPicks.orderId))
      .where(
        and(
          idIn(salesOrderPicks.orderId, orderIds),
          sql`${salesOrderPicks.status} <> 'DONE'`,
          inArray(salesOrders.status, [...OPEN_ORDERS]),
        ),
      )
      .orderBy(asc(salesOrderPicks.orderId), asc(salesOrderPicks.warehouseId));
    const others = parts.filter((part) => {
      const seen = access.warehousesOn(part);
      return seen !== null && !seen.has(part.warehouseId);
    });
    // A batch has one list a warehouse, whichever of its orders has goods there.
    const papers =
      batchId === null
        ? others
        : [...new Map([...others].reverse().map((part) => [part.warehouseId, part])).values()];
    await this.papers.requestInTx(
      tx,
      ctx.userId,
      papers.map((part) => ({
        orderId: part.orderId,
        batchId,
        warehouseId: part.warehouseId,
        kind: 'PICK_LIST' as const,
        target: 'WAREHOUSE' as const,
      })),
    );
  }

  /** One order's card. A batch's order moves with its batch (`batchInTx`), never alone. */
  async advanceInTx(tx: Tx, ctx: AuthContext, order: OrderRow, step: AdvanceStep): Promise<void> {
    if (order.batchId !== null) return;
    if (step === 'PREPARED' && (await this.closeInTx(tx, ctx, [order]))) return;
    await this.move(tx, ctx, order, step);
  }

  /**
   * A hall movement sent to the warehouses — urgent (ADR-0411), or the main load the lead sends
   * (ADR-0413): its pick lists print by themselves, so its card stands where a printed order does:
   * the pipeline's printed stage, else the first stage ahead that prints pick lists, else the one
   * that confirms.
   */
  async sentInTx(tx: Tx, ctx: AuthContext, order: OrderRow): Promise<void> {
    await this.move(tx, ctx, order, 'PRINTED', (stages, from) => {
      const ahead = stages.slice(from + 1);
      return (
        ahead.find((stage) => stage.printPickList && PASSABLE.has(stage.action)) ??
        ahead.find((stage) => stage.action === 'CONFIRM')
      )?.id;
    });
  }

  /** The cards where printed orders stand, and a pick list asked of every warehouse. */
  async toWarehousesInTx(
    tx: Tx,
    ctx: AuthContext,
    members: readonly OrderRow[],
    batchId: number | null,
    target: TransferPaperTarget,
  ): Promise<void> {
    const ids = members.map((order) => order.id);
    // As the submit left them.
    const orders = await tx
      .select()
      .from(salesOrders)
      .where(idIn(salesOrders.id, ids))
      .orderBy(asc(salesOrders.id));
    for (const order of orders) await this.sentInTx(tx, ctx, order);
    const lines = await tx
      .select({
        warehouseId: salesOrderLines.warehouseId,
        orderId: sql<string>`min(${salesOrderLines.orderId})`,
      })
      .from(salesOrderLines)
      .where(idIn(salesOrderLines.orderId, ids))
      .groupBy(salesOrderLines.warehouseId)
      .orderBy(asc(salesOrderLines.warehouseId));
    await this.papers.requestInTx(
      tx,
      ctx.userId,
      lines.map((line) => ({
        orderId: Number.parseInt(line.orderId, 10),
        batchId,
        warehouseId: line.warehouseId,
        kind: 'PICK_LIST' as const,
        target,
      })),
    );
  }

  /**
   * A hall movement that is with the warehouses already becomes urgent (ADR-0418): a warehouse still
   * to finish its part gets the pick list it was never asked for (the order left a batch, or its
   * card was moved by hand). One that was asked is not printed twice.
   */
  async askMissingListsInTx(tx: Tx, ctx: AuthContext, orderId: number): Promise<void> {
    const parts = await tx
      .select({ warehouseId: salesOrderPicks.warehouseId })
      .from(salesOrderPicks)
      .where(and(eq(salesOrderPicks.orderId, orderId), sql`${salesOrderPicks.status} <> 'DONE'`))
      .orderBy(asc(salesOrderPicks.warehouseId));
    await this.papers.requestInTx(
      tx,
      ctx.userId,
      parts.map(({ warehouseId }) => ({
        orderId,
        batchId: null,
        warehouseId,
        kind: 'PICK_LIST' as const,
        target: 'WAREHOUSE' as const,
        once: true,
      })),
    );
  }

  /**
   * «Ачилтаар бэлдэх» (ADR-0280): the batch's cards together, by what its orders have reached — all
   * of them packed, or one of them begun. Read again here: the picks were written order by order.
   */
  async batchInTx(tx: Tx, ctx: AuthContext, batchId: number, printed = false): Promise<number[]> {
    const members = await tx
      .select()
      .from(salesOrders)
      .where(eq(salesOrders.batchId, batchId))
      .orderBy(asc(salesOrders.id))
      .for('update');
    if (members.length === 0 || members.some((order) => !OPEN_ORDERS.includes(order.status))) {
      return [];
    }
    const step: AdvanceStep | null = printed
      ? 'PRINTED'
      : members.every((order) => order.status === 'PACKED')
        ? 'PREPARED'
        : members.some((order) => order.status !== 'CONFIRMED')
          ? 'PICKING'
          : null;
    if (step === null) return [];
    if (step === 'PREPARED' && (await this.closeInTx(tx, ctx, members))) {
      return members.map((order) => order.id);
    }
    const moved: number[] = [];
    for (const order of members) {
      if (await this.move(tx, ctx, order, step)) moved.push(order.id);
    }
    return moved;
  }

  /**
   * Orders just taken out of a batch: their cards waited for the others, now each stands where its
   * own picking has brought it.
   */
  async leftBatchInTx(tx: Tx, ctx: AuthContext, orderIds: readonly number[]): Promise<void> {
    if (orderIds.length === 0) return;
    const orders = await tx
      .select()
      .from(salesOrders)
      .where(idIn(salesOrders.id, orderIds))
      .orderBy(asc(salesOrders.id))
      .for('update');
    for (const order of orders) {
      if (order.status === 'PACKED') await this.advanceInTx(tx, ctx, order, 'PREPARED');
      else if (order.status === 'PICKING') await this.advanceInTx(tx, ctx, order, 'PICKING');
    }
  }

  /**
   * The pick lists of these orders went to the printer. Someone of the warehouse's work moves their
   * cards by it, as by a start or a count, whatever the print stage's MOVE right; for anyone else,
   * and for an order not confirmed or not theirs to see, a print is only a print. A batch moves
   * when every one of its orders was printed. Returns the orders whose cards moved.
   */
  async printed(ctx: AuthContext, orderIds: readonly number[]): Promise<number[]> {
    if (
      !ctx.permissions.has('sales.orders.pick') &&
      !ctx.permissions.has('sales.orders.pickLead') &&
      !ctx.permissions.has('sales.orders.moveAny')
    ) {
      return [];
    }
    const ids = [...new Set(orderIds)].sort((a, b) => a - b);
    if (ids.length === 0) return [];
    const access = await this.access.load(ctx);
    const rows = (await this.db.select().from(salesOrders).where(idIn(salesOrders.id, ids))).filter(
      (row) => access.canSee(row),
    );
    const moved: number[] = [];
    for (const batchId of new Set(
      rows.flatMap((row) => (row.batchId === null ? [] : [row.batchId])),
    )) {
      moved.push(
        ...(await inTransaction(this.db, async (tx) => {
          // The batch, then its orders: the lock order of the batches' own service.
          await tx
            .select({ id: salesPickBatches.id })
            .from(salesPickBatches)
            .where(eq(salesPickBatches.id, batchId))
            .for('update');
          const members = await tx
            .select({ id: salesOrders.id })
            .from(salesOrders)
            .where(eq(salesOrders.batchId, batchId));
          if (!members.every((member) => ids.includes(member.id))) return [];
          const asked = await this.listsAsked(
            tx,
            members.map((member) => member.id),
          );
          const advanced = await this.batchInTx(tx, ctx, batchId, true);
          if (!asked) await this.askOtherListsInTx(tx, ctx, advanced, batchId);
          return advanced;
        })),
      );
    }
    for (const row of rows.filter((entry) => entry.batchId === null)) {
      const done = await inTransaction(this.db, async (tx) => {
        const [order] = await tx
          .select()
          .from(salesOrders)
          .where(eq(salesOrders.id, row.id))
          .for('update');
        if (!order || order.batchId !== null || !access.canSee(order)) return false;
        const asked = await this.listsAsked(tx, [row.id]);
        const advanced = await this.move(tx, ctx, order, 'PRINTED');
        if (advanced && !asked) await this.askOtherListsInTx(tx, ctx, [row.id], null);
        return advanced;
      });
      if (done) moved.push(row.id);
    }
    return moved.sort((a, b) => a - b);
  }

  /**
   * ADR-0413: hall movements whose every warehouse has sent its goods into the hall (ADR-0376) are
   * done: DELIVERED, their cards on the pipeline's TRANSFER stage. Nothing is posted, the parts'
   * own pushes did it. All of them or none: a batch ends as one. False when they are not of a
   * TRANSFER pipeline with such a stage ahead, or a part's prepared goods were not sent.
   */
  private async closeInTx(tx: Tx, ctx: AuthContext, orders: readonly OrderRow[]): Promise<boolean> {
    const pipelineId = orders[0]?.pipelineId ?? null;
    if (pipelineId === null) return false;
    if (
      orders.some(
        (order) =>
          order.status !== 'PACKED' ||
          order.pipelineId !== pipelineId ||
          order.stageId === null ||
          order.archivedAt !== null,
      )
    ) {
      return false;
    }
    const [pipeline] = await tx
      .select({ kind: salesPipelines.kind })
      .from(salesPipelines)
      .where(eq(salesPipelines.id, pipelineId))
      .for('share');
    if (pipeline?.kind !== 'TRANSFER') return false;
    const stages = await this.stagesOf(tx, pipelineId);
    const placed = orders.map((order) => {
      const from = stages.findIndex((stage) => stage.id === order.stageId);
      const to = stages.findIndex((stage, index) => index > from && stage.action === 'TRANSFER');
      return { order, stageId: from < 0 ? undefined : stages[to]?.id };
    });
    const ids = orders.map((order) => order.id);
    const [unsent] = await tx
      .select({ orderId: salesOrderPicks.orderId })
      .from(salesOrderPicks)
      .where(
        and(
          idIn(salesOrderPicks.orderId, ids),
          sql`(${salesOrderPicks.status} <> 'DONE' OR (${salesOrderPicks.transferId} IS NULL AND EXISTS (
            SELECT 1 FROM ${salesOrderLines}
             WHERE ${salesOrderLines.orderId} = ${salesOrderPicks.orderId}
               AND ${salesOrderLines.warehouseId} = ${salesOrderPicks.warehouseId}
               AND ${salesOrderLines.qtyPicked} > 0)))`,
        ),
      )
      .limit(1);
    if (unsent) return false;
    if (placed.some((entry) => entry.stageId === undefined)) return false;
    for (const { order, stageId } of placed) {
      if (stageId === undefined) continue;
      const numbers = (
        order.number === null ? [] : await this.transfers.pushesNoted(order.number, tx)
      )
        .map((transfer) => transfer.number)
        .filter((number) => number !== null);
      // A warehouse that sent nothing made no push: its lines are delivered as 0.
      await tx
        .update(salesOrderLines)
        .set({ qtyDelivered: sql`coalesce(qty_picked, 0)` })
        .where(and(eq(salesOrderLines.orderId, order.id), isNull(salesOrderLines.qtyDelivered)));
      await tx
        .update(salesOrders)
        .set({
          status: 'DELIVERED',
          deliveredAt: sql`now()`,
          deliveredBy: ctx.userId,
          stageId,
          stageEnteredAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(eq(salesOrders.id, order.id));
      await tx.insert(orderStatusEvents).values({
        orderId: order.id,
        fromStatus: 'PACKED',
        toStatus: 'DELIVERED',
        actorId: ctx.userId,
        reason: numbers.length > 0 ? numbers.join(', ') : null,
      });
      await tx.insert(salesStageMoves).values({
        orderId: order.id,
        fromStageId: order.stageId,
        toStageId: stageId,
        actorId: ctx.userId,
        auto: true,
      });
      await this.audit.record(tx, ctx, {
        action: 'TRANSFER',
        entity: 'sales_orders',
        entityId: order.id,
        before: { pipelineId, stageId: order.stageId },
        after: { number: order.number, stageId, transfers: numbers, auto: 'PREPARED' },
      });
      order.status = 'DELIVERED';
      order.stageId = stageId;
    }
    return true;
  }

  /** They stand on a stage that prints pick lists: the move into it asked for every warehouse's. */
  private async listsAsked(tx: Tx, orderIds: readonly number[]): Promise<boolean> {
    const [found] = await tx
      .select({ id: salesStages.id })
      .from(salesOrders)
      .innerJoin(salesStages, eq(salesStages.id, salesOrders.stageId))
      .where(and(idIn(salesOrders.id, orderIds), eq(salesStages.printPickList, true)))
      .limit(1);
    return found !== undefined;
  }

  private stagesOf(tx: Tx, pipelineId: number): Promise<StageRow[]> {
    return tx
      .select({
        id: salesStages.id,
        action: salesStages.action,
        printPickList: salesStages.printPickList,
      })
      .from(salesStages)
      .where(and(eq(salesStages.pipelineId, pipelineId), isNull(salesStages.archivedAt)))
      .orderBy(asc(salesStages.position), asc(salesStages.id));
  }

  private async move(
    tx: Tx,
    ctx: AuthContext,
    order: OrderRow,
    step: AdvanceStep,
    /** Where to when the pipeline names no stage for the step. */
    otherwise?: (stages: readonly StageRow[], from: number) => number | undefined,
  ): Promise<boolean> {
    if (order.pipelineId === null || order.stageId === null || order.archivedAt) return false;
    if (!OPEN_ORDERS.includes(order.status)) return false;
    const [pipeline] = await tx
      .select({
        PRINTED: salesPipelines.printedStageId,
        PICKING: salesPipelines.pickingStageId,
        PREPARED: salesPipelines.preparedStageId,
      })
      .from(salesPipelines)
      .where(eq(salesPipelines.id, order.pipelineId))
      .for('share');
    if (!pipeline || (pipeline[step] === null && !otherwise)) return false;
    const stages = await this.stagesOf(tx, order.pipelineId);
    const from = stages.findIndex((stage) => stage.id === order.stageId);
    const targetId = pipeline[step] ?? otherwise?.(stages, from);
    if (targetId === undefined) return false;
    const to = stages.findIndex((stage) => stage.id === targetId);
    if (from < 0 || to <= from) return false;
    // A confirmed order passes a confirming or picking stage with nothing left for it to do.
    const passed = stages.slice(from, to + 1).map((stage) => stage.action);
    if (passed.some((action) => !PASSABLE.has(action))) return false;
    // A picking stage starts the picking, as a card moved into it by hand does.
    if (stages[to]?.action === 'PICK' && order.status === 'CONFIRMED') {
      await tx.insert(orderStatusEvents).values({
        orderId: order.id,
        fromStatus: 'CONFIRMED',
        toStatus: 'PICKING',
        actorId: ctx.userId,
      });
      order.status = 'PICKING';
    }
    await tx
      .update(salesOrders)
      .set({
        status: order.status,
        stageId: targetId,
        stageEnteredAt: sql`now()`,
        updatedAt: sql`now()`,
      })
      .where(eq(salesOrders.id, order.id));
    await tx.insert(salesStageMoves).values({
      orderId: order.id,
      fromStageId: order.stageId,
      toStageId: targetId,
      actorId: ctx.userId,
      auto: true,
    });
    await this.audit.record(tx, ctx, {
      action: 'MOVE',
      entity: 'sales_orders',
      entityId: order.id,
      before: { pipelineId: order.pipelineId, stageId: order.stageId },
      after: { pipelineId: order.pipelineId, stageId: targetId, auto: step },
    });
    order.stageId = targetId;
    return true;
  }
}
