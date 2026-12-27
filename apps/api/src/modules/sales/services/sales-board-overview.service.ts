import { Inject, Injectable } from '@nestjs/common';
import type { OrderStatus, PipelineKind } from '@tugeel/shared/sales';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { idIn } from '../../../common/db/days';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { type AuthContext, OrgService } from '../../identity';
import { CustomersService } from '../../partners';
import { salesBoards, salesOrderPicks, salesOrders } from '../schema';
import {
  isLate,
  OVERVIEW_STATUSES,
  type OverviewOrder,
  overviewOf,
  type PipelineLoad,
  waitingSince,
  type WarehouseLoad,
} from './board-overview';
import { SalesAccessService } from './sales-access.service';
import { type PickPart, SalesPicksService } from './sales-picks.service';

/** A board on the overview, with the names a person reads. */
export interface OverviewPipeline extends Omit<PipelineLoad, 'warehouses'> {
  boardId: number;
  boardName: string;
  name: string;
  kind: PipelineKind;
  warehouses: (WarehouseLoad & { warehouseName: string })[];
}

/** An order on the lists «Эхэлж бэлдэх» and «Бэлдэж буй». */
export interface OverviewOrderRow {
  id: number;
  number: string | null;
  status: OrderStatus;
  pipelineId: number;
  pipelineName: string;
  stageName: string;
  customerName: string;
  deliveryDate: string;
  urgent: boolean;
  promisedAt: Date | null;
  late: boolean;
  since: Date;
  parts: PickPart[];
}

/** How many orders of a board are not sold, moved or cancelled yet. */
export interface PipelineCount {
  pipelineId: number;
  open: number;
}

export interface OverviewView {
  pipelines: OverviewPipeline[];
  next: OverviewOrderRow[];
  watch: OverviewOrderRow[];
}

/**
 * The preparation overview of «Борлуулалт» → the boards (ADR-0388): how many orders wait, are
 * being prepared and stand ready on every board the caller sees, which warehouse's goods keep them
 * waiting, and which orders come first. Read-only; two short queries over the unfinished orders,
 * so it may be asked every minute (the office's one api process answers it).
 */
@Injectable()
export class SalesBoardOverviewService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: SalesAccessService,
    private readonly picks: SalesPicksService,
    private readonly org: OrgService,
    private readonly customers: CustomersService,
  ) {}

  /**
   * The number beside each board's name (ADR-0404), for every reader of orders: one short grouped
   * query over the unfinished orders they see. A board without any is left out.
   */
  async counts(ctx: AuthContext): Promise<PipelineCount[]> {
    const access = await this.access.load(ctx);
    const ids = access.pipelines
      .filter((pipeline) => pipeline.archivedAt === null && access.pipelineRights(pipeline).view)
      .map((pipeline) => pipeline.id);
    if (ids.length === 0) return [];
    const rows = await this.db
      .select({ pipelineId: salesOrders.pipelineId, open: sql<number>`count(*)::int` })
      .from(salesOrders)
      .where(
        and(
          inArray(salesOrders.status, [...OVERVIEW_STATUSES]),
          isNull(salesOrders.archivedAt),
          idIn(salesOrders.pipelineId, ids),
          access.visibleSql(),
        ),
      )
      .groupBy(salesOrders.pipelineId);
    return rows.flatMap(({ pipelineId, open }) =>
      pipelineId === null ? [] : [{ pipelineId, open }],
    );
  }

  async overview(ctx: AuthContext): Promise<OverviewView> {
    const access = await this.access.load(ctx);
    const boards = new Map(
      (await this.db.select().from(salesBoards)).map((board) => [board.id, board]),
    );
    const place = (id: number) => boards.get(id)?.position ?? 0;
    const pipelines = access.pipelines
      .filter((pipeline) => pipeline.archivedAt === null && access.pipelineRights(pipeline).view)
      .sort((a, b) => place(a.boardId) - place(b.boardId) || a.boardId - b.boardId);
    if (pipelines.length === 0) return { pipelines: [], next: [], watch: [] };

    const live = and(
      inArray(salesOrders.status, [...OVERVIEW_STATUSES]),
      isNull(salesOrders.archivedAt),
      idIn(
        salesOrders.pipelineId,
        pipelines.map((pipeline) => pipeline.id),
      ),
      access.visibleSql(),
    );
    const rows = await this.db
      .select({
        id: salesOrders.id,
        number: salesOrders.number,
        pipelineId: salesOrders.pipelineId,
        stageId: salesOrders.stageId,
        status: salesOrders.status,
        customerId: salesOrders.customerId,
        deliveryDate: salesOrders.deliveryDate,
        urgent: salesOrders.urgent,
        promisedAt: salesOrders.promisedAt,
        createdAt: salesOrders.createdAt,
        confirmedAt: salesOrders.confirmedAt,
      })
      .from(salesOrders)
      .where(live);
    const orders = rows.flatMap((row): OverviewOrder[] =>
      row.pipelineId === null || row.stageId === null
        ? []
        : [{ ...row, pipelineId: row.pipelineId, stageId: row.stageId }],
    );
    const parts = await this.db
      .select({
        orderId: salesOrderPicks.orderId,
        warehouseId: salesOrderPicks.warehouseId,
        status: salesOrderPicks.status,
      })
      .from(salesOrderPicks)
      .innerJoin(salesOrders, eq(salesOrders.id, salesOrderPicks.orderId))
      .where(and(live, inArray(salesOrderPicks.status, ['OPEN', 'PICKING'])));

    const now = new Date();
    const overview = overviewOf(
      pipelines.map((pipeline) => pipeline.id),
      orders,
      parts,
      now,
    );
    const warehouses = await this.org.warehouseNames([
      ...new Set(parts.map((part) => part.warehouseId)),
    ]);

    const listed = new Set([...overview.nextIds, ...overview.watchIds]);
    const listedOrders = new Map(
      orders.filter((order) => listed.has(order.id)).map((order) => [order.id, order]),
    );
    const customers = new Map(
      (
        await this.customers.getMany([...listedOrders.values()].map((order) => order.customerId))
      ).map((customer) => [customer.id, customer.name]),
    );
    const views = await this.picks.partsOfOrders([...listed]);
    const rowsOf = (ids: readonly number[]) =>
      ids.flatMap((id): OverviewOrderRow[] => {
        const order = listedOrders.get(id);
        const place = order ? access.stage(order.stageId) : undefined;
        if (!order || !place) return [];
        return [
          {
            id,
            number: order.number,
            status: order.status,
            pipelineId: order.pipelineId,
            pipelineName: place.pipeline.name,
            stageName: place.stage.name,
            customerName: customers.get(order.customerId) ?? '',
            deliveryDate: order.deliveryDate,
            urgent: order.urgent,
            promisedAt: order.promisedAt,
            late: isLate(order, now),
            since: waitingSince(order),
            parts: views.get(id) ?? [],
          },
        ];
      });

    return {
      pipelines: overview.pipelines.flatMap((load, index): OverviewPipeline[] => {
        const pipeline = pipelines[index];
        if (!pipeline) return [];
        return [
          {
            ...load,
            boardId: pipeline.boardId,
            boardName: boards.get(pipeline.boardId)?.name ?? '',
            name: pipeline.name,
            kind: pipeline.kind,
            warehouses: load.warehouses.map((warehouse) => ({
              ...warehouse,
              warehouseName: warehouses.get(warehouse.warehouseId) ?? String(warehouse.warehouseId),
            })),
          },
        ];
      }),
      next: rowsOf(overview.nextIds),
      watch: rowsOf(overview.watchIds),
    };
  }
}
