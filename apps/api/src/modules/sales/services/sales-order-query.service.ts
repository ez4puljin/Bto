import { Inject, Injectable } from '@nestjs/common';
import { invoicePartsFor } from '@tugeel/shared/finance';
import { Decimal } from '@tugeel/shared/money';
import type { PriceBasis } from '@tugeel/shared/pricing';
import {
  type AutoOrderReason,
  BOARD_LIMITS,
  type CardStockState,
  cardStockState,
  type Fulfilment,
  type OrderChannel,
  type OrderStatus,
  type PaymentMethod,
  PREPARED_FOR_STATUSES,
} from '@tugeel/shared/sales';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import { idIn } from '../../../common/db/days';
import type { Db, Tx } from '../../../common/db/db.types';
import { notFound } from '../../../common/errors/app-error';
import { DEFAULT_PAGE_LIMIT, decodeCursor, toPage } from '../../../common/pagination/page';
import {
  BarcodeService,
  CatalogService,
  type ProductSummary,
  UnitConversionService,
} from '../../catalog';
import { type Actor, type AuthContext, UserNamesService } from '../../identity';
import { BinsService, ReservationService } from '../../inventory';
import { isLate } from './board-overview';
import { type PickPart, SalesPicksService } from './sales-picks.service';
import { type CustomerOverdue, CustomersService } from '../../partners';
import {
  orderStatusEvents,
  salesOrderChanges,
  salesOrderExcludedLines,
  salesBoards,
  salesOrderLineParts,
  salesOrderLines,
  salesOrderPicks,
  salesOrders,
  salesStageMoves,
  salesStages,
} from '../schema';
import type { OrderFieldChange, OrderLineChange } from './order-changes';
import { type OrderLoading, SalesLoadingService } from './sales-loading.service';
import { type Access, SalesAccessService, type StageView } from './sales-access.service';

type OrderRow = typeof salesOrders.$inferSelect;
type LineRow = typeof salesOrderLines.$inferSelect;

export interface OrderPart {
  productUnitId: number;
  uomName: string;
  basis: PriceBasis;
  qty: Decimal;
  factorSnapshot: Decimal;
  qtyBase: Decimal;
  listPrice: Decimal;
  unitPrice: Decimal;
  subtotal: Decimal;
  discountAmount: Decimal;
  total: Decimal;
  applied: unknown;
}

export interface OrderLine {
  boxFactorSnapshot?: Decimal | null;
  barcode?: string | null;
  expiryBarcode: string | null;
  id: number;
  lineNo: number;
  productId: number;
  productSku: string;
  productName: string;
  productUnitId: number;
  unitName: string;
  qty: Decimal;
  /** The first ordered quantity, in the unit (ADR-0178); null when added after the order. */
  originalQty: Decimal | null;
  factorSnapshot: Decimal;
  qtyBase: Decimal;
  baseUnitName: string;
  warehouseId: number;
  qtyApproved: Decimal;
  qtyBackordered: Decimal;
  /** The picked counts (ADR-0056 #5); null until picked. */
  qtyPicked: Decimal | null;
  /** The count confirmed before the part was opened again; null when never confirmed. */
  qtyPickedBefore: Decimal | null;
  pickBinId: number | null;
  pickBinCode: string | null;
  qtyDelivered: Decimal | null;
  subtotal: Decimal | null;
  discountAmount: Decimal | null;
  total: Decimal | null;
  /** Of `qtyBase`, the base units an N+M gave free (ADR-0217); null when none or not recorded. */
  freeQtyBase: Decimal | null;
  parts: OrderPart[];
}

/** A line taken off the order (ADR-0175 #2), shown in red until it is put back. */
export interface ExcludedLine {
  expiryBarcode: string | null;
  id: number;
  productId: number;
  productSku: string;
  productName: string;
  productUnitId: number;
  unitName: string;
  qty: Decimal;
  /** The first ordered quantity, in the unit (ADR-0178); null when added after the order. */
  originalQty: Decimal | null;
  qtyBase: Decimal;
  baseUnitName: string;
  warehouseId: number;
  total: Decimal | null;
  excludedByName: string | null;
  excludedAt: Date;
}

/** One saved edit (ADR-0147), the lines only of the warehouses the caller sees. */
export interface OrderChange {
  version: number;
  status: OrderStatus;
  fields: OrderFieldChange[];
  lines: OrderLineChange[];
  totalBefore: Decimal | null;
  totalAfter: Decimal | null;
  actorId: number | null;
  actorName: string | null;
  createdAt: Date;
}

export interface OrderEvent {
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  reason: string | null;
  actorId: number | null;
  /** Who did it, for the order's activity (ADR-0059). */
  actorName: string | null;
  createdAt: Date;
}

export interface StageMove {
  fromStageId: number | null;
  toStageId: number;
  /** The stages' names, archived ones too, for the order's activity (ADR-0059). */
  fromStageName: string | null;
  toStageName: string | null;
  actorId: number | null;
  actorName: string | null;
  /** ADR-0399: the card moved by itself, by what the actor did. */
  auto: boolean;
  createdAt: Date;
}

export interface OrderDetail extends Omit<
  OrderRow,
  'createdBy' | 'submittedBy' | 'cancelledBy' | 'pickedBy' | 'deliveredBy' | 'archivedBy'
> {
  customerCode: string;
  customerName: string;
  /** The customer's overdue receivable (ADR-0101: a red reminder, never a block); null when none. */
  customerOverdue: CustomerOverdue | null;
  boardId: number | null;
  boardName: string | null;
  pipelineName: string | null;
  stageName: string | null;
  createdByName: string | null;
  /** The caller may edit (and archive) the order: the stage's EDIT right (an admin always). */
  canEdit: boolean;
  /** Only the warehouses the caller sees (ADR-0126 #3). */
  lines: OrderLine[];
  /** Each warehouse's part of the picking (ADR-0126 #2), the caller's warehouses only. */
  picks: PickPart[];
  /** The lines taken off (ADR-0175 #2), the caller's warehouses only. */
  excludedLines: ExcludedLine[];
  /** Who loaded the order onto a truck and when (ADR-0179); null when not loaded. */
  loading: OrderLoading | null;
  events: OrderEvent[];
  moves: StageMove[];
  changes: OrderChange[];
}

/** An open order whose papers print by themselves (ADR-0411). */
export interface PaperFacts {
  orderId: number;
  batchId: number | null;
  number: string | null;
  pipelineId: number | null;
  urgent: boolean;
  /** The hall its TRANSFER pipeline fills. */
  hallId: number | null;
  createdByName: string | null;
  /** Every part of it is done and the movement ended (ADR-0413). */
  closed: boolean;
  /** The warehouses with a part of it. */
  warehouseIds: ReadonlySet<number>;
  /** The warehouses whose part is prepared. */
  doneWarehouseIds: ReadonlySet<number>;
}

/** The narrowing the board, the list and printing share (ADR-0057 #7). */
export interface OrderFilters {
  /** Part of the number, or of a customer's name, code or phone. */
  q?: string;
  customerId?: number;
  /** Only the orders with a line in this warehouse (ADR-0126 #2: a keeper's own goods). */
  warehouseId?: number;
  /** Only the orders the caller entered. */
  mine?: boolean;
  /** Only the orders this user entered. */
  createdById?: number;
  channel?: OrderChannel;
  fulfilment?: Fulfilment;
  paymentMethod?: PaymentMethod;
  deliveryFrom?: string;
  deliveryTo?: string;
}

export interface OrderQuery extends OrderFilters {
  /** One pipeline, or 'none' for the orders without one; absent = all the caller sees. */
  pipeline?: number | 'none';
  stageId?: number;
  status?: OrderStatus;
  /** Archived orders: left out (default), included, or only them. */
  archived?: 'exclude' | 'include' | 'only';
  cursor?: string;
  limit?: number;
}

export interface OrderSummary {
  id: number;
  number: string | null;
  status: OrderStatus;
  channel: OrderChannel;
  customerId: number;
  customerCode: string;
  customerName: string;
  /** The customer's overdue receivable (ADR-0101: a red reminder, never a block); null when none. */
  customerOverdue: CustomerOverdue | null;
  fulfilment: Fulfilment;
  paymentMethod: PaymentMethod;
  deliveryDate: string;
  total: Decimal | null;
  lineCount: number;
  pipelineId: number | null;
  pipelineName: string | null;
  stageId: number | null;
  stageName: string | null;
  archivedAt: Date | null;
  createdByName: string | null;
  createdAt: Date;
}

/** A card of the board: an order as its column shows it. */
export interface OrderCard {
  id: number;
  number: string | null;
  status: OrderStatus;
  channel: OrderChannel;
  customerId: number;
  customerCode: string;
  customerName: string;
  /** The customer's overdue receivable (ADR-0101: a red reminder, never a block); null when none. */
  customerOverdue: CustomerOverdue | null;
  fulfilment: Fulfilment;
  paymentMethod: PaymentMethod;
  deliveryDate: string;
  urgent: boolean;
  promisedAt: Date | null;
  /** Not prepared by when it was due (ADR-0409). */
  late: boolean;
  total: Decimal | null;
  /** The frozen sums behind the total (null on a draft): the card shows the discount taken. */
  subtotal: Decimal | null;
  discountTotal: Decimal | null;
  lineCount: number;
  createdByName: string | null;
  /** The note typed when the order was sent (owner 2026-12-11: shown on the card); null when none. */
  note: string | null;
  /** ADR-0330: the system made it by itself (HALL_MIN: the hall's minimums); null: a person. */
  autoReason: AutoOrderReason | null;
  /** When the order was made (sent in by a rep, the app or the office). */
  createdAt: Date;
  stageEnteredAt: Date;
  /** What it holds of the stock (owner 2026-12-08): the card's label. */
  stock: CardStockState;
  /** The warehouses' parts the caller sees (ADR-0126 #2, #3). */
  picks: CardPick[];
  /** The lines taken off that the caller sees (ADR-0175 #2), the first few named. */
  excluded: CardExcluded;
  /**
   * The total at the prepared quantities, what the sale bills (owner 2026-12-10: a cut shows its
   * amount on the card); null while every counted line is at its ordered quantity.
   */
  preparedTotal: Decimal | null;
  /** Who loaded the order onto a truck and when (ADR-0179); null when not loaded. */
  loading: OrderLoading | null;
  /** «Ачилтаар бэлдэх» (ADR-0280): the batch the card is shown in; null alone. */
  batchId: number | null;
  /** The live orders of that batch which are not among the cards: it is prepared and moves whole. */
  batchRest: BatchRestOrder[];
}

/** An order of a batch the filters leave out: how far it is, nothing else of it. */
export type BatchRestOrder = Pick<OrderCard, 'status' | 'picks'>;

/** The red block of a card: how many lines were taken off, their sum and the first few. */
export interface CardExcluded {
  count: number;
  total: Decimal;
  lines: { productName: string; qty: Decimal; unitName: string }[];
}

/** A part as the card shows it. */
export type CardPick = Pick<PickPart, 'warehouseId' | 'warehouseName' | 'status' | 'pickerName'>;

export interface StageCards {
  stageId: number;
  /** In the stage's sort, the first `BOARD_LIMITS.cardsPerStage`. */
  cards: OrderCard[];
  /** Cards in the stage, also those beyond the first page. */
  count: number;
  total: Decimal;
}

/** Someone who entered orders of a pipeline, and how many of theirs stand on its board. */
export interface OrderAuthor {
  id: number;
  name: string;
  orders: number;
}

/** How long someone with no order on the board stays a choice of its «Захиалга оруулсан». */
const AUTHOR_DAYS = 90;

/** The live stages of a pipeline the caller sees: its board's columns. */
function columnsOf(access: Access, pipelineId: number): StageView[] {
  const pipeline = access.pipeline(pipelineId);
  if (!pipeline || !access.pipelineRights(pipeline).view) throw notFound('pipeline', pipelineId);
  return pipeline.stages.filter(
    (stage) => stage.archivedAt === null && access.stageRights(pipeline, stage).view,
  );
}

const text = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
};

const like = (value: string) => `%${value.replace(/[\\%_]/g, '\\$&')}%`;

/** A timestamp of a raw query. */
const instant = (value: string | Date | null): Date | null =>
  value === null || value instanceof Date ? value : new Date(value);

/** A bigint from a raw query: node-postgres returns int8 as text. */
const int = (value: string | number): number =>
  typeof value === 'number' ? value : Number.parseInt(value, 10);

/** The statuses whose total counts in a customer's credit exposure (ADR-0060 #2). */
const OPEN_EXPOSURE: OrderStatus[] = ['CONFIRMED', 'PICKING', 'PACKED', 'DELIVERED'];

/**
 * The reads of the sales screens (ADR-0057): a pipeline's cards per stage, the order list, one
 * order or a batch for printing — always narrowed by `SalesAccessService`'s predicate.
 */
@Injectable()
export class SalesOrderQueryService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: SalesAccessService,
    private readonly catalog: CatalogService,
    private readonly units: UnitConversionService,
    private readonly customers: CustomersService,
    private readonly bins: BinsService,
    private readonly names: UserNamesService,
    private readonly picks: SalesPicksService,
    private readonly loadings: SalesLoadingService,
    private readonly reservations: ReservationService,
    private readonly barcodes: BarcodeService,
  ) {}

  /**
   * A customer's confirmed orders not yet invoiced (ADR-0060 #2): what counts in its credit
   * exposure beside the ledger, but the order being checked. Read under the customer's lock by the
   * order confirmation and the till's credit sales (ADR-0109).
   */
  async openExposureInTx(
    tx: Tx,
    customerId: number,
    exceptOrderId: number | null = null,
  ): Promise<Decimal> {
    const [open] = await tx
      .select({ total: sql<string>`coalesce(sum(${salesOrders.total}), 0)` })
      .from(salesOrders)
      .where(
        and(
          eq(salesOrders.customerId, customerId),
          inArray(salesOrders.status, OPEN_EXPOSURE),
          ...(exceptOrderId === null ? [] : [sql`${salesOrders.id} <> ${exceptOrderId}`]),
        ),
      );
    return new Decimal(open?.total ?? 0);
  }

  /**
   * The bin each order line was picked from (ADR-0351: a warehouse return puts the goods back
   * there); a line never picked from a bin is left out.
   */
  async pickBinsOfLines(
    orderLineIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<Map<number, number>> {
    if (orderLineIds.length === 0) return new Map();
    const rows = await executor
      .select({ id: salesOrderLines.id, binId: salesOrderLines.pickBinId })
      .from(salesOrderLines)
      .where(inArray(salesOrderLines.id, [...orderLineIds]));
    return new Map(rows.flatMap((row) => (row.binId === null ? [] : [[row.id, row.binId]])));
  }

  /**
   * Who made each order, by id (the ledger reports' «Үүсгэсэн», owner 2026-12-17): the staff
   * member who created it, the customer app, or the system (ADR-0330's minimums); no rights asked.
   */
  async creatorsOf(
    ids: readonly number[],
  ): Promise<Map<number, { createdBy: number | null; app: boolean; auto: boolean }>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db
      .select({
        id: salesOrders.id,
        createdBy: salesOrders.createdBy,
        channel: salesOrders.channel,
        autoReason: salesOrders.autoReason,
      })
      .from(salesOrders)
      .where(inArray(salesOrders.id, [...new Set(ids)]));
    return new Map(
      rows.map((row) => [
        row.id,
        {
          createdBy: row.createdBy,
          app: row.channel === 'CUSTOMER_APP',
          auto: row.autoReason !== null,
        },
      ]),
    );
  }

  /** One order the caller sees; 404 otherwise. `whole` as in `batch`. */
  async get(
    ctx: Actor | AuthContext,
    id: number,
    options: { whole?: boolean } = {},
  ): Promise<OrderDetail> {
    const access = await this.access.load(ctx);
    const [order] = await this.db.select().from(salesOrders).where(eq(salesOrders.id, id));
    if (!order || !access.canSee(order)) throw notFound('sales order', id);
    const [detail] = await this.details([order], options.whole ? access.whole() : access);
    if (!detail) throw notFound('sales order', id);
    return detail;
  }

  /** An order whatever the caller's rights: the answer to a write the caller just made. */
  async detail(
    ctx: Actor | AuthContext,
    id: number,
    executor: Db | Tx = this.db,
  ): Promise<OrderDetail> {
    const access = await this.access.load(ctx, executor);
    const [order] = await executor.select().from(salesOrders).where(eq(salesOrders.id, id));
    if (!order) throw notFound('sales order', id);
    const [detail] = await this.details([order], access, executor);
    if (!detail) throw notFound('sales order', id);
    return detail;
  }

  /**
   * Up to `BOARD_LIMITS.maxPrint` orders for printing, in the order asked; unseen ones left out.
   * `whole`: with every warehouse's goods, for the customer's sales document (ADR-0415 #4).
   */
  async batch(
    ctx: Actor | AuthContext,
    ids: readonly number[],
    options: { whole?: boolean } = {},
  ): Promise<OrderDetail[]> {
    const wanted = [...new Set(ids)].slice(0, BOARD_LIMITS.maxPrint);
    if (wanted.length === 0) return [];
    const access = await this.access.load(ctx);
    const rows = await this.db
      .select()
      .from(salesOrders)
      .where(and(idIn(salesOrders.id, wanted), access.visibleSql()));
    const byId = new Map(rows.map((row) => [row.id, row]));
    return this.details(
      wanted.flatMap((id) => {
        const row = byId.get(id);
        return row ? [row] : [];
      }),
      options.whole ? access.whole() : access,
    );
  }

  /**
   * What a hall movement's papers need of their orders (ADR-0411): these and every order of these
   * batches that the caller sees, unfinished or in the hall already, with the hall they go to and
   * the warehouses whose part is prepared.
   */
  async paperFacts(
    ctx: AuthContext,
    ids: readonly number[],
    batchIds: readonly number[],
  ): Promise<PaperFacts[]> {
    if (ids.length === 0 && batchIds.length === 0) return [];
    const access = await this.access.load(ctx);
    const rows = await this.db
      .select({
        id: salesOrders.id,
        batchId: salesOrders.batchId,
        number: salesOrders.number,
        status: salesOrders.status,
        urgent: salesOrders.urgent,
        pipelineId: salesOrders.pipelineId,
        createdBy: salesOrders.createdBy,
      })
      .from(salesOrders)
      .where(
        and(
          or(idIn(salesOrders.id, ids), idIn(salesOrders.batchId, batchIds)),
          inArray(salesOrders.status, ['CONFIRMED', 'PICKING', 'PACKED', 'DELIVERED']),
          access.visibleSql(),
        ),
      )
      .orderBy(asc(salesOrders.id));
    const parts = Map.groupBy(
      await this.db
        .select({
          orderId: salesOrderPicks.orderId,
          warehouseId: salesOrderPicks.warehouseId,
          status: salesOrderPicks.status,
        })
        .from(salesOrderPicks)
        .where(
          idIn(
            salesOrderPicks.orderId,
            rows.map((row) => row.id),
          ),
        ),
      (part) => part.orderId,
    );
    const names = await this.names.namesOf(
      rows.flatMap((row) => (row.createdBy === null ? [] : [row.createdBy])),
    );
    return rows.map((row) => {
      const mine = parts.get(row.id) ?? [];
      return {
        orderId: row.id,
        batchId: row.batchId,
        number: row.number,
        pipelineId: row.pipelineId,
        urgent: row.urgent,
        hallId:
          row.pipelineId === null
            ? null
            : (access.pipeline(row.pipelineId)?.transferWarehouseId ?? null),
        createdByName: row.createdBy === null ? null : (names.get(row.createdBy) ?? null),
        closed: row.status === 'DELIVERED',
        warehouseIds: new Set(mine.map((part) => part.warehouseId)),
        doneWarehouseIds: new Set(
          mine.flatMap((part) => (part.status === 'DONE' ? [part.warehouseId] : [])),
        ),
      };
    });
  }

  /**
   * Who entered the pipeline's orders, by name: the choices of a transfer board's «Захиалга
   * оруулсан» (owner 2026-12-26). Everyone with an order on the board, counted, and whoever entered
   * one within `AUTHOR_DAYS` days, whose orders the list still finds in the archive. Only what the
   * caller sees counts, as on the board.
   */
  async authors(ctx: AuthContext, pipelineId: number): Promise<OrderAuthor[]> {
    const access = await this.access.load(ctx);
    const stageIds = columnsOf(access, pipelineId).map((stage) => stage.id);
    const onBoard = sql`(${salesOrders.archivedAt} IS NULL AND ${idIn(salesOrders.stageId, stageIds)})`;
    const rows = await this.db
      .select({
        id: salesOrders.createdBy,
        orders: sql<string>`count(*) FILTER (WHERE ${onBoard})`,
      })
      .from(salesOrders)
      .where(
        and(
          eq(salesOrders.pipelineId, pipelineId),
          access.visibleSql(),
          sql`(${onBoard} OR ${salesOrders.createdAt} > now() - make_interval(days => ${AUTHOR_DAYS}::int))`,
        ),
      )
      .groupBy(salesOrders.createdBy);
    const names = await this.names.namesOf(
      rows.flatMap((row) => (row.id === null ? [] : [row.id])),
    );
    return rows
      .flatMap(({ id, orders }) => {
        const name = id === null ? undefined : names.get(id);
        return id === null || !name ? [] : [{ id, name, orders: int(orders) }];
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'mn') || a.id - b.id);
  }

  /**
   * A pipeline's cards per visible live stage, each stage in its own sort, at most
   * `BOARD_LIMITS.cardsPerStage` each, archived orders left out; counts and totals over every
   * card the filters keep.
   */
  async cards(ctx: AuthContext, pipelineId: number, filters: OrderFilters): Promise<StageCards[]> {
    const access = await this.access.load(ctx);
    const stages = columnsOf(access, pipelineId);
    if (stages.length === 0) return [];
    const where =
      and(
        isNull(salesOrders.archivedAt),
        access.visibleSql(),
        ...(await this.filterSql(ctx, filters)),
      ) ?? sql`true`;
    const stageIds = stages.map((stage) => stage.id);
    const sorts = stages.map((stage) => stage.cardSort);
    const { rows } = await this.db.execute<{
      id: string | number;
      number: string | null;
      status: OrderStatus;
      channel: OrderChannel;
      customer_id: string | number;
      fulfilment: Fulfilment;
      payment_method: PaymentMethod;
      delivery_date: string;
      urgent: boolean;
      promised_at: string | Date | null;
      confirmed_at: string | Date | null;
      subtotal: string | null;
      discount_total: string | null;
      total: string | null;
      stage_id: string | number;
      stage_entered_at: string | Date | null;
      created_by: string | number | null;
      created_at: string | Date;
      auto_reason: AutoOrderReason | null;
      note: string | null;
      batch_id: string | number | null;
      line_count: string | number;
      picked: boolean;
    }>(sql`
      SELECT c.*
        FROM unnest(${sql.param(stageIds)}::bigint[], ${sql.param(sorts)}::text[]) AS s(id, sort)
        CROSS JOIN LATERAL (
          SELECT ${salesOrders.id} AS id, ${salesOrders.number} AS number,
                 ${salesOrders.status} AS status, ${salesOrders.channel} AS channel,
                 ${salesOrders.customerId} AS customer_id, ${salesOrders.fulfilment} AS fulfilment,
                 ${salesOrders.paymentMethod} AS payment_method,
                 ${salesOrders.deliveryDate}::text AS delivery_date, ${salesOrders.urgent} AS urgent,
                 ${salesOrders.promisedAt} AS promised_at, ${salesOrders.confirmedAt} AS confirmed_at,
                 ${salesOrders.total}::text AS total,
                 ${salesOrders.subtotal}::text AS subtotal, ${salesOrders.discountTotal}::text AS discount_total,
                 ${salesOrders.stageId} AS stage_id, ${salesOrders.stageEnteredAt} AS stage_entered_at,
                 ${salesOrders.createdBy} AS created_by, ${salesOrders.batchId} AS batch_id,
                 ${salesOrders.createdAt} AS created_at, ${salesOrders.autoReason} AS auto_reason,
                 ${salesOrders.note} AS note,
                 (SELECT count(*) FROM ${salesOrderLines} l
                   WHERE l.order_id = ${salesOrders.id} AND ${access.goodsSql(sql`l.warehouse_id`)}) AS line_count,
                 EXISTS (SELECT 1 FROM ${salesOrderLines} l
                          WHERE l.order_id = ${salesOrders.id} AND l.qty_picked > 0) AS picked
            FROM ${salesOrders}
           WHERE ${salesOrders.stageId} = s.id AND ${where}
           ORDER BY (${salesOrders.urgent} AND ${inArray(salesOrders.status, [...PREPARED_FOR_STATUSES])}) DESC,
                    CASE WHEN s.sort = 'OLDEST' THEN ${salesOrders.id} END ASC,
                    CASE WHEN s.sort = 'DELIVERY' THEN ${salesOrders.deliveryDate} END ASC,
                    CASE WHEN s.sort = 'TOTAL' THEN ${salesOrders.total} END DESC NULLS LAST,
                    CASE WHEN s.sort = 'WAITING' THEN ${salesOrders.stageEnteredAt} END ASC,
                    ${salesOrders.id} DESC
           LIMIT ${BOARD_LIMITS.cardsPerStage}
        ) c`);
    const totals = await this.db
      .select({
        stageId: salesOrders.stageId,
        count: sql<string>`count(*)`,
        total: sql<string>`coalesce(sum(${salesOrders.total}), 0)`,
      })
      .from(salesOrders)
      .where(and(idIn(salesOrders.stageId, stageIds), where))
      .groupBy(salesOrders.stageId);
    const customers = new Map(
      (await this.customers.getMany(rows.map((row) => int(row.customer_id)))).map((c) => [c.id, c]),
    );
    const overdue = await this.customers.overdueOf([...customers.keys()]);
    const names = await this.names.namesOf(
      rows.flatMap((row) => (row.created_by === null ? [] : [int(row.created_by)])),
    );
    const rest = await this.restOfBatches(
      rows.flatMap((row) => (row.batch_id === null ? [] : [int(row.batch_id)])),
      rows.map((row) => int(row.id)),
    );
    const parts = await this.picks.partsOfOrders([
      ...rows.map((row) => int(row.id)),
      ...rest.map((order) => order.id),
    ]);
    const places = new Map(
      [
        ...rows.map((row) => ({
          id: int(row.id),
          createdBy: row.created_by === null ? null : int(row.created_by),
        })),
        ...rest,
      ].map((order) => [order.id, access.warehousesOn({ ...order, pipelineId })]),
    );
    const visibleOn = (orderId: number) => places.get(orderId) ?? null;
    const picksOf = (orderId: number): CardPick[] =>
      (parts.get(orderId) ?? [])
        .filter((part) => visibleOn(orderId)?.has(part.warehouseId) ?? true)
        .map(({ warehouseId, warehouseName, status, pickerName }) => ({
          warehouseId,
          warehouseName,
          status,
          pickerName,
        }));
    const excluded = await this.excludedOf(
      rows.map((row) => int(row.id)),
      visibleOn,
    );
    const loadings = await this.loadings.loadingsOf(rows.map((row) => int(row.id)));
    const preparedChange = await this.preparedChangeOf(rows.map((row) => int(row.id)));
    const reserved = await this.reservations.activeDocsOf(
      'SO',
      rows.map((row) => int(row.id)),
    );
    const now = new Date();
    return stages.map((stage) => {
      const sums = totals.find((entry) => entry.stageId === stage.id);
      return {
        stageId: stage.id,
        count: Number.parseInt(sums?.count ?? '0', 10),
        total: new Decimal(sums?.total ?? 0),
        cards: rows
          .filter((row) => int(row.stage_id) === stage.id)
          .map((row) => {
            const customerId = int(row.customer_id);
            const createdBy = row.created_by === null ? null : int(row.created_by);
            const batchId = row.batch_id === null ? null : int(row.batch_id);
            const promisedAt = instant(row.promised_at);
            const createdAt = instant(row.created_at) ?? new Date(0);
            return {
              id: int(row.id),
              number: row.number,
              status: row.status,
              channel: row.channel,
              customerId,
              customerCode: customers.get(customerId)?.code ?? '',
              customerName: customers.get(customerId)?.name ?? '',
              customerOverdue: overdue.get(customerId) ?? null,
              fulfilment: row.fulfilment,
              paymentMethod: row.payment_method,
              deliveryDate: row.delivery_date,
              urgent: row.urgent,
              promisedAt,
              late: isLate(
                {
                  status: row.status,
                  promisedAt,
                  confirmedAt: instant(row.confirmed_at),
                  createdAt,
                  deliveryDate: row.delivery_date,
                },
                now,
              ),
              total: row.total === null ? null : new Decimal(row.total),
              subtotal: row.subtotal === null ? null : new Decimal(row.subtotal),
              discountTotal: row.discount_total === null ? null : new Decimal(row.discount_total),
              lineCount: int(row.line_count),
              picks: picksOf(int(row.id)),
              excluded: cardExcluded(excluded.get(int(row.id)) ?? []),
              preparedTotal:
                row.total === null || !preparedChange.has(int(row.id))
                  ? null
                  : new Decimal(row.total).plus(preparedChange.get(int(row.id)) ?? 0),
              loading: loadings.get(int(row.id)) ?? null,
              batchId,
              batchRest: rest
                .filter((order) => order.batchId === batchId)
                .map((order) => ({ status: order.status, picks: picksOf(order.id) })),
              createdByName: createdBy === null ? null : (names.get(createdBy) ?? null),
              autoReason: row.auto_reason,
              note: row.note === null || row.note.trim() === '' ? null : row.note,
              createdAt,
              stock: cardStockState(row.status, {
                reserved: reserved.has(int(row.id)),
                picked: row.picked,
              }),
              stageEnteredAt:
                row.stage_entered_at instanceof Date
                  ? row.stage_entered_at
                  : new Date(row.stage_entered_at ?? 0),
            };
          }),
      };
    });
  }

  /** The live orders of these batches that are not among the `shown` ones. */
  private async restOfBatches(batchIds: readonly number[], shown: readonly number[]) {
    if (batchIds.length === 0) return [];
    const orders = await this.db
      .select({
        id: salesOrders.id,
        batchId: salesOrders.batchId,
        status: salesOrders.status,
        createdBy: salesOrders.createdBy,
      })
      .from(salesOrders)
      .where(and(idIn(salesOrders.batchId, [...new Set(batchIds)]), isNull(salesOrders.archivedAt)))
      .orderBy(salesOrders.id);
    const seen = new Set(shown);
    return orders.filter((order) => !seen.has(order.id));
  }

  /** The order list (keyset, newest first) of what the caller sees; the total on the first page. */
  async list(
    ctx: AuthContext,
    query: OrderQuery,
  ): Promise<{ data: OrderSummary[]; nextCursor: string | null; total: number | null }> {
    const access = await this.access.load(ctx);
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const filters: SQL[] = [access.visibleSql(), ...(await this.filterSql(ctx, query))];
    if (query.pipeline === 'none') filters.push(isNull(salesOrders.pipelineId));
    else if (query.pipeline !== undefined) filters.push(eq(salesOrders.pipelineId, query.pipeline));
    if (query.stageId) filters.push(eq(salesOrders.stageId, query.stageId));
    if (query.status) filters.push(eq(salesOrders.status, query.status));
    const archived = query.archived ?? 'exclude';
    if (archived === 'exclude') filters.push(isNull(salesOrders.archivedAt));
    if (archived === 'only') filters.push(isNotNull(salesOrders.archivedAt));
    const after = decodeCursor(query.cursor);
    const paged = typeof after?.id === 'number' ? [lt(salesOrders.id, after.id)] : [];
    const rows = await this.db
      .select({
        id: salesOrders.id,
        number: salesOrders.number,
        status: salesOrders.status,
        channel: salesOrders.channel,
        customerId: salesOrders.customerId,
        fulfilment: salesOrders.fulfilment,
        paymentMethod: salesOrders.paymentMethod,
        deliveryDate: salesOrders.deliveryDate,
        total: salesOrders.total,
        pipelineId: salesOrders.pipelineId,
        stageId: salesOrders.stageId,
        archivedAt: salesOrders.archivedAt,
        createdBy: salesOrders.createdBy,
        createdAt: salesOrders.createdAt,
        // Spelled out: a single-table select leaves columns unqualified.
        lineCount: sql<string>`(SELECT count(*) FROM sales_order_lines l
          WHERE l.order_id = sales_orders.id AND ${access.goodsSql(sql`l.warehouse_id`)})`,
      })
      .from(salesOrders)
      .where(and(...filters, ...paged))
      .orderBy(desc(salesOrders.id))
      .limit(limit + 1);
    const page = toPage(rows, limit, (row) => ({ id: row.id }));
    let total: number | null = null;
    if (!query.cursor) {
      const [counted] = await this.db
        .select({ count: sql<string>`count(*)` })
        .from(salesOrders)
        .where(and(...filters));
      total = Number.parseInt(counted?.count ?? '0', 10);
    }
    const customers = new Map(
      (await this.customers.getMany(page.data.map((row) => row.customerId))).map((customer) => [
        customer.id,
        customer,
      ]),
    );
    const names = await this.names.namesOf(
      page.data.flatMap((row) => (row.createdBy === null ? [] : [row.createdBy])),
    );
    const overdue = await this.customers.overdueOf([...customers.keys()]);
    return {
      data: page.data.map(({ createdBy, lineCount, ...row }) => ({
        ...row,
        customerCode: customers.get(row.customerId)?.code ?? '',
        customerName: customers.get(row.customerId)?.name ?? '',
        customerOverdue: overdue.get(row.customerId) ?? null,
        lineCount: Number.parseInt(lineCount, 10),
        pipelineName:
          row.pipelineId === null ? null : (access.pipeline(row.pipelineId)?.name ?? null),
        stageName: row.stageId === null ? null : (access.stage(row.stageId)?.stage.name ?? null),
        createdByName: createdBy === null ? null : (names.get(createdBy) ?? null),
      })),
      nextCursor: page.nextCursor,
      total,
    };
  }

  /** The filters as conditions on `sales_orders`; a customer search goes through partners. */
  async filterSql(ctx: AuthContext, filters: OrderFilters): Promise<SQL[]> {
    const where: SQL[] = [];
    const q = text(filters.q);
    if (q) {
      const customerIds = await this.customers.idsWhere(ctx, {
        field: 'search',
        op: 'CONTAINS',
        text: q,
      });
      // Up to four digits are the number's last ones («0003» finds 20261031_0003, owner
      // 2026-11-10), not a date inside it; anything longer matches anywhere in the number.
      const byNumber = /^\d{1,4}$/.test(q)
        ? ilike(salesOrders.number, `%${q}`)
        : ilike(salesOrders.number, like(q));
      where.push(
        customerIds.length > 0
          ? (or(byNumber, idIn(salesOrders.customerId, customerIds)) ?? byNumber)
          : byNumber,
      );
    }
    if (filters.customerId) where.push(eq(salesOrders.customerId, filters.customerId));
    if (filters.warehouseId) {
      where.push(
        sql`EXISTS (SELECT 1 FROM ${salesOrderLines} l
                    WHERE l.order_id = ${salesOrders.id} AND l.warehouse_id = ${filters.warehouseId})`,
      );
    }
    if (filters.mine) where.push(eq(salesOrders.createdBy, ctx.userId));
    if (filters.createdById) where.push(eq(salesOrders.createdBy, filters.createdById));
    if (filters.channel) where.push(eq(salesOrders.channel, filters.channel));
    if (filters.fulfilment) where.push(eq(salesOrders.fulfilment, filters.fulfilment));
    if (filters.paymentMethod) where.push(eq(salesOrders.paymentMethod, filters.paymentMethod));
    if (filters.deliveryFrom) where.push(gte(salesOrders.deliveryDate, filters.deliveryFrom));
    if (filters.deliveryTo) where.push(lte(salesOrders.deliveryDate, filters.deliveryTo));
    return where;
  }

  /** Full orders, batched: lines, parts, products, units, customers, events, moves, names. */
  /** The lines still taken off these orders (ADR-0175 #2), of the warehouses the caller sees. */
  /**
   * By how much each order's total moves when its lines are billed at their prepared quantities
   * (the picked count; what left, for a line sold before the counts were kept), priced the way
   * the sale's invoice prices them (`invoicePartsFor`). Only orders with a line counted at another
   * quantity than ordered are in the map; an unpriced line changes nothing.
   */
  async preparedChangeOf(orderIds: readonly number[]): Promise<Map<number, Decimal>> {
    const result = new Map<number, Decimal>();
    if (orderIds.length === 0) return result;
    const lines = await this.db
      .select()
      .from(salesOrderLines)
      .where(
        and(
          idIn(salesOrderLines.orderId, orderIds),
          sql`coalesce(${salesOrderLines.qtyPicked}, ${salesOrderLines.qtyDelivered}) IS DISTINCT FROM ${salesOrderLines.qtyBase}`,
          sql`coalesce(${salesOrderLines.qtyPicked}, ${salesOrderLines.qtyDelivered}) IS NOT NULL`,
          sql`${salesOrderLines.total} IS NOT NULL`,
        ),
      );
    if (lines.length === 0) return result;
    const parts = await this.db
      .select()
      .from(salesOrderLineParts)
      .where(
        idIn(
          salesOrderLineParts.lineId,
          lines.map((line) => line.id),
        ),
      )
      .orderBy(asc(salesOrderLineParts.lineId), asc(salesOrderLineParts.partNo));
    const zero = new Decimal(0);
    for (const line of lines) {
      const prepared = line.qtyPicked ?? line.qtyDelivered ?? zero;
      const frozen = parts.filter((part) => part.lineId === line.id);
      let total = zero;
      if (prepared.gt(0)) {
        const billed = invoicePartsFor(prepared, frozen, {
          productUnitId: line.productUnitId,
          uomName: '',
        });
        if (billed.length === 0) continue;
        total = billed.reduce((sum, part) => sum.plus(part.total), zero);
      }
      const change = total.minus(line.total ?? zero);
      result.set(line.orderId, (result.get(line.orderId) ?? zero).plus(change));
    }
    return result;
  }

  async excludedOf(
    orderIds: readonly number[],
    /** The warehouses the caller sees on an order; null: all of them. */
    visibleOn: (orderId: number) => ReadonlySet<number> | null,
    executor: Db | Tx = this.db,
  ): Promise<Map<number, ExcludedLine[]>> {
    const result = new Map<number, ExcludedLine[]>();
    if (orderIds.length === 0) return result;
    const rows = (
      await executor
        .select()
        .from(salesOrderExcludedLines)
        .where(
          and(
            idIn(salesOrderExcludedLines.orderId, orderIds),
            isNull(salesOrderExcludedLines.restoredAt),
          ),
        )
        .orderBy(asc(salesOrderExcludedLines.id))
    ).filter((row) => visibleOn(row.orderId)?.has(row.warehouseId) ?? true);
    if (rows.length === 0) return result;
    const products = new Map(
      (await this.catalog.getMany([...new Set(rows.map((row) => row.productId))], executor)).map(
        (product) => [product.id, product],
      ),
    );
    const units = await this.units.describe(
      [...new Set(rows.map((row) => row.productUnitId))],
      executor,
    );
    const names = await this.names.namesOf(
      rows.flatMap((row) => (row.excludedBy === null ? [] : [row.excludedBy])),
    );
    for (const row of rows) {
      const product = products.get(row.productId);
      const list = result.get(row.orderId) ?? [];
      list.push({
        id: row.id,
        productId: row.productId,
        productSku: product?.sku ?? '',
        productName: product?.name ?? '',
        productUnitId: row.productUnitId,
        expiryBarcode: row.expiryBarcode,
        unitName: units.get(row.productUnitId)?.uomName ?? '',
        qty: row.qty,
        originalQty: row.originalQty,
        qtyBase: row.qtyBase,
        baseUnitName: product?.baseUnit.uomName ?? '',
        warehouseId: row.warehouseId,
        total: row.total,
        excludedByName: row.excludedBy === null ? null : (names.get(row.excludedBy) ?? null),
        excludedAt: row.excludedAt,
      });
      result.set(row.orderId, list);
    }
    return result;
  }

  async details(
    orders: readonly OrderRow[],
    access: Access,
    executor: Db | Tx = this.db,
  ): Promise<OrderDetail[]> {
    if (orders.length === 0) return [];
    const ids = orders.map((order) => order.id);
    const lines = await executor
      .select()
      .from(salesOrderLines)
      .where(idIn(salesOrderLines.orderId, ids))
      .orderBy(asc(salesOrderLines.orderId), asc(salesOrderLines.lineNo));
    const parts =
      lines.length === 0
        ? []
        : await executor
            .select()
            .from(salesOrderLineParts)
            .where(
              idIn(
                salesOrderLineParts.lineId,
                lines.map((line) => line.id),
              ),
            )
            .orderBy(asc(salesOrderLineParts.lineId), asc(salesOrderLineParts.partNo));
    const products = new Map(
      (await this.catalog.getMany([...new Set(lines.map((line) => line.productId))], executor)).map(
        (product) => [product.id, product],
      ),
    );
    const units = await this.units.describe(
      [
        ...new Set([
          ...lines.map((line) => line.productUnitId),
          ...parts.map((part) => part.productUnitId),
        ]),
      ],
      executor,
    );
    const barcodeRows = await this.barcodes.ofUnits(
      [
        ...new Set([
          ...lines.map((line) => line.productUnitId),
          ...[...products.values()].map((product) => product.baseUnit.id),
        ]),
      ],
      executor,
    );
    const barcodes = new Map<number, string>();
    for (const barcode of barcodeRows) {
      if (barcode.isPrimary || !barcodes.has(barcode.productUnitId)) {
        barcodes.set(barcode.productUnitId, barcode.code);
      }
    }
    const customers = new Map(
      (
        await this.customers.getMany(
          [...new Set(orders.map((order) => order.customerId))],
          executor,
        )
      ).map((customer) => [customer.id, customer]),
    );
    const events = await executor
      .select()
      .from(orderStatusEvents)
      .where(idIn(orderStatusEvents.orderId, ids))
      .orderBy(asc(orderStatusEvents.id));
    const moves = await executor
      .select()
      .from(salesStageMoves)
      .where(idIn(salesStageMoves.orderId, ids))
      .orderBy(asc(salesStageMoves.id));
    const pickBins = new Map(
      (
        await this.bins.getMany(
          [...new Set(lines.flatMap((line) => (line.pickBinId === null ? [] : [line.pickBinId])))],
          executor,
        )
      ).map((bin) => [bin.id, bin.code]),
    );
    const boardIds = [
      ...new Set(
        orders.flatMap((order) => {
          const boardId =
            order.pipelineId === null ? undefined : access.pipeline(order.pipelineId)?.boardId;
          return boardId === undefined ? [] : [boardId];
        }),
      ),
    ];
    const boards = new Map(
      boardIds.length === 0
        ? []
        : (
            await executor
              .select({ id: salesBoards.id, name: salesBoards.name })
              .from(salesBoards)
              .where(idIn(salesBoards.id, boardIds))
          ).map((board) => [board.id, board.name]),
    );
    const stageIds = [
      ...new Set(
        moves.flatMap((move) =>
          move.fromStageId === null ? [move.toStageId] : [move.fromStageId, move.toStageId],
        ),
      ),
    ];
    const stageNames = new Map(
      stageIds.length === 0
        ? []
        : (
            await executor
              .select({ id: salesStages.id, name: salesStages.name })
              .from(salesStages)
              .where(idIn(salesStages.id, stageIds))
          ).map((stage) => [stage.id, stage.name]),
    );
    const changes = await executor
      .select()
      .from(salesOrderChanges)
      .where(idIn(salesOrderChanges.orderId, ids))
      .orderBy(asc(salesOrderChanges.version));
    const names = await this.names.namesOf([
      ...changes.flatMap((change) => (change.actorId === null ? [] : [change.actorId])),
      ...orders.flatMap((order) => (order.createdBy === null ? [] : [order.createdBy])),
      ...events.flatMap((event) => (event.actorId === null ? [] : [event.actorId])),
      ...moves.flatMap((move) => (move.actorId === null ? [] : [move.actorId])),
    ]);
    const nameOf = (id: number | null) => (id === null ? null : (names.get(id) ?? null));
    const overdue = await this.customers.overdueOf(orders.map((order) => order.customerId));
    const picks = await this.picks.partsOfOrders(ids, executor);
    const visibleOn = new Map(orders.map((order) => [order.id, access.warehousesOn(order)]));
    const excluded = await this.excludedOf(ids, (id) => visibleOn.get(id) ?? null, executor);
    const loadings = await this.loadings.loadingsOf(ids, executor);
    return orders.map((order) => {
      const {
        createdBy,
        submittedBy: _submitted,
        cancelledBy: _cancelled,
        pickedBy: _picked,
        deliveredBy: _delivered,
        archivedBy: _archived,
        ...rest
      } = order;
      const pipeline = order.pipelineId === null ? undefined : access.pipeline(order.pipelineId);
      const customer = customers.get(order.customerId);
      const visible = visibleOn.get(order.id) ?? null;
      const seesWarehouse = (warehouseId: number) => visible === null || visible.has(warehouseId);
      return {
        ...rest,
        customerCode: customer?.code ?? '',
        customerName: customer?.name ?? '',
        customerOverdue: overdue.get(order.customerId) ?? null,
        boardId: pipeline?.boardId ?? null,
        boardName: pipeline ? (boards.get(pipeline.boardId) ?? null) : null,
        pipelineName: pipeline?.name ?? null,
        stageName:
          order.stageId === null ? null : (access.stage(order.stageId)?.stage.name ?? null),
        createdByName: nameOf(createdBy),
        canEdit:
          access.canEdit(order) || (access.ctx?.permissions.has('sales.boards.manage') ?? false),
        lines: lines
          .filter((line) => line.orderId === order.id && seesWarehouse(line.warehouseId))
          .map((line) => lineView(line, products, units, parts, pickBins, barcodes)),
        picks: (picks.get(order.id) ?? []).filter((part) => seesWarehouse(part.warehouseId)),
        excludedLines: excluded.get(order.id) ?? [],
        loading: loadings.get(order.id) ?? null,
        moves: moves
          .filter((move) => move.orderId === order.id)
          .map((move) => ({
            fromStageId: move.fromStageId,
            toStageId: move.toStageId,
            fromStageName:
              move.fromStageId === null ? null : (stageNames.get(move.fromStageId) ?? null),
            toStageName: stageNames.get(move.toStageId) ?? null,
            actorId: move.actorId,
            actorName: nameOf(move.actorId),
            auto: move.auto,
            createdAt: move.createdAt,
          })),
        changes: changes
          .filter((change) => change.orderId === order.id)
          .map((change) => ({
            version: change.version,
            status: change.status,
            fields: change.fields as OrderFieldChange[],
            lines: (change.lines as OrderLineChange[]).filter(
              (line) =>
                seesWarehouse(line.warehouseId) ||
                (line.fromWarehouseId !== undefined && seesWarehouse(line.fromWarehouseId)),
            ),
            // A keeper sees only their lines, so not the order's money either.
            totalBefore: visible === null ? change.totalBefore : null,
            totalAfter: visible === null ? change.totalAfter : null,
            actorId: change.actorId,
            actorName: nameOf(change.actorId),
            createdAt: change.createdAt,
          }))
          // Another warehouse's work alone says nothing to this keeper (ADR-0415).
          .filter(
            (change) => visible === null || change.lines.length > 0 || change.fields.length > 0,
          ),
        events: events
          .filter((event) => event.orderId === order.id)
          .map((event) => ({
            fromStatus: event.fromStatus,
            toStatus: event.toStatus,
            reason: event.reason,
            actorId: event.actorId,
            actorName: nameOf(event.actorId),
            createdAt: event.createdAt,
          })),
      };
    });
  }
}

/** The card's red block: the count, the sum and the first lines (ADR-0175 #2). */
function cardExcluded(lines: readonly ExcludedLine[]): CardExcluded {
  return {
    count: lines.length,
    total: lines.reduce((sum, line) => sum.plus(line.total ?? 0), new Decimal(0)),
    lines: lines.slice(0, BOARD_LIMITS.excludedOnCard).map((line) => ({
      productName: line.productName,
      qty: line.qty,
      unitName: line.unitName,
    })),
  };
}

export function lineView(
  line: LineRow,
  products: ReadonlyMap<number, ProductSummary>,
  units: ReadonlyMap<number, { uomName: string; uomCode?: string | null }>,
  parts: readonly (typeof salesOrderLineParts.$inferSelect)[],
  pickBins: ReadonlyMap<number, string>,
  barcodes: ReadonlyMap<number, string>,
): OrderLine {
  const product = products.get(line.productId);
  // Only the historical sold/priced BOX unit identifies packaging. A BLOCK or arbitrary
  // conversion is not a box, and a current catalog factor must never replace a frozen one.
  const boxFactors =
    units.get(line.productUnitId)?.uomCode === 'BOX'
      ? [line.factorSnapshot]
      : parts
          .filter(
            (part) => part.lineId === line.id && units.get(part.productUnitId)?.uomCode === 'BOX',
          )
          .map((part) => part.factorSnapshot);
  const knownBoxes = [...new Set(boxFactors.map((factor) => factor.toString()))];
  const boxFactor = knownBoxes.length === 1 ? new Decimal(knownBoxes[0]!) : null;
  return {
    id: line.id,
    lineNo: line.lineNo,
    productId: line.productId,
    productSku: product?.sku ?? '',
    boxFactorSnapshot: boxFactor?.gt(1) && boxFactor.isInteger() ? boxFactor : null,
    barcode:
      line.expiryBarcode ??
      barcodes.get(line.productUnitId) ??
      (product ? barcodes.get(product.baseUnit.id) : undefined) ??
      null,
    productName: product?.name ?? '',
    productUnitId: line.productUnitId,
    expiryBarcode: line.expiryBarcode,
    unitName: units.get(line.productUnitId)?.uomName ?? '',
    qty: line.qty,
    originalQty: line.originalQty,
    factorSnapshot: line.factorSnapshot,
    qtyBase: line.qtyBase,
    baseUnitName: product?.baseUnit.uomName ?? '',
    warehouseId: line.warehouseId,
    qtyApproved: line.qtyApproved,
    qtyBackordered: line.qtyBackordered,
    qtyPicked: line.qtyPicked,
    qtyPickedBefore: line.qtyPickedBefore,
    pickBinId: line.pickBinId,
    pickBinCode: line.pickBinId === null ? null : (pickBins.get(line.pickBinId) ?? null),
    qtyDelivered: line.qtyDelivered,
    subtotal: line.subtotal,
    discountAmount: line.discountAmount,
    total: line.total,
    freeQtyBase: line.freeQtyBase,
    parts: parts
      .filter((part) => part.lineId === line.id)
      .map((part) => ({
        productUnitId: part.productUnitId,
        uomName: part.uomName,
        basis: part.basis,
        qty: part.qty,
        factorSnapshot: part.factorSnapshot,
        qtyBase: part.qtyBase,
        listPrice: part.listPrice,
        unitPrice: part.unitPrice,
        subtotal: part.subtotal,
        discountAmount: part.discountAmount,
        total: part.total,
        applied: part.applied,
      })),
  };
}
