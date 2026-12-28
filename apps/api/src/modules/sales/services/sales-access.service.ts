import { Inject, Injectable } from '@nestjs/common';
import type {
  PipelineKind,
  CardSort,
  PipelineRight,
  PipelineVisibility,
  EbarimtBuyer,
  StageAction,
  StageRight,
} from '@tugeel/shared/sales';
import { asc, type SQL, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import { idIn } from '../../../common/db/days';
import type { Db, Tx } from '../../../common/db/db.types';
import { AppError } from '../../../common/errors/app-error';
import type { Actor, AuthContext } from '../../identity';
import {
  salesOrderPicks,
  salesOrders,
  salesPipelineRoles,
  salesPipelines,
  salesStageRoles,
  salesStages,
} from '../schema';

/** Reads orders; a stage right with no roles listed falls back on it (VIEW). */
export const READ = 'sales.orders.read';
/** Writes orders; the fallback of EDIT and MOVE. */
export const WRITE = 'sales.orders.manage';
/** Configures boards and pipelines and sees everything. */
export const MANAGE = 'sales.boards.manage';
/** Picks order goods in the warehouses of one's write scope. */
const PICK = 'sales.orders.pick';
/** Every warehouse's goods, whatever the write scope: the warehouse lead (ADR-0415). */
export const PICK_ALL = 'sales.orders.pickAll';

/**
 * A keeper bound to their own warehouses (ADR-0415): they pick, their write scope names some
 * warehouses and they are not the lead. Rights of the office on top (`sales.orders.manage`,
 * `sales.boards.manage`) do not open the other warehouses' goods to them.
 */
export function isBoundKeeper(ctx: AuthContext): boolean {
  return (
    ctx.writableWarehouseIds !== null && ctx.permissions.has(PICK) && !ctx.permissions.has(PICK_ALL)
  );
}

/** Whether the caller prepares and confirms this warehouse's goods: the lead every one's. */
export function mayPickIn(ctx: AuthContext, warehouseId: number): boolean {
  return (
    ctx.permissions.has(PICK_ALL) ||
    ctx.writableWarehouseIds === null ||
    ctx.writableWarehouseIds.has(warehouseId)
  );
}

/** `mayPickIn` as a condition on the parts, for a keeper's work lists. */
export function pickWarehousesSql(ctx: AuthContext): SQL | undefined {
  if (ctx.permissions.has(PICK_ALL) || ctx.writableWarehouseIds === null) return undefined;
  return idIn(salesOrderPicks.warehouseId, [...ctx.writableWarehouseIds]);
}

export function assertMayPickIn(ctx: AuthContext, warehouseId: number): void {
  if (mayPickIn(ctx, warehouseId)) return;
  throw new AppError(
    'FORBIDDEN',
    `warehouse ${warehouseId} is outside the write scope of user ${ctx.userId}`,
    { reason: 'WAREHOUSE_SCOPE', warehouseId },
  );
}

export interface StageView {
  id: number;
  pipelineId: number;
  name: string;
  position: number;
  action: StageAction;
  printPickList: boolean;
  printDeliveryNote: boolean;
  /** ADR-0185: a sale on this stage prepares an e-Barimt receipt (SALE stages only). */
  ebarimt: boolean;
  /** ADR-0302: whose receipt — the customer's as registered, a citizen's or an organisation's. */
  ebarimtBuyer: EbarimtBuyer;
  cardSort: CardSort;
  archivedAt: Date | null;
  roles: Record<StageRight, number[]>;
}

export interface PipelineView {
  id: number;
  boardId: number;
  name: string;
  position: number;
  visibility: PipelineVisibility;
  ownOrdersOnly: boolean;
  /** SALES or TRANSFER (ADR-0126 #1). */
  kind: PipelineKind;
  /** The STORE warehouse a TRANSFER stage fills (ADR-0125); null = none. */
  transferWarehouseId: number | null;
  /** ADR-0143: the document templates its orders print with; null: the default of the kind. */
  pickListTemplateId: number | null;
  deliveryNoteTemplateId: number | null;
  /** ADR-0179 #3: the stage a loaded, sold order moves into; null: none. */
  loadedStageId: number | null;
  printedStageId: number | null;
  pickingStageId: number | null;
  preparedStageId: number | null;
  /** ADR-0387: its keepers see the stages hidden from their role; null: nobody does. */
  keeperWarehouseId: number | null;
  archivedAt: Date | null;
  createdBy: number | null;
  createdAt: Date;
  roles: Record<PipelineRight, number[]>;
  /** By position, archived ones included. */
  stages: StageView[];
}

/** What the caller may do with a pipeline (ADR-0057 #2). */
export interface PipelineRights {
  view: boolean;
  /** Configure it (its stages, roles and settings) and see all of its orders. */
  manage: boolean;
  /** Every order of the pipeline, not only one's own. */
  seesAll: boolean;
}

/** What the caller may do with a stage (ADR-0056 #1). */
export interface StageRights {
  view: boolean;
  edit: boolean;
  move: boolean;
}

/** The order columns the visibility of one order depends on. */
export interface OrderPlace {
  pipelineId: number | null;
  stageId: number | null;
  createdBy: number | null;
}

/** A staff member's request context; plain actors (jobs, CLIs, tests) are trusted. */
export function isContext(actor: Actor | AuthContext): actor is AuthContext {
  return 'permissions' in actor;
}

function anyRole(roleIds: readonly number[], ctx: AuthContext): boolean {
  return roleIds.some((id) => ctx.roleIds.includes(id));
}

/** A right open to the roles listed, or, with none listed, to every holder of the permission. */
function allowed(roleIds: readonly number[], ctx: AuthContext, permission: string): boolean {
  if (roleIds.length === 0) return ctx.permissions.has(permission as never);
  return anyRole(roleIds, ctx);
}

/**
 * The caller's rights over every pipeline and stage at one moment, and the one predicate over
 * orders they give (ADR-0057 #2): an order without a pipeline is open to every reader; one in a
 * pipeline needs the stage's VIEW, and in an own-orders-only pipeline the caller must have
 * entered it unless they see all. A manager (or a trusted actor) is unrestricted, except on a
 * stage hidden from their roles (HIDE, ADR-0387).
 */
export class Access {
  private readonly byId: Map<number, PipelineView>;
  private readonly stageById: Map<number, { pipeline: PipelineView; stage: StageView }>;

  constructor(
    readonly ctx: AuthContext | null,
    readonly pipelines: readonly PipelineView[],
  ) {
    this.byId = new Map(pipelines.map((pipeline) => [pipeline.id, pipeline]));
    this.stageById = new Map(
      pipelines.flatMap((pipeline) =>
        pipeline.stages.map((stage) => [stage.id, { pipeline, stage }] as const),
      ),
    );
  }

  get unrestricted(): boolean {
    return this.ctx === null || this.ctx.permissions.has(MANAGE);
  }

  /**
   * The warehouses whose goods the caller sees on orders in general (ADR-0126 #3, ADR-0415): every
   * one (null), unless they write only some warehouses and are neither the lead nor the office. A
   * keeper with the office's rights is still a keeper.
   */
  private get boundTo(): ReadonlySet<number> | null {
    const ctx = this.ctx;
    if (ctx === null || ctx.permissions.has(PICK_ALL)) return null;
    if (!isBoundKeeper(ctx) && (this.unrestricted || ctx.permissions.has(WRITE))) return null;
    return ctx.writableWarehouseIds;
  }

  /** Whether they stand on the receiving side of an order: its author, or a keeper of its hall. */
  private receives(order: Pick<OrderPlace, 'pipelineId' | 'createdBy'>): boolean {
    const ctx = this.ctx;
    if (ctx === null) return true;
    if (order.createdBy === ctx.userId) return true;
    const hallId =
      order.pipelineId === null
        ? null
        : (this.pipeline(order.pipelineId)?.transferWarehouseId ?? null);
    return hallId !== null && (ctx.writableWarehouseIds?.has(hallId) ?? true);
  }

  /** The warehouses whose goods the caller sees on this order; null: all of them. */
  warehousesOn(order: Pick<OrderPlace, 'pipelineId' | 'createdBy'>): ReadonlySet<number> | null {
    const bound = this.boundTo;
    return bound === null || this.receives(order) ? null : bound;
  }

  /** `warehousesOn` as a condition on a warehouse column beside a `sales_orders` row. */
  goodsSql(warehouseId: SQL): SQL {
    const bound = this.boundTo;
    if (bound === null) return sql`true`;
    return sql`(${idIn(warehouseId, [...bound])} OR ${this.receivesSql()})`;
  }

  private receivesSql(): SQL {
    const halls = this.pipelines.flatMap((pipeline) =>
      pipeline.transferWarehouseId !== null &&
      (this.ctx?.writableWarehouseIds?.has(pipeline.transferWarehouseId) ?? true)
        ? [pipeline.id]
        : [],
    );
    return sql`(sales_orders.created_by = ${this.ctx?.userId ?? 0} OR ${idIn(sql`sales_orders.pipeline_id`, halls)})`;
  }

  /** The same rights for a paper that must be whole: a customer's sales document (ADR-0415 #4). */
  whole(): Access {
    return new Access(null, this.pipelines);
  }

  pipeline(id: number): PipelineView | undefined {
    return this.byId.get(id);
  }

  stage(id: number): { pipeline: PipelineView; stage: StageView } | undefined {
    return this.stageById.get(id);
  }

  pipelineRights(pipeline: PipelineView): PipelineRights {
    const ctx = this.ctx;
    if (ctx === null || this.unrestricted) return { view: true, manage: true, seesAll: true };
    const manage = anyRole(pipeline.roles.MANAGE, ctx);
    const allOrders = anyRole(pipeline.roles.ALL_ORDERS, ctx);
    const view =
      manage ||
      allOrders ||
      (pipeline.visibility === 'PUBLIC'
        ? ctx.permissions.has(READ)
        : anyRole(pipeline.roles.VIEW, ctx));
    return { view, manage, seesAll: !pipeline.ownOrdersOnly || manage || allOrders };
  }

  /**
   * ADR-0387: the stage is hidden from every role the caller has (another role still opens it), and
   * they are not a keeper of the pipeline's own warehouse. Being scoped to that warehouse is what
   * makes a keeper: someone who writes every warehouse (no scope) is not one.
   */
  private hidden(pipeline: PipelineView, stage: StageView): boolean {
    const ctx = this.ctx;
    if (ctx === null || stage.roles.HIDE.length === 0 || ctx.roleIds.length === 0) return false;
    if (!ctx.roleIds.every((id) => stage.roles.HIDE.includes(id))) return false;
    return !(
      pipeline.keeperWarehouseId !== null &&
      ctx.writableWarehouseIds !== null &&
      ctx.writableWarehouseIds.has(pipeline.keeperWarehouseId)
    );
  }

  stageRights(pipeline: PipelineView, stage: StageView): StageRights {
    if (this.hidden(pipeline, stage)) return { view: false, edit: false, move: false };
    const ctx = this.ctx;
    const rights = this.pipelineRights(pipeline);
    if (ctx === null || this.unrestricted || rights.manage) {
      return { view: true, edit: true, move: true };
    }
    if (!rights.view) return { view: false, edit: false, move: false };
    return {
      view: allowed(stage.roles.VIEW, ctx, READ),
      edit: allowed(stage.roles.EDIT, ctx, WRITE),
      move: allowed(stage.roles.MOVE, ctx, WRITE),
    };
  }

  /** Whether the caller sees an order sitting where `place` says. */
  canSee(place: OrderPlace): boolean {
    if (this.ctx === null) return true;
    if (place.pipelineId === null || place.stageId === null) return true;
    const found = this.stage(place.stageId);
    if (this.unrestricted) return !found || !this.hidden(found.pipeline, found.stage);
    if (!found || found.pipeline.id !== place.pipelineId) return false;
    if (!this.stageRights(found.pipeline, found.stage).view) return false;
    return this.pipelineRights(found.pipeline).seesAll || place.createdBy === this.ctx?.userId;
  }

  /** The caller's EDIT right on an order's stage, or `sales.orders.manage` off any pipeline. */
  canEdit(place: OrderPlace): boolean {
    if (this.ctx === null) return true;
    if (place.stageId === null) return this.unrestricted || this.ctx.permissions.has(WRITE);
    const found = this.stage(place.stageId);
    if (!found && this.unrestricted) return true;
    return found ? this.stageRights(found.pipeline, found.stage).edit : false;
  }

  /**
   * The same rule as `canSee`, as a condition on `sales_orders`; of a bound keeper's lists the
   * orders without any goods of their warehouses are left out too (ADR-0415).
   */
  visibleSql(): SQL {
    const place = this.placeSql();
    if (this.ctx === null || !isBoundKeeper(this.ctx)) return place;
    return sql`(${place} AND (${this.receivesSql()}
      OR EXISTS (SELECT 1 FROM sales_order_lines l
                  WHERE l.order_id = sales_orders.id
                    AND ${idIn(sql`l.warehouse_id`, [...(this.boundTo ?? [])])})
      OR EXISTS (SELECT 1 FROM sales_order_excluded_lines x
                  WHERE x.order_id = sales_orders.id AND x.restored_at IS NULL
                    AND ${idIn(sql`x.warehouse_id`, [...(this.boundTo ?? [])])})))`;
  }

  private placeSql(): SQL {
    if (this.unrestricted) {
      const hidden = this.pipelines.flatMap((pipeline) =>
        pipeline.stages.filter((stage) => this.hidden(pipeline, stage)).map((stage) => stage.id),
      );
      if (hidden.length === 0) return sql`true`;
      return sql`(${salesOrders.stageId} IS NULL OR NOT (${idIn(salesOrders.stageId, hidden)}))`;
    }
    const viewStages: number[] = [];
    const ownOnly: number[] = [];
    for (const pipeline of this.pipelines) {
      const rights = this.pipelineRights(pipeline);
      if (!rights.view) continue;
      if (!rights.seesAll) ownOnly.push(pipeline.id);
      for (const stage of pipeline.stages) {
        if (this.stageRights(pipeline, stage).view) viewStages.push(stage.id);
      }
    }
    const inStage = idIn(salesOrders.stageId, viewStages);
    const mine = sql`${salesOrders.createdBy} = ${this.ctx?.userId ?? 0}`;
    const own =
      ownOnly.length === 0
        ? sql`true`
        : sql`(NOT (${idIn(salesOrders.pipelineId, ownOnly)}) OR ${mine})`;
    return sql`(${salesOrders.pipelineId} IS NULL OR (${inStage} AND ${own}))`;
  }
}

/**
 * Loads pipelines with their stages and roles, and the caller's rights over them (ADR-0057 #2).
 * Every order read and action of the sales module asks this service.
 */
@Injectable()
export class SalesAccessService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** The rights of `actor` over every pipeline (archived ones too, for orders sitting there). */
  async load(actor: Actor | AuthContext, executor: Db | Tx = this.db): Promise<Access> {
    const rows = await executor
      .select()
      .from(salesPipelines)
      .orderBy(asc(salesPipelines.position), asc(salesPipelines.id));
    return new Access(isContext(actor) ? actor : null, await this.views(rows, executor));
  }

  /** Pipelines as views: their roles and their stages with the stages' roles. */
  async views(
    rows: readonly (typeof salesPipelines.$inferSelect)[],
    executor: Db | Tx = this.db,
  ): Promise<PipelineView[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const pipelineRoles = await executor
      .select()
      .from(salesPipelineRoles)
      .where(idIn(salesPipelineRoles.pipelineId, ids));
    const stages = await executor
      .select()
      .from(salesStages)
      .where(idIn(salesStages.pipelineId, ids))
      .orderBy(asc(salesStages.position), asc(salesStages.id));
    const stageRoles =
      stages.length === 0
        ? []
        : await executor
            .select()
            .from(salesStageRoles)
            .where(
              idIn(
                salesStageRoles.stageId,
                stages.map((stage) => stage.id),
              ),
            );
    return rows.map((row) => {
      const roles: Record<PipelineRight, number[]> = { VIEW: [], MANAGE: [], ALL_ORDERS: [] };
      for (const entry of pipelineRoles) {
        if (entry.pipelineId === row.id) roles[entry.right].push(entry.roleId);
      }
      return {
        id: row.id,
        boardId: row.boardId,
        name: row.name,
        position: row.position,
        visibility: row.visibility,
        ownOrdersOnly: row.ownOrdersOnly,
        kind: row.kind,
        transferWarehouseId: row.transferWarehouseId,
        pickListTemplateId: row.pickListTemplateId,
        deliveryNoteTemplateId: row.deliveryNoteTemplateId,
        loadedStageId: row.loadedStageId,
        printedStageId: row.printedStageId,
        pickingStageId: row.pickingStageId,
        preparedStageId: row.preparedStageId,
        keeperWarehouseId: row.keeperWarehouseId,
        archivedAt: row.archivedAt,
        createdBy: row.createdBy,
        createdAt: row.createdAt,
        roles,
        stages: stages
          .filter((stage) => stage.pipelineId === row.id)
          .map((stage) => {
            const own: Record<StageRight, number[]> = { VIEW: [], EDIT: [], MOVE: [], HIDE: [] };
            for (const entry of stageRoles) {
              if (entry.stageId === stage.id) own[entry.right].push(entry.roleId);
            }
            return {
              id: stage.id,
              pipelineId: stage.pipelineId,
              name: stage.name,
              position: stage.position,
              action: stage.action,
              printPickList: stage.printPickList,
              printDeliveryNote: stage.printDeliveryNote,
              ebarimt: stage.ebarimt,
              ebarimtBuyer: stage.ebarimtBuyer,
              cardSort: stage.cardSort,
              archivedAt: stage.archivedAt,
              roles: own,
            };
          }),
      };
    });
  }
}
