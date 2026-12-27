import { Inject, Injectable } from '@nestjs/common';
import type { OrderStatus, StageAction } from '@tugeel/shared/sales';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { idIn } from '../../../common/db/days';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AuditService, type AuthContext } from '../../identity';
import {
  orderStatusEvents,
  salesOrders,
  salesPickBatches,
  salesPipelines,
  salesStageMoves,
  salesStages,
} from '../schema';
import { SalesAccessService } from './sales-access.service';

type OrderRow = typeof salesOrders.$inferSelect;

/** What the warehouse did to an order: its pick list printed, a part begun, every part done. */
export type AdvanceStep = 'PRINTED' | 'PICKING' | 'PREPARED';

type StageRow = Pick<typeof salesStages.$inferSelect, 'id' | 'action' | 'printPickList'>;

/** The stages a card may pass or enter by itself: none that sells, transfers or cancels. */
const PASSABLE: ReadonlySet<StageAction> = new Set<StageAction>(['NONE', 'CONFIRM', 'PICK']);

/** The orders a warehouse works on: confirmed, not sold yet. */
const OPEN_ORDERS: readonly OrderStatus[] = ['CONFIRMED', 'PICKING', 'PACKED'];

/**
 * A card moves forward by itself while its order is prepared (ADR-0399, owner 2026-12-25): into the
 * stage its pipeline names for the step. Only forward, never past or into a stage that sells,
 * transfers or cancels: those stay a person's press, as does every move back. The caller holds the
 * order FOR UPDATE; the row it passes is kept in step with what is written.
 */
@Injectable()
export class SalesCardAdvanceService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly access: SalesAccessService,
  ) {}

  /** One order's card. A batch's order moves with its batch (`batchInTx`), never alone. */
  async advanceInTx(tx: Tx, ctx: AuthContext, order: OrderRow, step: AdvanceStep): Promise<void> {
    if (order.batchId === null) await this.move(tx, ctx, order, step);
  }

  /**
   * An urgent hall movement, sent and confirmed at once (ADR-0411): its pick lists print by
   * themselves, so its card stands where a printed order does: the pipeline's printed stage, else the
   * first stage ahead that prints pick lists, else the one that confirms.
   */
  async urgentInTx(tx: Tx, ctx: AuthContext, order: OrderRow): Promise<void> {
    await this.move(tx, ctx, order, 'PRINTED', (stages, from) => {
      const ahead = stages.slice(from + 1);
      return (
        ahead.find((stage) => stage.printPickList && PASSABLE.has(stage.action)) ??
        ahead.find((stage) => stage.action === 'CONFIRM')
      )?.id;
    });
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
          return this.batchInTx(tx, ctx, batchId, true);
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
        return this.move(tx, ctx, order, 'PRINTED');
      });
      if (done) moved.push(row.id);
    }
    return moved.sort((a, b) => a - b);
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
    const stages = await tx
      .select({
        id: salesStages.id,
        action: salesStages.action,
        printPickList: salesStages.printPickList,
      })
      .from(salesStages)
      .where(and(eq(salesStages.pipelineId, order.pipelineId), isNull(salesStages.archivedAt)))
      .orderBy(asc(salesStages.position), asc(salesStages.id));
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
