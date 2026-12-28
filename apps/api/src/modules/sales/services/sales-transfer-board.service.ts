import { Inject, Injectable } from '@nestjs/common';
import {
  BATCH_LIMITS,
  orderDueAt,
  type OrderStatus,
  type PickStatus,
  PREPARED_FOR_STATUSES,
} from '@tugeel/shared/sales';
import { businessDate } from '@tugeel/shared/time';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { idIn } from '../../../common/db/days';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { AuditService, type AuthContext, OrgService, UserNamesService } from '../../identity';
import type { TransferPaperTarget } from '../hooks';
import { salesOrderLines, salesOrderPicks, salesOrders, salesPickBatches } from '../schema';
import {
  type Access,
  type PipelineView,
  SalesAccessService,
  type StageView,
} from './sales-access.service';
import { SalesCardAdvanceService } from './sales-card-advance.service';
import { SalesOrdersService } from './sales-orders.service';
import { TransferPapersService } from './transfer-papers.service';

type OrderRow = typeof salesOrders.$inferSelect;

/** How many unfinished movements, and how many of today's finished ones, one answer holds. */
const OPEN_LIMIT = 1000;
const DONE_LIMIT = 300;

/** A hall's pipeline on the board. */
export interface TransferHall {
  pipelineId: number;
  name: string;
  /** Its main load is the caller's to send to the warehouses. */
  canSend: boolean;
}

/** An order nobody sent to the warehouses yet. */
export interface TransferWaiting {
  orderId: number;
  number: string | null;
  pipelineId: number;
  urgent: boolean;
  late: boolean;
  promisedAt: Date | null;
  createdById: number | null;
  createdByName: string | null;
  createdAt: Date;
  note: string | null;
  products: number;
  warehouseIds: number[];
}

/** An order inside a row. */
export interface TransferRowOrder {
  id: number;
  number: string | null;
  status: OrderStatus;
  createdById: number | null;
  createdByName: string | null;
}

/** A warehouse's part of a row. */
export interface TransferCell {
  warehouseId: number;
  status: PickStatus;
  pickerNames: string[];
  products: number;
  /** Once done: the products of which less than ordered was prepared. */
  short: number;
  /** Once done: whether any goods left at all. */
  sent: boolean;
  /** When the last of its parts was done. */
  doneAt: Date | null;
}

/** One line of the table: an order that goes alone, or a batch. */
export interface TransferRow {
  batchId: number | null;
  pipelineId: number;
  urgent: boolean;
  late: boolean;
  promisedAt: Date | null;
  /** When the seller sent the order, or the batch was made. */
  since: Date;
  /** Every warehouse is done and the movement ended. */
  closedAt: Date | null;
  orders: TransferRowOrder[];
  cells: TransferCell[];
  /** The caller may change the batch. */
  canMove: boolean;
  /** Ends a movement that was ready before ADR-0413 and did not end by itself. */
  finishStageId: number | null;
}

export interface TransferBoard {
  halls: TransferHall[];
  /** The warehouses of everything below, by name. */
  warehouses: { id: number; name: string }[];
  waiting: TransferWaiting[];
  open: TransferRow[];
  doneToday: TransferRow[];
}

export interface TransferDispatch {
  /** The batches made: one per hall with two orders or more. */
  batchIds: number[];
  /** The orders that went alone. */
  orderIds: number[];
}

/**
 * The hall movements as one table (ADR-0413): each row an urgent order or a batch of the main load,
 * each column a warehouse; and the one press that sends the waiting main load to the warehouses. No
 * card is moved by hand: a movement goes on with its papers and its warehouses' counts, and ends
 * when the last of them is done (`SalesCardAdvanceService`).
 */
@Injectable()
export class SalesTransferBoardService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: SalesAccessService,
    private readonly orders: SalesOrdersService,
    private readonly advance: SalesCardAdvanceService,
    private readonly papers: TransferPapersService,
    private readonly names: UserNamesService,
    private readonly org: OrgService,
    private readonly audit: AuditService,
  ) {}

  /** Everything unfinished on the TRANSFER pipelines the caller sees, and what ended today. */
  async board(ctx: AuthContext): Promise<TransferBoard> {
    const access = await this.access.load(ctx);
    const pipelines = transferPipelines(access);
    const halls = pipelines.map((pipeline) => ({
      pipelineId: pipeline.id,
      name: pipeline.name,
      canSend: maySend(access, pipeline),
    }));
    if (pipelines.length === 0) {
      return { halls, warehouses: [], waiting: [], open: [], doneToday: [] };
    }
    const here = and(
      idIn(
        salesOrders.pipelineId,
        pipelines.map((pipeline) => pipeline.id),
      ),
      access.visibleSql(),
    );
    const [open, done] = await Promise.all([
      this.db
        .select()
        .from(salesOrders)
        .where(
          and(
            here,
            inArray(salesOrders.status, [...PREPARED_FOR_STATUSES]),
            isNull(salesOrders.archivedAt),
          ),
        )
        .orderBy(asc(salesOrders.id))
        .limit(OPEN_LIMIT),
      this.db
        .select()
        .from(salesOrders)
        .where(
          and(
            here,
            eq(salesOrders.status, 'DELIVERED'),
            sql`${salesOrders.deliveredAt} >= (${businessDate()}::date::timestamp AT TIME ZONE 'Asia/Ulaanbaatar')`,
          ),
        )
        .orderBy(sql`${salesOrders.deliveredAt} DESC`)
        .limit(DONE_LIMIT),
    ]);
    const rows = [...open, ...done];
    const ids = rows.map((row) => row.id);
    const batchIds = [...new Set(rows.flatMap((row) => row.batchId ?? []))];
    // A keeper's own warehouses' goods and columns alone (ADR-0415).
    const visibleOn = new Map(rows.map((row) => [row.id, access.warehousesOn(row)]));
    const seen = (entry: { orderId: number; warehouseId: number }) =>
      visibleOn.get(entry.orderId)?.has(entry.warehouseId) ?? true;
    const [allParts, allLines, batches] =
      ids.length === 0
        ? [[], [], []]
        : await Promise.all([
            this.db.select().from(salesOrderPicks).where(idIn(salesOrderPicks.orderId, ids)),
            this.db
              .select({
                orderId: salesOrderLines.orderId,
                warehouseId: salesOrderLines.warehouseId,
                productId: salesOrderLines.productId,
                qtyBase: salesOrderLines.qtyBase,
                qtyPicked: salesOrderLines.qtyPicked,
              })
              .from(salesOrderLines)
              .where(idIn(salesOrderLines.orderId, ids)),
            this.db
              .select({ id: salesPickBatches.id, createdAt: salesPickBatches.createdAt })
              .from(salesPickBatches)
              .where(idIn(salesPickBatches.id, batchIds)),
          ]);
    const parts = allParts.filter(seen);
    const lines = allLines.filter(seen);
    const [people, warehouseNames] = await Promise.all([
      this.names.namesOf([
        ...new Set([
          ...rows.flatMap((row) => row.createdBy ?? []),
          ...parts.flatMap((part) => part.pickerId ?? []),
        ]),
      ]),
      this.org.warehouseNames([...new Set(lines.map((line) => line.warehouseId))]),
    ]);
    const now = new Date();
    const linesOf = Map.groupBy(lines, (line) => line.orderId);
    const partsOf = Map.groupBy(parts, (part) => part.orderId);
    const madeAt = new Map(batches.map((batch) => [batch.id, batch.createdAt]));

    const waiting: TransferWaiting[] = [];
    const groups = new Map<string, OrderRow[]>();
    for (const row of rows) {
      const pipeline = row.pipelineId === null ? undefined : access.pipeline(row.pipelineId);
      if (!pipeline) continue;
      if (isWaiting(row, pipeline)) {
        const mine = linesOf.get(row.id) ?? [];
        waiting.push({
          orderId: row.id,
          number: row.number,
          pipelineId: pipeline.id,
          urgent: row.urgent,
          late: orderDueAt(row) < now,
          promisedAt: row.promisedAt,
          createdById: row.createdBy,
          createdByName: row.createdBy === null ? null : (people.get(row.createdBy) ?? null),
          createdAt: row.createdAt,
          note: row.note,
          products: new Set(mine.map((line) => line.productId)).size,
          warehouseIds: [...new Set(mine.map((line) => line.warehouseId))].sort((a, b) => a - b),
        });
        continue;
      }
      // A batch's orders end together; one taken out by hand ends alone, in a row of its own.
      const key = `${row.batchId === null ? `order:${row.id}` : `batch:${row.batchId}`}:${row.status === 'DELIVERED' ? 'done' : 'open'}`;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    const result: TransferRow[] = [];
    for (const members of groups.values()) {
      const first = members[0];
      const pipeline = first?.pipelineId ? access.pipeline(first.pipelineId) : undefined;
      if (!first || !pipeline) continue;
      const cells = new Map<number, { parts: typeof parts; lines: typeof lines }>();
      const cellOf = (warehouseId: number) => {
        const cell = cells.get(warehouseId) ?? { parts: [], lines: [] };
        cells.set(warehouseId, cell);
        return cell;
      };
      for (const order of members) {
        for (const line of linesOf.get(order.id) ?? []) cellOf(line.warehouseId).lines.push(line);
        for (const part of partsOf.get(order.id) ?? []) cellOf(part.warehouseId).parts.push(part);
      }
      const stage = first.stageId === null ? undefined : access.stage(first.stageId)?.stage;
      const closed = first.status === 'DELIVERED';
      const promised = members.flatMap((order) => order.promisedAt ?? []);
      result.push({
        batchId: first.batchId,
        pipelineId: pipeline.id,
        urgent: members.some((order) => order.urgent),
        late: !closed && members.some((order) => orderDueAt(order) < now),
        promisedAt:
          promised.length === 0 ? null : new Date(Math.min(...promised.map((at) => at.getTime()))),
        since: (first.batchId === null ? undefined : madeAt.get(first.batchId)) ?? first.createdAt,
        closedAt: closed ? first.deliveredAt : null,
        orders: members.map((order) => ({
          id: order.id,
          number: order.number,
          status: order.status,
          createdById: order.createdBy,
          createdByName: order.createdBy === null ? null : (people.get(order.createdBy) ?? null),
        })),
        cells: [...cells]
          .sort((a, b) => a[0] - b[0])
          .map(([warehouseId, cell]) => toCell(warehouseId, cell, people)),
        canMove: !closed && stage !== undefined && access.stageRights(pipeline, stage).move,
        finishStageId:
          !closed && members.every((order) => order.status === 'PACKED')
            ? finishStageOf(access, pipeline, stage)
            : null,
      });
    }
    return {
      halls,
      warehouses: [...warehouseNames]
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name, 'mn')),
      waiting: waiting.sort(
        (a, b) => rank(a) - rank(b) || a.createdAt.getTime() - b.createdAt.getTime(),
      ),
      open: result
        .filter((row) => row.closedAt === null)
        .sort((a, b) => rank(a) - rank(b) || a.since.getTime() - b.since.getTime()),
      doneToday: result
        .filter((row) => row.closedAt !== null)
        .sort((a, b) => (b.closedAt?.getTime() ?? 0) - (a.closedAt?.getTime() ?? 0)),
    };
  }

  /**
   * «Ачилт болгож хэвлэх» (ADR-0413): these waiting orders to the warehouses in one transaction. A
   * draft is confirmed, the orders of one hall become one batch (an urgent one, and an only one, goes
   * alone), their cards stand where printed orders do, and every warehouse's pick list is asked for:
   * on its own printer (`WAREHOUSE`), or on the lead's PC (`LEAD`). An urgent order's always comes
   * out at the warehouse.
   */
  async dispatch(
    ctx: AuthContext,
    orderIds: readonly number[],
    target: TransferPaperTarget,
  ): Promise<TransferDispatch> {
    const ids = [...new Set(orderIds)].sort((a, b) => a - b);
    return inTransaction(this.db, async (tx) => {
      const rows = await tx
        .select()
        .from(salesOrders)
        .where(idIn(salesOrders.id, ids))
        .orderBy(asc(salesOrders.id))
        .for('update');
      const access = await this.access.load(ctx, tx);
      const byId = new Map(rows.map((row) => [row.id, row]));
      const byHall = new Map<number, OrderRow[]>();
      for (const [index, id] of ids.entries()) {
        const order = byId.get(id);
        if (!order || !access.canSee(order)) throw notFound('sales order', id);
        const pipeline = order.pipelineId === null ? undefined : access.pipeline(order.pipelineId);
        if (pipeline?.kind !== 'TRANSFER' || pipeline.archivedAt !== null) {
          throw invalid(`orderIds.${index}`, 'transfer', 'an order of a hall');
        }
        if (order.archivedAt !== null || !isWaiting(order, pipeline)) {
          throw new AppError('TRANSFER_SENT_ALREADY', 'the order is with the warehouses already', {
            orderNumber: order.number ?? String(id),
          });
        }
        if (!maySend(access, pipeline)) {
          throw new AppError('FORBIDDEN', 'the board does not let this role send its orders', {
            pipelineId: pipeline.id,
          });
        }
        byHall.set(pipeline.id, [...(byHall.get(pipeline.id) ?? []), order]);
      }
      const batchIds: number[] = [];
      const alone: number[] = [];
      for (const [pipelineId, members] of byHall) {
        for (const order of members) await this.confirm(tx, ctx, order);
        // A load over the batch's limit goes as several batches.
        const load = members.filter((order) => !order.urgent);
        const groups = [
          ...members.filter((order) => order.urgent).map((order) => [order]),
          ...Array.from({ length: Math.ceil(load.length / BATCH_LIMITS.maxOrders) }, (_, index) =>
            load.slice(index * BATCH_LIMITS.maxOrders, (index + 1) * BATCH_LIMITS.maxOrders),
          ),
        ];
        for (const group of groups) {
          if (group.length < BATCH_LIMITS.minOrders) {
            for (const order of group) {
              alone.push(order.id);
              await this.send(tx, ctx, [order], null, order.urgent ? 'WAREHOUSE' : target);
            }
            continue;
          }
          const [batch] = await tx
            .insert(salesPickBatches)
            .values({ pipelineId, createdBy: ctx.userId })
            .returning({ id: salesPickBatches.id });
          if (!batch) throw new Error('batch insert returned no row');
          const memberIds = group.map((order) => order.id);
          await tx
            .update(salesOrders)
            .set({ batchId: batch.id, updatedAt: sql`now()` })
            .where(idIn(salesOrders.id, memberIds));
          await this.audit.record(tx, ctx, {
            action: 'CREATE',
            entity: 'sales_pick_batches',
            entityId: batch.id,
            after: { orderIds: memberIds, papers: target },
          });
          await this.send(tx, ctx, group, batch.id, target);
          batchIds.push(batch.id);
        }
      }
      return { batchIds, orderIds: alone.sort((a, b) => a - b) };
    });
  }

  /** A draft's submit; a refusal names the order it stopped at. */
  private async confirm(tx: Tx, ctx: AuthContext, order: OrderRow): Promise<void> {
    if (order.status !== 'DRAFT') return;
    try {
      await this.orders.submitDraftInTx(tx, ctx, order.id);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      throw new AppError(
        error.code,
        error.detail,
        { ...error.params, orderNumber: order.number ?? String(order.id) },
        error.errors,
      );
    }
  }

  /** The cards where printed orders stand, and a pick list asked of every warehouse. */
  private async send(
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
    for (const order of orders) await this.advance.sentInTx(tx, ctx, order);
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
}

type Urgency = Pick<TransferRow, 'urgent' | 'late'>;
/** The urgent first, then the late ones. */
const rank = (entry: Urgency) => (entry.urgent ? 0 : 2) + (entry.late ? 0 : 1);

function transferPipelines(access: Access): PipelineView[] {
  return access.pipelines.filter(
    (pipeline) =>
      pipeline.kind === 'TRANSFER' &&
      pipeline.archivedAt === null &&
      access.pipelineRights(pipeline).view,
  );
}

const liveStages = (pipeline: PipelineView) =>
  pipeline.stages.filter((stage) => stage.archivedAt === null);

/** The stage a sent order's card stands on, as `SalesCardAdvanceService.sentInTx` finds it. */
function sentStageOf(pipeline: PipelineView): StageView | undefined {
  const stages = liveStages(pipeline);
  return (
    stages.find((stage) => stage.id === pipeline.printedStageId) ??
    stages.find(
      (stage) => stage.printPickList && ['NONE', 'CONFIRM', 'PICK'].includes(stage.action),
    ) ??
    stages.find((stage) => stage.action === 'CONFIRM')
  );
}

/** Nobody sent it to the warehouses: a draft, or confirmed and before the printed stage. */
function isWaiting(
  order: Pick<OrderRow, 'status' | 'stageId' | 'batchId'>,
  pipeline: PipelineView,
): boolean {
  if (order.batchId !== null) return false;
  if (order.status === 'DRAFT') return true;
  if (order.status !== 'CONFIRMED') return false;
  const stages = liveStages(pipeline);
  const sent = sentStageOf(pipeline);
  if (!sent) return false;
  return stages.findIndex((stage) => stage.id === order.stageId) < stages.indexOf(sent);
}

/** Sending moves the card into the sent stage and past the confirming ones before it. */
function maySend(access: Access, pipeline: PipelineView): boolean {
  const stages = liveStages(pipeline);
  const sent = sentStageOf(pipeline);
  if (!sent) return false;
  return stages
    .slice(0, stages.indexOf(sent) + 1)
    .filter((stage) => stage === sent || stage.action === 'CONFIRM')
    .every((stage) => access.stageRights(pipeline, stage).move);
}

function finishStageOf(
  access: Access,
  pipeline: PipelineView,
  from: StageView | undefined,
): number | null {
  const stages = liveStages(pipeline);
  const at = stages.findIndex((stage) => stage.id === from?.id);
  const stage = stages.find((entry, index) => index > at && entry.action === 'TRANSFER');
  return at >= 0 && stage && access.stageRights(pipeline, stage).move ? stage.id : null;
}

function toCell(
  warehouseId: number,
  cell: {
    parts: (typeof salesOrderPicks.$inferSelect)[];
    lines: Pick<typeof salesOrderLines.$inferSelect, 'productId' | 'qtyBase' | 'qtyPicked'>[];
  },
  people: ReadonlyMap<number, string>,
): TransferCell {
  const { parts, lines } = cell;
  const status: PickStatus =
    parts.length > 0 && parts.every((part) => part.status === 'DONE')
      ? 'DONE'
      : parts.every((part) => part.status === 'OPEN')
        ? 'OPEN'
        : 'PICKING';
  const done = status === 'DONE';
  const doneAt = parts.flatMap((part) => part.doneAt ?? []);
  return {
    warehouseId,
    status,
    pickerNames: [
      ...new Set(
        parts.flatMap((part) => (part.pickerId === null ? [] : (people.get(part.pickerId) ?? []))),
      ),
    ],
    products: new Set(lines.map((line) => line.productId)).size,
    short: done
      ? new Set(
          lines
            .filter((line) => line.qtyPicked === null || line.qtyPicked.lt(line.qtyBase))
            .map((line) => line.productId),
        ).size
      : 0,
    sent: done && lines.some((line) => line.qtyPicked?.gt(0) ?? false),
    doneAt:
      done && doneAt.length > 0 ? new Date(Math.max(...doneAt.map((at) => at.getTime()))) : null,
  };
}
