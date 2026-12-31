import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Decimal } from '@tugeel/shared/money';
import { normalizeMnPhone } from '@tugeel/shared/phone';
import {
  type AutoOrderReason,
  FINISHED_STATUSES,
  type Fulfilment,
  isCancellable,
  isEditable,
  isFinished,
  isUnattendedChannel,
  LINE_EDIT_LIMIT,
  LINE_EDIT_STATUSES,
  MANAGER_EDITABLE_STATUSES,
  ORDER_LIMITS,
  PARTY_EDIT_STATUSES,
  PREPARED_FOR_STATUSES,
  PROMISE_MAX_DAYS,
  type OrderChannel,
  orderHeaderIssues,
  type OrderStatus,
  type PaymentMethod,
  type PrintKind,
} from '@tugeel/shared/sales';
import { NOTIFIED_BACKORDER_LINES } from '@tugeel/shared/notifications';
import { businessDate, isIsoDate } from '@tugeel/shared/time';
import { and, asc, desc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import { idIn } from '../../../common/db/days';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { databaseErrorOf } from '../../../common/errors/problem-details';
import { CatalogService, type ProductSummary, UnitConversionService } from '../../catalog';
import {
  type Actor,
  actorUserId,
  type AuditActor,
  type AuditEntry,
  AuditService,
  type AuthContext,
  OrgService,
  systemActor,
} from '../../identity';
import {
  BinsService,
  type Movement,
  ProductLocationsService,
  ReservationService,
  StockPostingService,
  StockQueryService,
  TransfersService,
} from '../../inventory';
import { CustomerAddressesService, CustomersService, type LockedCustomer } from '../../partners';
import { PriceQuoteService, type QuotedLine } from '../../pricing';
import {
  EXPIRY_SALE_POSTING,
  type ExpirySalePosting,
  type BackorderedLine,
  CREDIT_CHECKER,
  type CreditChecker,
  ORDER_LISTENER,
  type OrderListener,
  SALE_LISTENER,
  SALE_SINK,
  type SaleEbarimtBuyer,
  type SaleListener,
  type SaleSink,
  type SaleSnapshot,
} from '../hooks';
import { diffOrder, type OrderLineChange } from './order-changes';
import {
  orderStatusEvents,
  salesBoards,
  salesOrderChanges,
  salesOrderExcludedLines,
  salesOrderLineParts,
  salesOrderLines,
  salesOrders,
  salesPipelines,
  salesStageMoves,
  salesStages,
} from '../schema';
import {
  type Access,
  assertMayPickIn,
  isContext,
  SalesAccessService,
  type StageView,
} from './sales-access.service';
import { type OrderDetail, SalesOrderQueryService } from './sales-order-query.service';
import { SalesCardAdvanceService } from './sales-card-advance.service';
import { isWaiting, maySend } from './transfer-sending';
import { SalesPicksService } from './sales-picks.service';
import { type Placement, SalesPipelinesService } from './sales-pipelines.service';
import { SalesSettingsService } from './sales-settings.service';

type OrderRow = typeof salesOrders.$inferSelect;

/** Any of them orders the work (ADR-0409): the warehouse lead, the office, who moves any card. */
const PRIORITY_RIGHTS = [
  'sales.orders.pickLead',
  'sales.orders.manage',
  'sales.orders.moveAny',
] as const;

/** The caller without their warehouses' bounds: the order's history is written of every line. */
const everyLine = (ctx: AuthContext): Actor => ({ kind: 'STAFF', userId: ctx.userId });

function assertPromise(at: Date): void {
  if (at.getTime() > Date.now() + PROMISE_MAX_DAYS * 24 * 3_600_000) {
    throw invalid('promisedAt', 'max', `at most ${PROMISE_MAX_DAYS} days ahead`);
  }
}
type LineRow = typeof salesOrderLines.$inferSelect;

export interface OrderLineInput {
  expiryBarcode?: string | null;
  productUnitId: number;
  /** In the unit. */
  qty: Decimal;
}

export interface OrderInput {
  customerId: number;
  /** The updatedAt the client read (ADR-0130); a save over a newer change is refused. */
  expectedUpdatedAt?: string | null;
  /** The pipeline a new order goes in (ADR-0057 #4); null = the channel's default. */
  pipelineId?: number | null;
  /** A stage without an action of that pipeline («+»); null = the pipeline's landing stage. */
  stageId?: number | null;
  fulfilment: Fulfilment;
  deliveryDate: string;
  addressId: number | null;
  contactName: string | null;
  contactPhone: string | null;
  paymentMethod: PaymentMethod;
  note: string | null;
  /** Of a new order (ADR-0409); a later save leaves them, `setPriority` changes them. */
  urgent?: boolean;
  /** A hall movement whose app did not ask how it goes (ADR-0418). */
  loadUnchosen?: boolean;
  promisedAt?: Date | null;
  lines: readonly OrderLineInput[];
}

/**
 * One «Засвар» save from the board (ADR-0175): quantities changed in place, lines taken off or
 * put back, products added. Untouched lines keep everything; changed ones keep the order's prices.
 */
/** The accountant's change of an order's customer and payment method (ADR-0180). */
export interface PartyInput {
  /** The order's updatedAt as read: a newer change answers ORDER_CHANGED. */
  expectedUpdatedAt: string;
  customerId: number;
  paymentMethod: PaymentMethod;
  /** How the goods are taken; unchanged when absent (owner 2026-12-08). */
  fulfilment?: Fulfilment;
  /** The delivery day, a past one too; unchanged when absent (owner 2026-12-08). */
  deliveryDate?: string;
  /**
   * The delivery address, one of the customer's: required when a delivery changes customer or a
   * pickup becomes a delivery.
   */
  addressId: number | null;
}

/** «Шинэ байршлаас бэлдэх» (ADR-0357): the lines to move; empty, every line that waits. */
export interface RehomeInput {
  expectedUpdatedAt: string;
  lineIds: readonly number[];
}

export interface LineEditInput {
  /** The order's updatedAt as the dialog read it: required, a newer change answers ORDER_CHANGED. */
  expectedUpdatedAt: string;
  /** New quantities in the line's unit. */
  lines: readonly { lineId: number; qty: Decimal }[];
  /** Lines taken off (kept in red, ADR-0175 #2). */
  exclude: readonly number[];
  /** Taken-off lines put back, at their old quantity unless one is given. */
  restore: readonly { excludedId: number; qty: Decimal | null }[];
  /** Products added, each in its home warehouse at today's prices. */
  add: readonly OrderLineInput[];
}

/** One line of the pick form (ADR-0056 #5): the quantity to pick and where from. */
export interface PickLineInput {
  lineId: number;
  qty: Decimal;
  binId: number;
}

/** What the pick form proposes for a line: the fixed shelf, else the shelves holding stock. */
export interface PickLineInfo extends ProductShelves {
  lineId: number;
  warehouseId: number;
}

/** A product's shelves in a warehouse: the proposed one (fixed, else the fullest), those holding it. */
export interface ProductShelves {
  proposedBinId: number | null;
  bins: { id: number; code: string; onHand: Decimal }[];
}

const NO_SHELVES: ProductShelves = { proposedBinId: null, bins: [] };

/** A card's move (ADR-0056 #3): the stage, a CANCEL stage's reason, an organisation (ADR-0302). */
export interface MoveInput {
  stageId: number;
  /** ADR-0399: the stage the caller saw the card on; absent from an app of before it. */
  fromStageId?: number | null;
  reason?: string | null;
  /** ADR-0302: the organisation the board's lookup found for a stage issuing its VAT receipt. */
  ebarimtBuyer?: { tin: string; name: string } | null;
}

export interface MoveResult {
  order: OrderDetail;
  /** The documents the stage prints on arrival. */
  print: PrintKind[];
}

/** What the order screen shows for a product it may add (ADR-0055 #3). */
export interface ProductOrderInfo {
  productId: number;
  homeWarehouseId: number | null;
  /** Active and complete (ADR-0044). */
  sellable: boolean;
  /** Base units available in the home warehouse. */
  available: Decimal;
}

/** ADR-0330: the label of what the hall's automatic ordering did (status events, the audit). */
export const HALL_MIN_LABEL = 'hall-min';
/** ADR-0330: a hall's order is open (its goods still to come) in these statuses. */
const HALL_OPEN_STATUSES: readonly OrderStatus[] = [
  'DRAFT',
  'SUBMITTED',
  'APPROVAL_PENDING',
  'CONFIRMED',
  'PICKING',
  'PACKED',
];
/** Products looked up at once (bound parameters). */
const HALL_SLICE = 5_000;
/** Price parts written by one statement. */
const PARTS_PER_INSERT = 1_000;

/** The events of an order the store sent itself (ADR-0079 #5) are labelled with the app. */
export const CUSTOMER_APP_LABEL = 'customer-app';
/** The label of a status event the phone AI line wrote (ADR-0232 #5). */
export const PHONE_AI_LABEL = 'phone-ai';

/** The states whose goods have left in a sale (or a transfer): a move only moves them. */
const SOLD_STATUSES: readonly OrderStatus[] = ['DELIVERED', 'INVOICED', 'CLOSED'];

const text = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
};

/**
 * Customer orders (architecture §5.6, ADR-0055, ADR-0056, ADR-0057). An order is numbered when
 * created, in the company format; a draft holds the header and its lines; the submit confirms it
 * in one transaction: the order row, then the customer row (credit check), then the quote, then
 * the stock rows of every line's home warehouse in key order. Every action first locks the order
 * and asks `SalesAccessService` whether the caller sees it (404 otherwise); the answer to a
 * write is not filtered. Finance joins through two hooks (ADR-0060 #1): the credit checker at the
 * submit and the sale sink at the sale; without them every order passes and a sale ends DELIVERED.
 * A third hook tells notifications of every sale (ADR-0062 #4).
 */
@Injectable()
export class SalesOrdersService implements OnModuleInit {
  private creditChecker: CreditChecker | null = null;
  private saleSink: SaleSink | null = null;
  private saleListener: SaleListener | null = null;
  private orderListener: OrderListener | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly catalog: CatalogService,
    private readonly units: UnitConversionService,
    private readonly customers: CustomersService,
    private readonly addresses: CustomerAddressesService,
    private readonly locations: ProductLocationsService,
    private readonly reservations: ReservationService,
    private readonly quotes: PriceQuoteService,
    private readonly access: SalesAccessService,
    private readonly pipelines: SalesPipelinesService,
    private readonly queries: SalesOrderQueryService,
    private readonly settings: SalesSettingsService,
    private readonly posting: StockPostingService,
    private readonly bins: BinsService,
    private readonly stock: StockQueryService,
    private readonly org: OrgService,
    private readonly transfers: TransfersService,
    private readonly picks: SalesPicksService,
    private readonly advance: SalesCardAdvanceService,
    private readonly moduleRef: ModuleRef,
  ) {}

  private expiry(): ExpirySalePosting {
    return this.moduleRef.get<ExpirySalePosting>(EXPIRY_SALE_POSTING, { strict: false });
  }

  onModuleInit(): void {
    this.creditChecker = this.hook<CreditChecker>(CREDIT_CHECKER);
    this.saleSink = this.hook<SaleSink>(SALE_SINK);
    this.saleListener = this.hook<SaleListener>(SALE_LISTENER);
    this.orderListener = this.hook<OrderListener>(ORDER_LISTENER);
  }

  /** A bound hook, or null when its module is not loaded (the worker, sales-only tests). */
  private hook<T>(token: symbol): T | null {
    try {
      return this.moduleRef.get<T>(token, { strict: false });
    } catch {
      return null;
    }
  }

  /**
   * A draft, placed in its pipeline's stage when one is configured (ADR-0057 #4), numbered last
   * in the same transaction (ADR-0057 #3).
   */
  async create(ctx: AuthContext, input: OrderInput): Promise<OrderDetail> {
    const id = await inTransaction(this.db, (tx) =>
      this.createInTx(tx, ctx, input, {
        channel: 'ADMIN',
        placement: () =>
          this.pipelines.placementFor(
            ctx,
            'ADMIN',
            input.pipelineId ?? null,
            input.stageId ?? null,
            tx,
          ),
      }),
    );
    return this.queries.detail(ctx, id);
  }

  /**
   * A draft on its channel inside the caller's transaction: the header checked, then placed where
   * `placement` says (the office: `create`; the rep app: ADR-0061 #6), numbered last unless
   * `numberLater` (a submit in the same transaction draws the number after the stock's locks).
   */
  async createInTx(
    tx: Tx,
    ctx: AuditActor,
    input: OrderInput,
    options: {
      channel: OrderChannel;
      placement: () => Promise<Placement | null>;
      numberLater?: boolean;
      /** ADR-0330: the system makes this order by itself, for this reason. */
      autoReason?: AutoOrderReason;
    },
  ): Promise<number> {
    const header = await this.checkedHeader(tx, input);
    // One sent late from a phone without the network may name an hour already past.
    if (input.promisedAt) assertPromise(input.promisedAt);
    const placement = await options.placement();
    const [row] = await tx
      .insert(salesOrders)
      .values({
        ...header,
        channel: options.channel,
        createdBy: actorUserId(ctx),
        // An app order names the store's account instead of a staff author (ADR-0079 #5).
        customerUserId: ctx.kind === 'CUSTOMER' ? ctx.customerUserId : null,
        autoReason: options.autoReason ?? null,
        urgent: input.urgent ?? false,
        loadUnchosen: input.loadUnchosen ?? false,
        promisedAt: input.promisedAt ?? null,
        ...(placement
          ? {
              pipelineId: placement.pipelineId,
              stageId: placement.stageId,
              stageEnteredAt: sql`now()`,
            }
          : {}),
      })
      .returning({ id: salesOrders.id });
    if (!row) throw new Error('sales order insert returned no row');
    // Only office sales use the office quote. Customer applications keep their own contracts.
    const lines =
      options.channel === 'ADMIN'
        ? await this.saleLines(tx, placement?.pipelineId ?? null, input.lines, false)
        : input.lines;
    await this.writeLines(tx, row.id, lines);
    // ADR-0330: a hall's order never asks twice for what an open order of the hall already asks.
    const dropped = placement
      ? await this.settleHallDuplicatesInTx(tx, row.id, placement.pipelineId, options.autoReason)
      : [];
    await this.event(tx, ctx, row.id, null, 'DRAFT', null);
    if (placement) {
      await tx.insert(salesStageMoves).values({
        orderId: row.id,
        fromStageId: null,
        toStageId: placement.stageId,
        actorId: actorUserId(ctx),
      });
    }
    const number = options.numberLater ? null : await this.numberInTx(tx, row.id);
    await this.audit.record(tx, ctx, {
      action: 'CREATE',
      entity: 'sales_orders',
      entityId: row.id,
      after: {
        ...header,
        ...(input.urgent ? { urgent: true } : {}),
        ...(input.promisedAt ? { promisedAt: input.promisedAt.toISOString() } : {}),
        number,
        ...(options.channel === 'ADMIN' ? {} : { channel: options.channel }),
        lines: lines.length,
        pipelineId: placement?.pipelineId ?? null,
        stageId: placement?.stageId ?? null,
        ...(options.autoReason ? { autoReason: options.autoReason } : {}),
        ...(dropped.length > 0 ? { hallDuplicates: dropped } : {}),
      },
    });
    return row.id;
  }

  /**
   * ADR-0330, the hall's orders never twice. For an order just written (a draft) on a TRANSFER
   * pipeline, against the hall's other open orders (any transfer pipeline into the same warehouse,
   * not yet transferred, cancelled or archived):
   * - an automatic order (`autoReason`) drops every line whose product an open order of the hall
   *   already asks for; nothing left answers `HALL_NOTHING_TO_ORDER`;
   * - a person's order takes the product off an open automatic order not yet being picked (the
   *   person's quantity stands; an automatic order left empty is cancelled), and drops its own line
   *   of a product an automatic order is already picking; nothing left answers 409
   *   `HALL_ALREADY_ORDERED` with those orders.
   * The orders it changes are locked FOR UPDATE in id order. Answers the products it dropped.
   */
  private async settleHallDuplicatesInTx(
    tx: Tx,
    orderId: number,
    pipelineId: number,
    autoReason: AutoOrderReason | undefined,
  ): Promise<{ productId: number; orderId: number }[]> {
    const [pipeline] = await tx
      .select({ kind: salesPipelines.kind, hallId: salesPipelines.transferWarehouseId })
      .from(salesPipelines)
      .where(eq(salesPipelines.id, pipelineId));
    if (!pipeline || pipeline.kind !== 'TRANSFER' || pipeline.hallId === null) return [];
    const mine = await tx
      .select({
        id: salesOrderLines.id,
        productId: salesOrderLines.productId,
        warehouseId: salesOrderLines.warehouseId,
      })
      .from(salesOrderLines)
      .where(eq(salesOrderLines.orderId, orderId));
    // Goods that live in this very hall (ADR-0401) have no warehouse to send them.
    const own = mine.find((line) => line.warehouseId === pipeline.hallId);
    if (own) {
      throw new AppError('HALL_OWN_PRODUCT', `product ${own.productId} lives in this hall`, {
        productId: own.productId,
      });
    }
    const productIds = [...new Set(mine.map((line) => line.productId))];
    if (productIds.length === 0) return [];
    const others = await this.openHallLinesInTx(tx, pipeline.hallId, productIds, orderId);
    const drop = new Map<number, number>();
    if (autoReason !== undefined) {
      for (const other of others) {
        if (!drop.has(other.productId)) drop.set(other.productId, other.orderId);
      }
    } else {
      const autos = [
        ...new Set(others.filter((o) => o.autoReason !== null).map((o) => o.orderId)),
      ].sort((a, b) => a - b);
      const lockedOrders =
        autos.length === 0
          ? []
          : await tx
              .select()
              .from(salesOrders)
              .where(idIn(salesOrders.id, autos))
              .orderBy(asc(salesOrders.id))
              .for('update');
      const parts = await this.picks.partsOfOrders(autos, tx);
      const replacedBy = (await this.numberOf(tx, orderId)) ?? String(orderId);
      for (const auto of lockedOrders) {
        if (!HALL_OPEN_STATUSES.includes(auto.status)) continue;
        const shared = others
          .filter((o) => o.orderId === auto.id)
          .map((o) => o.productId)
          .filter((id, index, all) => all.indexOf(id) === index);
        const started =
          auto.status === 'PICKING' ||
          auto.status === 'PACKED' ||
          (parts.get(auto.id) ?? []).some((part) => part.status !== 'OPEN');
        if (started) {
          for (const productId of shared) if (!drop.has(productId)) drop.set(productId, auto.id);
        } else {
          await this.withdrawAutoLinesInTx(tx, auto, shared, replacedBy);
        }
      }
    }
    if (drop.size === 0) return [];
    const doomed = mine.filter((line) => drop.has(line.productId)).map((line) => line.id);
    await tx.delete(salesOrderLineParts).where(idIn(salesOrderLineParts.lineId, doomed));
    await tx.delete(salesOrderLines).where(idIn(salesOrderLines.id, doomed));
    if (doomed.length === mine.length) {
      const orderIds = [...new Set(drop.values())];
      const numbers = await Promise.all(orderIds.map((id) => this.numberOf(tx, id)));
      throw new AppError(
        autoReason === undefined ? 'HALL_ALREADY_ORDERED' : 'HALL_NOTHING_TO_ORDER',
        'every product is already on an open order of the hall',
        { orders: numbers.map((number, index) => number ?? String(orderIds[index])).join(', ') },
      );
    }
    return [...drop].map(([productId, by]) => ({ productId, orderId: by }));
  }

  /**
   * The lines of the hall's open orders (ADR-0330) for these products: orders on any TRANSFER
   * pipeline into `hallId`, in a status before the transfer, not archived; `exceptId` left out.
   */
  private async openHallLinesInTx(
    executor: Db | Tx,
    hallId: number,
    productIds: readonly number[],
    exceptId: number | null,
  ): Promise<
    { orderId: number; productId: number; qtyBase: Decimal; autoReason: AutoOrderReason | null }[]
  > {
    if (productIds.length === 0) return [];
    return executor
      .select({
        orderId: salesOrders.id,
        productId: salesOrderLines.productId,
        qtyBase: salesOrderLines.qtyBase,
        autoReason: salesOrders.autoReason,
      })
      .from(salesOrderLines)
      .innerJoin(salesOrders, eq(salesOrders.id, salesOrderLines.orderId))
      .innerJoin(salesPipelines, eq(salesPipelines.id, salesOrders.pipelineId))
      .where(
        and(
          eq(salesPipelines.kind, 'TRANSFER'),
          eq(salesPipelines.transferWarehouseId, hallId),
          inArray(salesOrders.status, [...HALL_OPEN_STATUSES]),
          isNull(salesOrders.archivedAt),
          idIn(salesOrderLines.productId, productIds),
          ...(exceptId === null ? [] : [sql`${salesOrders.id} <> ${exceptId}`]),
        ),
      );
  }

  /**
   * ADR-0330: the products of the hall `hallId` some open order of the hall already asks for, with
   * the base units asked (the automatic order's job leaves them out).
   */
  async openHallDemand(
    hallId: number,
    productIds: readonly number[],
  ): Promise<Map<number, Decimal>> {
    const result = new Map<number, Decimal>();
    for (let at = 0; at < productIds.length; at += HALL_SLICE) {
      const rows = await this.openHallLinesInTx(
        this.db,
        hallId,
        productIds.slice(at, at + HALL_SLICE),
        null,
      );
      for (const row of rows) {
        result.set(row.productId, (result.get(row.productId) ?? new Decimal(0)).plus(row.qtyBase));
      }
    }
    return result;
  }

  /**
   * ADR-0358 #3: where some orders stand, for the expiry register's warehouse-to-hall moves: each
   * order's number, status and archive mark, and per product the base units it delivered (null
   * until the transfer). A transfer correction (ADR-0314) changes the delivered units, so a move
   * read from here follows it.
   */
  async deliveryStates(
    executor: Db | Tx,
    orderIds: readonly number[],
  ): Promise<
    Map<
      number,
      {
        number: string | null;
        status: OrderStatus;
        archived: boolean;
        delivered: Map<number, Decimal>;
      }
    >
  > {
    const result = new Map<
      number,
      {
        number: string | null;
        status: OrderStatus;
        archived: boolean;
        delivered: Map<number, Decimal>;
      }
    >();
    const ids = [...new Set(orderIds)];
    if (ids.length === 0) return result;
    const orders = await executor
      .select({
        id: salesOrders.id,
        number: salesOrders.number,
        status: salesOrders.status,
        archivedAt: salesOrders.archivedAt,
      })
      .from(salesOrders)
      .where(idIn(salesOrders.id, ids));
    for (const order of orders) {
      result.set(order.id, {
        number: order.number,
        status: order.status,
        archived: order.archivedAt !== null,
        delivered: new Map(),
      });
    }
    const lines = await executor
      .select({
        orderId: salesOrderLines.orderId,
        productId: salesOrderLines.productId,
        qtyDelivered: salesOrderLines.qtyDelivered,
      })
      .from(salesOrderLines)
      .where(idIn(salesOrderLines.orderId, ids));
    for (const line of lines) {
      if (line.qtyDelivered === null) continue;
      const delivered = result.get(line.orderId)?.delivered;
      if (!delivered) continue;
      delivered.set(
        line.productId,
        (delivered.get(line.productId) ?? new Decimal(0)).plus(line.qtyDelivered),
      );
    }
    return result;
  }

  /**
   * ADR-0330: a person ordered what an automatic order of the hall asks for, before its picking
   * began: those products leave the automatic order (its prices and reservations follow the lines
   * that stay), or the automatic order is cancelled when nothing stays. The system acts.
   */
  private async withdrawAutoLinesInTx(
    tx: Tx,
    order: OrderRow,
    productIds: readonly number[],
    replacedBy: string,
  ): Promise<void> {
    const actor = systemActor(HALL_MIN_LABEL);
    const lines = await this.linesOf(tx, order.id);
    const wanted = new Set(productIds);
    const gone = lines.filter((line) => wanted.has(line.productId));
    if (gone.length === 0) return;
    if (gone.length === lines.length) {
      await this.cancelInTx(tx, actor, order, `Худалдагчийн захиалга ${replacedBy} орлосон`);
      return;
    }
    const goneIds = gone.map((line) => line.id);
    await tx.delete(salesOrderLineParts).where(idIn(salesOrderLineParts.lineId, goneIds));
    await tx.delete(salesOrderLines).where(idIn(salesOrderLines.id, goneIds));
    const kept = lines.filter((line) => !wanted.has(line.productId));
    if (order.status !== 'DRAFT') {
      const sums = kept.reduce(
        (acc, line) => ({
          subtotal: acc.subtotal.plus(line.subtotal ?? 0),
          discountTotal: acc.discountTotal.plus(line.discountAmount ?? 0),
          total: acc.total.plus(line.total ?? 0),
        }),
        { subtotal: new Decimal(0), discountTotal: new Decimal(0), total: new Decimal(0) },
      );
      await tx
        .update(salesOrders)
        .set({ ...sums, updatedAt: sql`now()` })
        .where(eq(salesOrders.id, order.id));
      const reserved = await this.reservations.replaceInTx(tx, {
        docType: 'SO',
        docId: order.id,
        lines: kept.map((line) => ({
          lineId: line.id,
          warehouseId: line.warehouseId,
          productId: line.productId,
          qtyBase: line.qtyBase,
        })),
      });
      for (const entry of reserved) {
        await tx
          .update(salesOrderLines)
          .set({ qtyApproved: entry.reserved, qtyBackordered: entry.backordered })
          .where(eq(salesOrderLines.id, entry.lineId));
      }
    } else {
      await tx
        .update(salesOrders)
        .set({ updatedAt: sql`now()` })
        .where(eq(salesOrders.id, order.id));
    }
    await this.picks.syncInTx(tx, order.id);
    await this.audit.record(tx, actor, {
      action: 'UPDATE',
      entity: 'sales_orders',
      entityId: order.id,
      after: { hallMinWithdrawn: productIds, replacedBy },
    });
  }

  /**
   * Replaces the header and lines of a draft, or of a confirmed order before picking (ADR-0056 #4):
   * the latter is priced again today and its reservations replaced in one lock pass; the number,
   * pipeline and stage stay. In a pipeline, the stage's EDIT right is needed.
   */
  async update(ctx: AuthContext, id: number, input: OrderInput): Promise<OrderDetail> {
    await inTransaction(this.db, async (tx) => {
      const { order, access } = await this.lockSeen(ctx, tx, id);
      // The whole order is saved at once, so a save from a stale view would undo what a keeper or
      // another office user changed meanwhile: it is refused and the client reads again (ADR-0130).
      if (
        input.expectedUpdatedAt &&
        order.updatedAt.toISOString() !== new Date(input.expectedUpdatedAt).toISOString()
      ) {
        throw new AppError('ORDER_CHANGED', 'the order changed since it was read', {
          updatedAt: order.updatedAt.toISOString(),
        });
      }
      // Only an admin (who configures the boards) changes a picking or packed order (ADR-0126 #4).
      const manager = ctx.permissions.has('sales.boards.manage');
      if (
        !isEditable(order.status) &&
        !(manager && MANAGER_EDITABLE_STATUSES.includes(order.status))
      ) {
        throw stateError(order, 'EDITABLE');
      }
      if (input.customerId !== order.customerId) {
        throw invalid('customerId', 'fixed', 'the customer of an order does not change');
      }
      // An admin changes an order in any stage (ADR-0126 #4); others need the stage's EDIT right.
      if (!ctx.permissions.has('sales.boards.manage')) assertCanEdit(access, order);
      const header = await this.checkedHeader(tx, input);
      const previous = await this.queries.detail(everyLine(ctx), id, tx);
      // A keeper saves the lines they see; the other warehouses' stay as they were (ADR-0415).
      const seen = access.warehousesOn(order);
      const given =
        seen === null
          ? input.lines
          : [
              ...input.lines,
              ...(await this.linesOf(tx, id))
                .filter((line) => !seen.has(line.warehouseId))
                .map((line) => ({
                  expiryBarcode: line.expiryBarcode,
                  productUnitId: line.productUnitId,
                  qty: line.qty,
                })),
            ];
      // A picking or packed order: the warehouses whose lines change are opened again (their goods
      // back on the shelves); the other warehouses keep their picked counts (ADR-0126 #4).
      const picking = order.status === 'PICKING' || order.status === 'PACKED';
      // A box whose count changed since the order was taken is the box of now (ADR-0433); goods
      // already being picked keep the unit they are counted in.
      const asked = picking ? given : await this.renewed(tx, given);
      const lines =
        order.channel === 'ADMIN' ? await this.saleLines(tx, order.pipelineId, asked) : asked;
      const kept: LineRow[] = [];
      if (picking) {
        const before = await this.linesOf(tx, id);
        const after = await this.placedLines(tx, lines);
        const changed = changedWarehouses(before, after);
        await this.picks.unpickInTx(tx, ctx, order, [...changed]);
        kept.push(...before.filter((line) => !changed.has(line.warehouseId)));
      }
      await tx
        .update(salesOrders)
        .set({ ...header, updatedAt: sql`now()` })
        .where(eq(salesOrders.id, id));
      const replaced = await this.linesOf(tx, id);
      await tx.delete(salesOrderLineParts).where(
        idIn(
          salesOrderLineParts.lineId,
          replaced.map((line) => line.id),
        ),
      );
      await tx.delete(salesOrderLines).where(eq(salesOrderLines.orderId, id));
      // A draft's lines are its first order; after that the first quantities carry over (ADR-0178).
      await this.writeLines(
        tx,
        id,
        lines,
        order.status === 'DRAFT' ? null : picking ? replaced : await this.renewed(tx, replaced),
      );
      if (kept.length > 0) await this.keepPicked(tx, id, kept);
      let repriced: { total: string; backordered: number } | null = null;
      if (order.status === 'CONFIRMED' || picking) {
        const done = picking ? await this.picks.doneWarehousesInTx(tx, id) : new Set<number>();
        const { quote, reserved } = await this.priceAndReserve(tx, ctx, order, true, done);
        await tx
          .update(salesOrders)
          .set({
            priceDate: businessDate(),
            subtotal: quote.subtotal,
            discountTotal: quote.discountTotal,
            total: quote.total,
            updatedAt: sql`now()`,
          })
          .where(eq(salesOrders.id, id));
        repriced = {
          total: quote.total.toFixed(0),
          backordered: reserved.filter((entry) => entry.backordered.gt(0)).length,
        };
        await this.picks.syncInTx(tx, id);
        // The last unfinished warehouse may have left the order: its other parts are all done.
        await this.settleEditInTx(tx, ctx, order);
      }
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'sales_orders',
        entityId: id,
        after: { ...header, lines: lines.length, ...(repriced ?? {}) },
      });
      await this.recordChange(tx, ctx, previous, await this.queries.detail(everyLine(ctx), id, tx));
    });
    return this.queries.detail(ctx, id);
  }

  /**
   * The accountant's «Мэдээлэл» (ADR-0180): the customer and the payment method of an order that
   * has not left (`PARTY_EDIT_STATUSES`), whatever its stage. Prices stay (the wholesale list does
   * not depend on the customer); a new customer of a confirmed order passes the credit check with
   * the order's total under its lock, its address replaces the old one and the old contact goes.
   */
  async changeParty(ctx: AuthContext, id: number, input: PartyInput): Promise<OrderDetail> {
    await inTransaction(this.db, async (tx) => {
      const { order } = await this.lockSeen(ctx, tx, id);
      if (order.updatedAt.toISOString() !== new Date(input.expectedUpdatedAt).toISOString()) {
        throw new AppError('ORDER_CHANGED', 'the order changed since it was read', {
          updatedAt: order.updatedAt.toISOString(),
        });
      }
      if (!PARTY_EDIT_STATUSES.includes(order.status)) throw stateError(order, 'PARTY_EDIT');
      const newCustomer = input.customerId !== order.customerId;
      const fulfilment = input.fulfilment ?? order.fulfilment;
      const deliveryDate = input.deliveryDate ?? order.deliveryDate;
      if (!isIsoDate(deliveryDate)) throw invalid('deliveryDate', 'isDate', 'a date');
      if (
        !newCustomer &&
        input.paymentMethod === order.paymentMethod &&
        fulfilment === order.fulfilment &&
        deliveryDate === order.deliveryDate
      ) {
        throw invalid('customerId', 'unchanged', 'nothing to change');
      }
      const previous = await this.queries.detail(everyLine(ctx), id, tx);
      // Owner 2026-12-08: the same right changes how the goods are taken and the day, a past day
      // too (a reminder on the board, never a refusal).
      const set: Partial<typeof salesOrders.$inferInsert> = {
        paymentMethod: input.paymentMethod,
        fulfilment,
        deliveryDate,
      };
      if (newCustomer) {
        await this.customers.assertActive(tx, input.customerId);
        set.customerId = input.customerId;
        set.contactName = null;
        set.contactPhone = null;
      }
      const needsAddress =
        fulfilment === 'DELIVERY' &&
        (newCustomer || order.fulfilment !== 'DELIVERY' || order.addressId === null);
      if (needsAddress) {
        const addresses = await this.addresses.ofCustomer(input.customerId, tx);
        const found = addresses.find((row) => row.id === input.addressId);
        if (!found) {
          throw invalid('addressId', 'customerAddress', "not one of the customer's addresses");
        }
        set.addressId = found.id;
        set.addressText = found.address;
        set.addressLat = found.lat;
        set.addressLng = found.lng;
      }
      if (newCustomer) {
        // A confirmed order's total now weighs on the new customer (ADR-0060 #2).
        if (order.status !== 'DRAFT') {
          const customer = await this.customers.lockForUpdate(tx, input.customerId);
          if (customer.status !== 'ACTIVE') {
            throw new AppError('CUSTOMER_INACTIVE', `customer ${customer.id} is inactive`, {
              id: customer.id,
            });
          }
          await this.assertCredit(tx, customer, id, order.total ?? new Decimal(0));
        }
      }
      await tx
        .update(salesOrders)
        .set({ ...set, updatedAt: sql`now()` })
        .where(eq(salesOrders.id, id));
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'sales_orders',
        entityId: id,
        before: {
          customerId: order.customerId,
          paymentMethod: order.paymentMethod,
          fulfilment: order.fulfilment,
          deliveryDate: order.deliveryDate,
        },
        after: {
          customerId: input.customerId,
          paymentMethod: input.paymentMethod,
          fulfilment,
          deliveryDate,
        },
      });
      await this.recordChange(tx, ctx, previous, await this.queries.detail(everyLine(ctx), id, tx));
    });
    return this.queries.detail(ctx, id);
  }

  /**
   * The order's place in the work (ADR-0409): urgent, and when the goods were promised, for the
   * lead, the office and who may move any card, while it is still prepared. A version of the
   * order's history; `updatedAt` stays, so nobody's open edit is refused for it.
   */
  async setPriority(
    ctx: AuthContext,
    id: number,
    input: { urgent: boolean; promisedAt: Date | null },
  ): Promise<OrderDetail> {
    if (!PRIORITY_RIGHTS.some((right) => ctx.permissions.has(right))) {
      throw new AppError('FORBIDDEN', 'the lead or the office orders the work', {
        permission: 'sales.orders.pickLead',
      });
    }
    await inTransaction(this.db, async (tx) => {
      const { order, access } = await this.lockSeen(ctx, tx, id);
      if (!PREPARED_FOR_STATUSES.includes(order.status)) throw stateError(order, 'PRIORITY');
      const promised = input.promisedAt?.getTime() ?? null;
      const promiseChanged = promised !== (order.promisedAt?.getTime() ?? null);
      if (!promiseChanged && input.urgent === order.urgent) return;
      if (promiseChanged && input.promisedAt) {
        assertPromise(input.promisedAt);
        if (input.promisedAt <= new Date())
          throw invalid('promisedAt', 'notPast', 'a time to come');
      }
      const previous = await this.queries.detail(everyLine(ctx), id, tx);
      await tx
        .update(salesOrders)
        .set({ urgent: input.urgent, promisedAt: input.promisedAt })
        .where(eq(salesOrders.id, id));
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'sales_orders',
        entityId: id,
        before: { urgent: order.urgent, promisedAt: order.promisedAt?.toISOString() ?? null },
        after: { urgent: input.urgent, promisedAt: input.promisedAt?.toISOString() ?? null },
      });
      await this.recordChange(tx, ctx, previous, await this.queries.detail(everyLine(ctx), id, tx));
      if (input.urgent && !order.urgent) await this.sendUrgentInTx(tx, ctx, order, access);
    });
    return this.queries.detail(ctx, id);
  }

  /**
   * A hall movement made urgent does not wait for the main load (ADR-0418): one nobody sent is
   * confirmed and sent to the warehouses here, as an urgent one of the app is (ADR-0411), when the
   * caller may move the cards; without that right it waits on the urgent window. One already sent
   * gets the pick lists it lacks. A batch's order stays in its batch: its goods are on the batch's
   * papers.
   */
  private async sendUrgentInTx(
    tx: Tx,
    ctx: AuthContext,
    order: OrderRow,
    access: Access,
  ): Promise<void> {
    const pipeline = order.pipelineId === null ? undefined : access.pipeline(order.pipelineId);
    if (pipeline?.kind !== 'TRANSFER' || order.batchId !== null || order.archivedAt !== null) {
      return;
    }
    if (!isWaiting(order, pipeline)) {
      await this.advance.askMissingListsInTx(tx, ctx, order.id);
      return;
    }
    if (!maySend(access, pipeline)) return;
    if (order.status === 'DRAFT') await this.submitInTx(tx, ctx, order);
    await this.advance.toWarehousesInTx(tx, ctx, [order], null, 'WAREHOUSE');
  }

  /**
   * The board's «Засвар» (ADR-0175): a keeper changes the lines of the warehouses they write, the
   * office every line, in place and while the order is reserved or being picked. A changed line
   * keeps the order's prices (quoted again on its price date), an added one takes today's; a line
   * taken off moves to `sales_order_excluded_lines` and can be put back with its frozen prices. A
   * confirmed part is changed only by a lead or the office, its goods going back to their shelves
   * first. Reservations are taken again for the parts not yet confirmed, the credit is checked when
   * the total grows, and the save is a version of the order's history.
   */
  async editLines(ctx: AuthContext, id: number, input: LineEditInput): Promise<OrderDetail> {
    await inTransaction(this.db, async (tx) => {
      const { order, access } = await this.lockSeen(ctx, tx, id);
      if (order.updatedAt.toISOString() !== new Date(input.expectedUpdatedAt).toISOString()) {
        throw new AppError('ORDER_CHANGED', 'the order changed since it was read', {
          updatedAt: order.updatedAt.toISOString(),
        });
      }
      if (!LINE_EDIT_STATUSES.includes(order.status)) throw stateError(order, 'LINE_EDIT');
      // A keeper changes the lines they see, whatever else their position may do (ADR-0415).
      const office =
        access.warehousesOn(order) === null &&
        (ctx.permissions.has('sales.orders.manage') || ctx.permissions.has('sales.boards.manage'));
      const lead = office || ctx.permissions.has('sales.orders.pickLead');
      if (!office && !ctx.permissions.has('sales.orders.pick')) {
        throw new AppError('FORBIDDEN', 'editing lines needs the right to pick', {
          permission: 'sales.orders.pick',
        });
      }
      // Owner 2026-12-07: only the warehouse lead (sales.orders.pickLead, the admin too) changes an
      // order's lines on any stage; everyone else only while it stands on a picking (PICK) stage.
      if (!ctx.permissions.has('sales.orders.pickLead')) {
        const action =
          order.stageId === null
            ? null
            : (await this.pipelines.stageFor(ctx, tx, order.stageId)).stage.action;
        if (action !== 'PICK') {
          throw new AppError('LINE_EDIT_STAGE', 'lines are changed on a picking stage', {
            permission: 'sales.orders.pickLead',
          });
        }
      }
      const touches =
        input.lines.length + input.exclude.length + input.restore.length + input.add.length;
      if (touches === 0) throw invalid('lines', 'min', 'nothing to change');
      if (touches > LINE_EDIT_LIMIT) throw invalid('lines', 'max', 'too many lines at once');

      const before = await this.linesOf(tx, id);
      const byId = new Map(before.map((line) => [line.id, line]));
      const seen = new Set<number>();
      const lineOf = (lineId: number, path: string): LineRow => {
        const line = byId.get(lineId);
        if (!line) throw notFound('sales order line', lineId);
        if (seen.has(lineId)) throw invalid(path, 'unique', 'a line is changed once per save');
        seen.add(lineId);
        return line;
      };
      const changed = input.lines.map((change, index) => {
        if (!change.qty.gt(0)) throw invalid(`lines.${index}.qty`, 'min', 'a positive quantity');
        const line = lineOf(change.lineId, `lines.${index}`);
        const qtyBase = change.qty.times(line.factorSnapshot).toDecimalPlaces(3);
        if (!qtyBase.gt(0)) throw invalid(`lines.${index}.qty`, 'min', 'a positive quantity');
        return { line, qty: change.qty, qtyBase };
      });
      const excluded = input.exclude.map((lineId, index) => lineOf(lineId, `exclude.${index}`));
      const restoreIds = [...new Set(input.restore.map((entry) => entry.excludedId))];
      if (restoreIds.length !== input.restore.length) {
        throw invalid('restore', 'unique', 'a line is put back once per save');
      }
      const restoreRows =
        restoreIds.length === 0
          ? []
          : await tx
              .select()
              .from(salesOrderExcludedLines)
              .where(
                and(
                  eq(salesOrderExcludedLines.orderId, id),
                  idIn(salesOrderExcludedLines.id, restoreIds),
                  isNull(salesOrderExcludedLines.restoredAt),
                ),
              )
              .for('update');
      const restoreById = new Map(restoreRows.map((row) => [row.id, row]));
      const restored = input.restore.map((entry, index) => {
        const row = restoreById.get(entry.excludedId);
        if (!row) throw notFound('excluded line', entry.excludedId);
        if (entry.qty !== null && !entry.qty.gt(0)) {
          throw invalid(`restore.${index}.qty`, 'min', 'a positive quantity');
        }
        const qty = entry.qty ?? row.qty;
        const qtyBase = qty.times(row.factorSnapshot).toDecimalPlaces(3);
        if (!qtyBase.gt(0)) throw invalid(`restore.${index}.qty`, 'min', 'a positive quantity');
        return { row, qty, qtyBase, requote: !qty.equals(row.qty) };
      });
      // A confirmed line already assigned to a markdown must not be counted a second
      // time when adding a line from the picking dialog.
      const keptOffers = [
        ...before
          .filter((line) => line.expiryBarcode && !excluded.includes(line))
          .map((line) => ({
            ...line,
            qty: changed.find((entry) => entry.line.id === line.id)?.qty ?? line.qty,
          })),
        ...restored.flatMap(({ row, qty }) => (row.expiryBarcode ? [{ ...row, qty }] : [])),
      ];
      const additions =
        order.channel !== 'ADMIN' || !input.add.length
          ? input.add
          : (await this.saleLines(tx, order.pipelineId, [...keptOffers, ...input.add])).slice(
              keptOffers.length,
            );
      const added = [];
      for (const [index, line] of additions.entries()) {
        if (!line.qty.gt(0)) throw invalid(`add.${index}.qty`, 'min', 'a positive quantity');
        added.push(await this.units.toBase(line.productUnitId, line.qty, tx));
      }
      const homes = await this.assertOrderable(
        tx,
        added.map((line) => line.productId),
      );

      // Whose lines: a keeper only the warehouses they write; a confirmed part a lead only.
      const warehouses = new Set<number>([
        ...changed.map((entry) => entry.line.warehouseId),
        ...excluded.map((line) => line.warehouseId),
        ...restored.map((entry) => entry.row.warehouseId),
        ...added.map((line) => homes.get(line.productId) ?? 0),
      ]);
      if (!office) {
        for (const warehouseId of warehouses) assertMayPickIn(ctx, warehouseId);
      }
      const parts = (await this.picks.partsOfOrders([id], tx)).get(id) ?? [];
      const done = parts.filter(
        (part) => part.status === 'DONE' && warehouses.has(part.warehouseId),
      );
      const [firstDone] = done;
      if (firstDone && !lead) {
        throw new AppError(
          'LINE_EDIT_PART_DONE',
          `the part of warehouse ${firstDone.warehouseId} is confirmed`,
          { warehouseId: firstDone.warehouseId, warehouse: firstDone.warehouseName },
        );
      }

      const previous = await this.queries.detail(everyLine(ctx), id, tx);
      await this.picks.unpickInTx(
        tx,
        ctx,
        order,
        done.map((part) => part.warehouseId),
      );
      const totalBefore = order.total ?? new Decimal(0);

      // Taken off: the line and its prices move to the excluded lines, the line goes.
      for (const line of excluded) {
        const frozen = await tx
          .select()
          .from(salesOrderLineParts)
          .where(eq(salesOrderLineParts.lineId, line.id))
          .orderBy(asc(salesOrderLineParts.partNo));
        await tx.insert(salesOrderExcludedLines).values({
          expiryBarcode: line.expiryBarcode,
          orderId: id,
          productId: line.productId,
          productUnitId: line.productUnitId,
          qty: line.qty,
          originalQty: line.originalQty,
          factorSnapshot: line.factorSnapshot,
          qtyBase: line.qtyBase,
          warehouseId: line.warehouseId,
          subtotal: line.subtotal,
          discountAmount: line.discountAmount,
          total: line.total,
          freeQtyBase: line.freeQtyBase,
          parts: frozen.map(frozenPart),
          excludedBy: ctx.userId,
        });
        await tx.delete(salesOrderLineParts).where(eq(salesOrderLineParts.lineId, line.id));
        await tx.delete(salesOrderLines).where(eq(salesOrderLines.id, line.id));
      }

      // Changed quantities, in place: the line keeps its id, unit and factor.
      for (const entry of changed) {
        await tx
          .update(salesOrderLines)
          .set({
            qty: entry.qty,
            qtyBase: entry.qtyBase,
            qtyApproved: new Decimal(0),
            qtyBackordered: new Decimal(0),
            // Priced again below, which writes the new split (ADR-0217).
            freeQtyBase: null,
          })
          .where(eq(salesOrderLines.id, entry.line.id));
      }

      // Put back and added lines take the next numbers.
      let lineNo = before.reduce((max, line) => Math.max(max, line.lineNo), 0);
      const requote: { lineId: number; productUnitId: number; qty: Decimal; today: boolean }[] =
        changed.map((entry) => ({
          lineId: entry.line.id,
          productUnitId: entry.line.productUnitId,
          qty: entry.qty,
          today: false,
        }));
      for (const entry of restored) {
        lineNo += 1;
        const [line] = await tx
          .insert(salesOrderLines)
          .values({
            orderId: id,
            lineNo,
            productId: entry.row.productId,
            productUnitId: entry.row.productUnitId,
            expiryBarcode: entry.row.expiryBarcode,
            qty: entry.qty,
            originalQty: entry.row.originalQty,
            factorSnapshot: entry.row.factorSnapshot,
            qtyBase: entry.qtyBase,
            warehouseId: entry.row.warehouseId,
            subtotal: entry.requote ? null : entry.row.subtotal,
            discountAmount: entry.requote ? null : entry.row.discountAmount,
            total: entry.requote ? null : entry.row.total,
            freeQtyBase: entry.requote ? null : entry.row.freeQtyBase,
          })
          .returning({ id: salesOrderLines.id });
        if (!line) throw new Error('a restored line was not written');
        if (entry.requote) {
          requote.push({
            lineId: line.id,
            productUnitId: entry.row.productUnitId,
            qty: entry.qty,
            today: false,
          });
        } else {
          const frozen = entry.row.parts as FrozenPart[];
          if (frozen.length > 0) {
            await tx
              .insert(salesOrderLineParts)
              .values(frozen.map((part, index) => partRow(line.id, index + 1, part)));
          }
        }
        await tx
          .update(salesOrderExcludedLines)
          .set({ restoredBy: ctx.userId, restoredAt: sql`now()` })
          .where(eq(salesOrderExcludedLines.id, entry.row.id));
      }
      for (const [index, line] of added.entries()) {
        lineNo += 1;
        const qty = additions[index]?.qty ?? line.qtyBase;
        const [row] = await tx
          .insert(salesOrderLines)
          .values({
            orderId: id,
            lineNo,
            productId: line.productId,
            productUnitId: line.unitId,
            expiryBarcode: additions[index]?.expiryBarcode ?? null,
            qty,
            // Added after the order was placed: no first quantity (ADR-0178).
            originalQty: null,
            factorSnapshot: line.factorSnapshot,
            qtyBase: line.qtyBase,
            warehouseId: homes.get(line.productId) ?? 0,
          })
          .returning({ id: salesOrderLines.id });
        if (!row) throw new Error('an added line was not written');
        requote.push({ lineId: row.id, productUnitId: line.unitId, qty, today: true });
      }
      const today = businessDate();
      await this.freezePrices(tx, order, requote, order.priceDate ?? today, today);

      const lines = await this.linesOf(tx, id);
      if (lines.length === 0) throw invalid('lines', 'min', 'an order needs a line');
      const sums = lines.reduce(
        (acc, line) => ({
          subtotal: acc.subtotal.plus(line.subtotal ?? 0),
          discountTotal: acc.discountTotal.plus(line.discountAmount ?? 0),
          total: acc.total.plus(line.total ?? 0),
        }),
        { subtotal: new Decimal(0), discountTotal: new Decimal(0), total: new Decimal(0) },
      );
      if (sums.total.gt(totalBefore)) {
        const customer = await this.customers.lockForUpdate(tx, order.customerId);
        await this.assertCredit(tx, customer, id, sums.total);
      }
      await tx
        .update(salesOrders)
        .set({ ...sums, updatedAt: sql`now()` })
        .where(eq(salesOrders.id, id));

      // Reservations again for every part not confirmed (a confirmed one's goods are in STAGING).
      const confirmed = await this.picks.doneWarehousesInTx(tx, id);
      const reserved = await this.reservations.replaceInTx(tx, {
        docType: 'SO',
        docId: id,
        lines: lines
          .filter((line) => !confirmed.has(line.warehouseId))
          .map((line) => ({
            lineId: line.id,
            warehouseId: line.warehouseId,
            productId: line.productId,
            qtyBase: line.qtyBase,
          })),
      });
      for (const entry of reserved) {
        await tx
          .update(salesOrderLines)
          .set({ qtyApproved: entry.reserved, qtyBackordered: entry.backordered })
          .where(eq(salesOrderLines.id, entry.lineId));
      }
      await this.picks.syncInTx(tx, id);
      await this.settleEditInTx(tx, ctx, order);
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'sales_orders',
        entityId: id,
        after: {
          lineEdit: true,
          changed: changed.length,
          excluded: excluded.length,
          restored: restored.length,
          added: added.length,
          reopened: done.map((part) => part.warehouseId),
          total: sums.total.toFixed(0),
          backordered: reserved.filter((entry) => entry.backordered.gt(0)).length,
        },
      });
      await this.recordChange(tx, ctx, previous, await this.queries.detail(everyLine(ctx), id, tx));
    });
    return this.queries.detail(ctx, id);
  }

  /**
   * «Шинэ байршлаас бэлдэх» (owner 2026-12-14, ADR-0357): the lines whose product's home warehouse
   * changed after the order was placed move to the current home, as they stand: the quantity,
   * the first quantity and the frozen prices stay. A confirmed part of the old or the new warehouse
   * is opened again first (its goods back on the shelves), the order's reservations are taken again
   * where the lines now stand, and the move is a version of the order's history (MOVED). The office
   * and a warehouse lead do it; `lineIds` names some lines, empty every line that waits.
   */
  async rehome(ctx: AuthContext, id: number, input: RehomeInput): Promise<OrderDetail> {
    await inTransaction(this.db, async (tx) => {
      const { order, access } = await this.lockSeen(ctx, tx, id);
      if (order.updatedAt.toISOString() !== new Date(input.expectedUpdatedAt).toISOString()) {
        throw new AppError('ORDER_CHANGED', 'the order changed since it was read', {
          updatedAt: order.updatedAt.toISOString(),
        });
      }
      if (!LINE_EDIT_STATUSES.includes(order.status)) throw stateError(order, 'LINE_EDIT');
      const office =
        ctx.permissions.has('sales.orders.manage') || ctx.permissions.has('sales.boards.manage');
      if (!office && !ctx.permissions.has('sales.orders.pickLead')) {
        throw new AppError('FORBIDDEN', 'moving lines to a new location needs a lead', {
          permission: 'sales.orders.pickLead',
        });
      }
      const before = await this.linesOf(tx, id);
      const homes = await this.locations.homeOf(
        [...new Set(before.map((line) => line.productId))],
        tx,
      );
      const wanted = new Set(input.lineIds);
      const seen = access.warehousesOn(order);
      const moving = before.flatMap((line) => {
        if (seen !== null && !seen.has(line.warehouseId)) return [];
        const home = homes.get(line.productId);
        if (home === undefined || home === line.warehouseId) return [];
        if (wanted.size > 0 && !wanted.has(line.id)) return [];
        return [{ line, home }];
      });
      if (moving.length === 0) {
        throw invalid('lineIds', 'rehome', 'no line waits for a new location');
      }
      const touched = new Set(moving.flatMap(({ line, home }) => [line.warehouseId, home]));
      const parts = (await this.picks.partsOfOrders([id], tx)).get(id) ?? [];
      const reopened = parts
        .filter((part) => part.status === 'DONE' && touched.has(part.warehouseId))
        .map((part) => part.warehouseId);
      const previous = await this.queries.detail(everyLine(ctx), id, tx);
      await this.picks.unpickInTx(tx, ctx, order, reopened);
      for (const { line, home } of moving) {
        await tx
          .update(salesOrderLines)
          .set({ warehouseId: home, qtyPicked: null, qtyPickedBefore: null, pickBinId: null })
          .where(eq(salesOrderLines.id, line.id));
      }
      // Reservations again where the lines now stand, but for the parts still confirmed.
      const lines = await this.linesOf(tx, id);
      const confirmed = await this.picks.doneWarehousesInTx(tx, id);
      const reserved = await this.reservations.replaceInTx(tx, {
        docType: 'SO',
        docId: id,
        lines: lines
          .filter((line) => !confirmed.has(line.warehouseId))
          .map((line) => ({
            lineId: line.id,
            warehouseId: line.warehouseId,
            productId: line.productId,
            qtyBase: line.qtyBase,
          })),
      });
      for (const entry of reserved) {
        await tx
          .update(salesOrderLines)
          .set({ qtyApproved: entry.reserved, qtyBackordered: entry.backordered })
          .where(eq(salesOrderLines.id, entry.lineId));
      }
      await this.picks.syncInTx(tx, id);
      await this.settleEditInTx(tx, ctx, order);
      await tx
        .update(salesOrders)
        .set({ updatedAt: sql`now()` })
        .where(eq(salesOrders.id, id));
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'sales_orders',
        entityId: id,
        after: {
          rehome: moving.map(({ line, home }) => ({
            lineId: line.id,
            from: line.warehouseId,
            to: home,
          })),
          reopened,
        },
      });
      const shown = new Map(previous.lines.map((line) => [line.id, line]));
      const [last] = await tx
        .select({ version: sql<number>`coalesce(max(${salesOrderChanges.version}), 0)::int` })
        .from(salesOrderChanges)
        .where(eq(salesOrderChanges.orderId, id));
      await tx.insert(salesOrderChanges).values({
        orderId: id,
        version: (last?.version ?? 0) + 1,
        status: order.status,
        fields: [],
        lines: moving.map(({ line, home }) => ({
          kind: 'MOVED' as const,
          productName: shown.get(line.id)?.productName ?? '',
          unitName: shown.get(line.id)?.unitName ?? '',
          warehouseId: home,
          fromWarehouseId: line.warehouseId,
          qtyBefore: line.qty.toString(),
          qtyAfter: line.qty.toString(),
          totalBefore: line.total?.toFixed(2) ?? null,
          totalAfter: line.total?.toFixed(2) ?? null,
        })),
        totalBefore: order.total,
        totalAfter: order.total,
        actorId: ctx.userId,
      });
    });
    return this.queries.detail(ctx, id);
  }

  /**
   * Lines asked in a unit superseded meanwhile, in the unit sold now (ADR-0433): as many boxes of
   * today's count, or the same pieces when the unit is no longer sold. The others as they are.
   */
  private async renewed<
    T extends { productUnitId: number; qty: Decimal; originalQty?: Decimal | null },
  >(tx: Tx, lines: readonly T[]): Promise<T[]> {
    const renewals = await this.units.renewals(
      lines.map((line) => line.productUnitId),
      tx,
    );
    return lines.map((line) => {
      const renewal = renewals.get(line.productUnitId);
      if (!renewal) return line;
      return {
        ...line,
        productUnitId: renewal.unitId,
        qty: line.qty.times(renewal.perOld).toDecimalPlaces(3),
        ...(line.originalQty
          ? { originalQty: line.originalQty.times(renewal.perOld).toDecimalPlaces(3) }
          : {}),
      };
    });
  }

  /**
   * The same for the lines of an order being priced (ADR-0433), written back in place: an order
   * that waited while a box's count changed is confirmed in the box of now instead of refused. The
   * pieces that changed with it are a version of the order's history, in base units.
   */
  private async renewStoredLines(
    tx: Tx,
    actor: Actor,
    order: OrderRow,
    lines: LineRow[],
  ): Promise<void> {
    const fresh = await this.renewed(tx, lines);
    const moved = fresh.flatMap((line, index) => {
      const old = lines[index];
      return old && old.productUnitId !== line.productUnitId ? [{ index, old, line }] : [];
    });
    if (moved.length === 0) return;
    const converted = await this.units.toBaseMany(
      moved.map(({ line }) => ({ unitId: line.productUnitId, qty: line.qty })),
      tx,
    );
    const products = new Map(
      (
        await this.catalog.getMany(
          moved.map(({ old }) => old.productId),
          tx,
        )
      ).map((product) => [product.id, product]),
    );
    const changes: OrderLineChange[] = [];
    for (const [at, { index, old, line }] of moved.entries()) {
      const base = converted[at];
      if (!base) continue;
      const next: LineRow = {
        ...line,
        factorSnapshot: base.factorSnapshot,
        qtyBase: base.qtyBase,
      };
      await tx
        .update(salesOrderLines)
        .set({
          productUnitId: next.productUnitId,
          qty: next.qty,
          originalQty: next.originalQty,
          factorSnapshot: next.factorSnapshot,
          qtyBase: next.qtyBase,
        })
        .where(eq(salesOrderLines.id, old.id));
      lines[index] = next;
      if (next.qtyBase.eq(old.qtyBase)) continue;
      const product = products.get(old.productId);
      changes.push({
        kind: 'CHANGED',
        productName: product?.name ?? '',
        unitName: product?.baseUnit.uomName ?? '',
        warehouseId: old.warehouseId,
        qtyBefore: old.qtyBase.toString(),
        qtyAfter: next.qtyBase.toString(),
        totalBefore: null,
        totalAfter: null,
      });
    }
    await this.audit.record(tx, actor, {
      action: 'UPDATE',
      entity: 'sales_orders',
      entityId: order.id,
      after: {
        renewedUnits: moved.map(({ index, old }) => ({
          lineId: old.id,
          fromUnitId: old.productUnitId,
          toUnitId: lines[index]?.productUnitId,
          qtyBaseBefore: old.qtyBase.toString(),
          qtyBaseAfter: lines[index]?.qtyBase.toString(),
        })),
      },
    });
    if (changes.length === 0) return;
    const [last] = await tx
      .select({ version: sql<number>`coalesce(max(${salesOrderChanges.version}), 0)::int` })
      .from(salesOrderChanges)
      .where(eq(salesOrderChanges.orderId, order.id));
    await tx.insert(salesOrderChanges).values({
      orderId: order.id,
      version: (last?.version ?? 0) + 1,
      status: order.status,
      fields: [],
      lines: changes,
      totalBefore: order.total,
      totalAfter: order.total,
      actorId: actorUserId(actor),
    });
  }

  /**
   * Prices these lines and freezes the parts: a changed or restored line on the order's price date
   * (its old prices), an added one today; a line with no price that day answers PRICE_MISSING.
   */
  private async freezePrices(
    tx: Tx,
    order: OrderRow,
    lines: readonly { lineId: number; productUnitId: number; qty: Decimal; today: boolean }[],
    priceDate: string,
    today: string,
  ): Promise<void> {
    const sources = new Map((await this.linesOf(tx, order.id)).map((line) => [line.id, line]));
    // A line in a unit superseded since keeps it, and its pieces; they are priced as pieces, whole
    // packs of today's count found among them (ADR-0433).
    const stale = await this.units.renewals(
      lines.map((line) => line.productUnitId),
      tx,
    );
    const bases = await this.units.baseUnits(
      lines.flatMap((line) => {
        const productId = sources.get(line.lineId)?.productId;
        return stale.has(line.productUnitId) && productId !== undefined ? [productId] : [];
      }),
      tx,
    );
    const asPriced = (line: (typeof lines)[number]) => {
      const source = sources.get(line.lineId);
      const base = source && stale.has(line.productUnitId) ? bases.get(source.productId) : null;
      return source && base
        ? {
            productUnitId: base.unitId,
            qty: line.qty.times(source.factorSnapshot).toDecimalPlaces(3),
          }
        : { productUnitId: line.productUnitId, qty: line.qty };
    };
    const groups: [string, typeof lines][] = [
      [priceDate, lines.filter((line) => !line.today)],
      [today, lines.filter((line) => line.today)],
    ];
    for (const [date, group] of groups) {
      if (group.length === 0) continue;
      const quote = await this.quotes.quote(
        {
          list: 'WHOLESALE',
          date,
          pipelineId: order.pipelineId,
          lines: group.map((line) => ({
            ...asPriced(line),
            expiryBarcode: sources.get(line.lineId)?.expiryBarcode,
            warehouseId: sources.get(line.lineId)?.warehouseId,
          })),
        },
        tx,
      );
      const unpriced = quote.lines.flatMap((quoted, index) =>
        quoted.result.priced ? [] : [index],
      );
      if (unpriced.length > 0) {
        throw new AppError('PRICE_MISSING', 'a line has no price', { count: unpriced.length });
      }
      await tx.delete(salesOrderLineParts).where(
        idIn(
          salesOrderLineParts.lineId,
          group.map((line) => line.lineId),
        ),
      );
      const parts: (typeof salesOrderLineParts.$inferInsert)[] = [];
      for (const [index, line] of group.entries()) {
        const result = quote.lines[index]?.result;
        if (!result?.priced) continue;
        await tx
          .update(salesOrderLines)
          .set({
            subtotal: result.subtotal,
            discountAmount: result.discountAmount,
            total: result.total,
            freeQtyBase: freeQtyBaseOf(quote.lines[index]),
          })
          .where(eq(salesOrderLines.id, line.lineId));
        result.parts.forEach((part, partIndex) => {
          parts.push({
            lineId: line.lineId,
            partNo: partIndex + 1,
            productUnitId: part.unitId,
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
            applied: part.applied.map((applied) => ({
              programId: applied.programId,
              name: applied.name,
              scope: applied.scope,
              effect: applied.effect,
              threshold: applied.threshold.toFixed(),
              value: applied.value.toFixed(),
              amount: applied.amount?.toFixed(0) ?? null,
            })),
          });
        });
      }
      if (parts.length > 0) await tx.insert(salesOrderLineParts).values(parts);
    }
  }

  /** The save's version (ADR-0147), under the order's lock; a save that changed nothing makes none. */
  private async recordChange(
    tx: Tx,
    ctx: AuthContext,
    before: OrderDetail,
    after: OrderDetail,
  ): Promise<void> {
    const facts = (order: OrderDetail) => ({
      header: {
        customer: `${order.customerName} · ${order.customerCode}`,
        fulfilment: order.fulfilment,
        deliveryDate: order.deliveryDate,
        address: order.addressText,
        contactName: order.contactName,
        contactPhone: order.contactPhone,
        paymentMethod: order.paymentMethod,
        note: order.note,
        urgent: order.urgent ? 'true' : null,
        promisedAt: order.promisedAt?.toISOString() ?? null,
      },
      lines: order.lines,
    });
    const { fields, lines } = diffOrder(facts(before), facts(after));
    const totalMoved = before.total?.toFixed(2) !== after.total?.toFixed(2);
    if (fields.length === 0 && lines.length === 0 && !totalMoved) return;
    const [last] = await tx
      .select({ version: sql<number>`coalesce(max(${salesOrderChanges.version}), 0)::int` })
      .from(salesOrderChanges)
      .where(eq(salesOrderChanges.orderId, before.id));
    await tx.insert(salesOrderChanges).values({
      orderId: before.id,
      version: (last?.version ?? 0) + 1,
      status: before.status,
      fields,
      lines,
      totalBefore: before.total,
      totalAfter: after.total,
      actorId: ctx.userId,
    });
  }

  /**
   * Moves a card to a stage of its pipeline (ADR-0056 #3) and runs the stage's action in the same
   * transaction: CONFIRM submits a draft, PICK starts picking, SALE issues a picked order's stock,
   * TRANSFER moves it into the pipeline's store (ADR-0125), CANCEL cancels with the reason. A draft
   * that passes the CONFIRM stage is submitted on the way (ADR-0129 amended 2026-12-26). The order,
   * then the pipeline and the stage FOR SHARE (ADR-0057 #4). Returns the documents the stage prints.
   */
  async move(ctx: AuthContext, id: number, input: MoveInput): Promise<MoveResult> {
    const print = await inTransaction(this.db, (tx) => this.moveInTx(tx, ctx, id, input));
    return { order: await this.queries.detail(ctx, id), print };
  }

  /**
   * The move of one card inside the caller's transaction. A card of a batch («Ачилтаар бэлдэх»,
   * ADR-0280) moves with its batch (`inBatch`); alone it only goes to a CANCEL stage, which takes
   * it out of the batch.
   */
  async moveInTx(
    tx: Tx,
    ctx: AuthContext,
    id: number,
    input: MoveInput,
    options: { inBatch?: boolean } = {},
  ): Promise<PrintKind[]> {
    {
      const { order } = await this.lockSeen(ctx, tx, id);
      if (order.pipelineId === null || order.stageId === null) {
        throw new AppError('ORDER_STATE_INVALID', 'the order is in no pipeline', {
          status: order.status,
          expected: 'ON_BOARD',
        });
      }
      if (order.archivedAt) {
        throw new AppError('ORDER_STATE_INVALID', 'the order is archived', {
          status: order.status,
          expected: 'NOT_ARCHIVED',
        });
      }
      const { pipeline, stage, rights, access } = await this.pipelines.stageFor(
        ctx,
        tx,
        input.stageId,
      );
      await this.assertCardSeen(tx, order, pipeline.stages, stage, input.fromStageId ?? null);
      // ADR-0129: a card moves one stage at a time (a CANCEL stage from anywhere); only the holder
      // of sales.orders.moveAny jumps stages or takes the card into another pipeline.
      const moveAny = ctx.permissions.has('sales.orders.moveAny');
      if (stage.pipelineId !== order.pipelineId) {
        if (!moveAny) throw invalid('stageId', 'ofPipeline', "a stage of the order's pipeline");
        if (isUnattendedChannel(order.channel) && pipeline.kind !== 'SALES') {
          throw invalid('stageId', 'salesPipeline', 'a sales pipeline for a customer-app order');
        }
      } else if (!moveAny && stage.action !== 'CANCEL') {
        // ADR-0302: VAT stages side by side are alternatives (an organisation's receipt or a
        // citizen's): a card steps over the other one, never through it.
        const live = pipeline.stages.filter(
          (entry) =>
            entry.archivedAt === null &&
            (!isEbarimtStage(entry) || entry.id === stage.id || entry.id === order.stageId),
        );
        const from = live.findIndex((entry) => entry.id === order.stageId);
        const to = live.findIndex((entry) => entry.id === stage.id);
        if (from >= 0 && to >= 0 && Math.abs(to - from) > 1) {
          throw new AppError('STAGE_SKIP', 'a card moves one stage at a time', {
            from: live[from]?.name ?? '',
            to: stage.name,
          });
        }
      }
      // Owner 2026-12-09: a card that was never sold does not pass the stage that sells it, for
      // anyone (ADR-0129 amended): goods once left as «Ачигдсан» with no sale booked. A cancelled
      // card and a CANCEL stage are free; a sold card is past it already.
      if (
        stage.action !== 'CANCEL' &&
        stage.action !== 'SALE' &&
        stage.action !== 'TRANSFER' &&
        order.status !== 'CANCELLED' &&
        !SOLD_STATUSES.includes(order.status)
      ) {
        const selling = pipeline.stages.find(
          (entry) =>
            entry.archivedAt === null &&
            (entry.action === 'SALE' || entry.action === 'TRANSFER') &&
            entry.position < stage.position,
        );
        if (selling) {
          throw new AppError('SALE_STAGE_SKIPPED', 'the order is not sold yet', {
            sale: selling.name,
            to: stage.name,
          });
        }
      }
      if (!rights.move) {
        throw new AppError('FORBIDDEN', 'the stage does not let this role move cards into it', {
          stageId: stage.id,
        });
      }
      if (stage.id === order.stageId) return [];
      // ADR-0302 (owner 2026-12-08): one VAT receipt per order, for everyone (moveAny too). A card
      // sold on a VAT stage never enters another VAT stage; one that is not sold yet needs its
      // organisation when the stage issues an organisation's receipt.
      if (isEbarimtStage(stage)) {
        if (SOLD_STATUSES.includes(order.status)) {
          const soldOn = await this.soldStageOf(tx, order);
          if (soldOn && soldOn.ebarimt && soldOn.id !== stage.id) {
            throw new AppError('EBARIMT_STAGE_LOCKED', 'the order already has its VAT receipt', {
              from: soldOn.name,
              to: stage.name,
            });
          }
        } else if (stage.ebarimtBuyer === 'ORGANIZATION' && !input.ebarimtBuyer) {
          throw new AppError(
            'EBARIMT_BUYER_REQUIRED',
            "the stage needs the organisation's number",
            {
              stage: stage.name,
            },
          );
        }
      }
      if (order.batchId !== null && !options.inBatch) {
        // The cancel below takes it out of the batch.
        if (stage.action !== 'CANCEL') {
          throw new AppError('ORDER_IN_BATCH', 'the order moves with its batch', {
            batchId: order.batchId,
          });
        }
      }
      // Owner 2026-12-08: a card moved back to a picking or checking stage before its sale opens
      // its confirmed warehouses again, their goods back on the shelves, so the keepers correct
      // the counts and confirm again; the history keeps the counts taken back.
      if (
        (stage.action === 'PICK' || stage.action === 'CONFIRM') &&
        (order.status === 'PICKING' || order.status === 'PACKED') &&
        stage.pipelineId === order.pipelineId &&
        isEarlierStage(pipeline.stages, stage.id, order.stageId)
      ) {
        const done = await this.picks.doneWarehousesInTx(tx, id);
        await this.picks.reopenInTx(tx, ctx, order, [...done]);
      }
      // A draft taken past the stage that confirms it is confirmed on the way (ADR-0129 amended
      // 2026-12-26), by whoever may stop there: left a draft, its goods were reserved for nobody and
      // no warehouse could prepare it, which came out an hour later at the sale. A selling stage
      // still refuses it below.
      if (order.status === 'DRAFT' && (stage.action === 'NONE' || stage.action === 'PICK')) {
        const confirming = pipeline.stages.findLast(
          (entry) =>
            entry.archivedAt === null &&
            entry.action === 'CONFIRM' &&
            entry.position < stage.position,
        );
        if (confirming) {
          if (!access.stageRights(pipeline, confirming).move) {
            throw new AppError('FORBIDDEN', 'the stage does not let this role move cards into it', {
              stageId: confirming.id,
            });
          }
          await this.submitInTx(tx, ctx, order);
          order.status = 'CONFIRMED';
        }
      }
      switch (stage.action) {
        case 'CONFIRM':
          // Owner 2026-12-08: a cancelled order brought back to a confirming stage lives again:
          // confirmed, priced and reserved anew, so the warehouse can pick it.
          if (order.status === 'CANCELLED') {
            await this.submitInTx(tx, ctx, await this.reviveInTx(tx, ctx, order));
          } else if (order.status === 'DRAFT') {
            await this.submitInTx(tx, ctx, order);
          }
          break;
        case 'PICK':
          if (order.status === 'CANCELLED') {
            // A cancelled card dragged straight to picking is confirmed again first.
            await this.submitInTx(tx, ctx, await this.reviveInTx(tx, ctx, order));
            order.status = 'CONFIRMED';
          }
          if (order.status === 'CONFIRMED') {
            await tx
              .update(salesOrders)
              .set({ status: 'PICKING', updatedAt: sql`now()` })
              .where(eq(salesOrders.id, id));
            await this.event(tx, ctx, id, 'CONFIRMED', 'PICKING', null);
          }
          break;
        case 'SALE':
          // Owner 2026-12-08: a card already sold only moves; its sale is not made again.
          if (SOLD_STATUSES.includes(order.status)) break;
          await this.assertPacked(tx, ctx, order);
          // Owner 2026-12-14 (order 20261210_0085): an order with every line prepared as 0 sells
          // nothing, so it does not enter the selling stage; it goes to «Устгах» instead.
          if (
            !(await this.linesOf(tx, id)).some((line) => (line.qtyPicked ?? new Decimal(0)).gt(0))
          ) {
            throw new AppError('SALE_NOTHING_PREPARED', 'no line of the order was prepared', {
              number: order.number ?? String(id),
              stage: stage.name,
            });
          }
          await this.saleInTx(tx, ctx, order, stage.ebarimt, buyerFor(stage, input.ebarimtBuyer));
          break;
        case 'TRANSFER':
          if (SOLD_STATUSES.includes(order.status)) break;
          await this.assertPacked(tx, ctx, order);
          if (pipeline.transferWarehouseId === null) {
            throw new AppError(
              'PIPELINE_NO_TRANSFER_WAREHOUSE',
              'the pipeline names no store to transfer into',
              { pipelineId: pipeline.id },
            );
          }
          await this.transferInTx(tx, ctx, order, pipeline.transferWarehouseId);
          break;
        case 'CANCEL':
          // Owner 2026-12-08: «Устгах» frees what the order holds (its reservation, picked goods
          // back on their shelves); a sold order only moves there, its card labelled «Борлуулсан»
          // (a sale is undone by a return, not here).
          if (order.status !== 'CANCELLED' && !SOLD_STATUSES.includes(order.status)) {
            await this.cancelInTx(tx, ctx, order, input.reason);
          }
          break;
        case 'NONE':
          break;
      }
      await tx
        .update(salesOrders)
        .set({
          pipelineId: pipeline.id,
          stageId: stage.id,
          stageEnteredAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(eq(salesOrders.id, id));
      await tx.insert(salesStageMoves).values({
        orderId: id,
        fromStageId: order.stageId,
        toStageId: stage.id,
        actorId: actorUserId(ctx),
      });
      await this.audit.record(tx, ctx, {
        action: 'MOVE',
        entity: 'sales_orders',
        entityId: id,
        before: { pipelineId: order.pipelineId, stageId: order.stageId },
        after: { pipelineId: pipeline.id, stageId: stage.id, action: stage.action },
      });
      const prints = this.pipelines.printsOf(stage);
      if (prints.includes('PICK_LIST') && !options.inBatch) {
        await this.advance.askOtherListsInTx(tx, ctx, [id], null);
      }
      return prints;
    }
  }

  /** An edit that took the last unfinished warehouse off: PACKED, and its card moves on (ADR-0399). */
  private async settleEditInTx(tx: Tx, ctx: AuthContext, order: OrderRow): Promise<void> {
    if (order.status === 'PACKED') return;
    if (await this.picks.settleInTx(tx, ctx, order)) {
      await this.advance.advanceInTx(tx, ctx, order, 'PREPARED');
    }
  }

  /**
   * ADR-0399: a card that moved by itself is not pulled back by someone whose board still shows it
   * where it was: back into a picking stage their «forward» move would take every confirmed count
   * back. An app that does not say where it saw the card is refused for the first minutes only.
   */
  private async assertCardSeen(
    tx: Tx,
    order: OrderRow,
    stages: readonly StageView[],
    stage: StageView,
    seen: number | null,
  ): Promise<void> {
    if (stage.action === 'CANCEL' || order.stageId === null || seen === order.stageId) return;
    if (!isEarlierStage(stages, stage.id, order.stageId)) return;
    if (seen === null) {
      const [last] = await tx
        .select({
          fresh: sql<boolean>`${salesStageMoves.auto} AND ${salesStageMoves.createdAt} > now() - interval '2 minutes'`,
        })
        .from(salesStageMoves)
        .where(eq(salesStageMoves.orderId, order.id))
        .orderBy(desc(salesStageMoves.id))
        .limit(1);
      if (!last?.fresh) return;
    }
    throw new AppError('STAGE_CHANGED', 'the card moved on since the caller saw it', {
      number: order.number ?? String(order.id),
      stage: stages.find((entry) => entry.id === order.stageId)?.name ?? '',
    });
  }

  /** What the pick form proposes per line: the fixed shelf, else the shelves holding the product. */
  async pickInfo(ctx: AuthContext, id: number): Promise<PickLineInfo[]> {
    const order = await this.queries.get(ctx, id);
    const byWarehouse = new Map<number, Map<number, ProductShelves>>();
    for (const warehouseId of new Set(order.lines.map((line) => line.warehouseId))) {
      const lines = order.lines.filter((line) => line.warehouseId === warehouseId);
      byWarehouse.set(
        warehouseId,
        await this.shelvesOf(
          warehouseId,
          lines.map((line) => line.productId),
        ),
      );
    }
    return order.lines.map((line) => ({
      lineId: line.id,
      warehouseId: line.warehouseId,
      ...(byWarehouse.get(line.warehouseId)?.get(line.productId) ?? NO_SHELVES),
    }));
  }

  /** The shelves of these products in a warehouse, read once for all of them. */
  async shelvesOf(
    warehouseId: number,
    productIds: readonly number[],
  ): Promise<Map<number, ProductShelves>> {
    const ids = [...new Set(productIds)];
    const fixed = await this.locations.defaultBinOf(warehouseId, ids);
    const holding = await this.stock.shelvesHolding(warehouseId, ids);
    return new Map(
      ids.map((productId) => {
        const bins = (holding.get(productId) ?? []).map((shelf) => ({
          id: shelf.binId,
          code: shelf.binCode,
          onHand: shelf.onHand,
        }));
        const fullest = [...bins].sort((a, b) => b.onHand.comparedTo(a.onHand))[0];
        return [
          productId,
          { proposedBinId: fixed.get(productId) ?? fullest?.id ?? null, bins },
        ] as const;
      }),
    );
  }

  /**
   * The picked counts confirmed (ADR-0056 #5): CONFIRMED or PICKING → PACKED. Every line is
   * named once; each moves its quantity from the chosen shelf into STAGING under the order's own
   * document, and the order's reservations are consumed in the same posting. One pick per order.
   */
  async pick(ctx: AuthContext, id: number, input: readonly PickLineInput[]): Promise<OrderDetail> {
    await inTransaction(this.db, async (tx) => {
      const { order } = await this.lockSeen(ctx, tx, id);
      if (order.status !== 'CONFIRMED' && order.status !== 'PICKING') {
        throw stateError(order, 'CONFIRMED');
      }
      const lines = await this.linesOf(tx, id);
      const byLine = new Map(lines.map((line) => [line.id, line]));
      const seen = new Set<number>();
      for (const [index, entry] of input.entries()) {
        if (!byLine.has(entry.lineId)) {
          throw invalid(`lines.${index}.lineId`, 'ofOrder', 'a line of the order');
        }
        if (seen.has(entry.lineId)) throw invalid(`lines.${index}.lineId`, 'unique', 'once');
        seen.add(entry.lineId);
      }
      const done = await this.picks.doneWarehousesInTx(tx, id);
      const open = lines.filter((line) => !done.has(line.warehouseId));
      if (open.some((line) => !seen.has(line.id))) {
        throw invalid('lines', 'complete', 'every line of the warehouses not picked yet');
      }
      const warehouses = [...new Set(open.map((line) => line.warehouseId))].sort((a, b) => a - b);
      for (const warehouseId of warehouses) assertMayPickIn(ctx, warehouseId);
      for (const warehouseId of warehouses) {
        await this.picks.pickInTx(
          tx,
          ctx,
          order,
          warehouseId,
          input.filter((entry) => byLine.get(entry.lineId)?.warehouseId === warehouseId),
          { implicit: true },
        );
      }
    });
    return this.queries.detail(ctx, id);
  }

  /**
   * One warehouse's part of the order picked (ADR-0126 #2): the part's picker (or a lead) names
   * every line of that warehouse once; the order is PACKED when it was the last part.
   */
  async pickPart(
    ctx: AuthContext,
    id: number,
    warehouseId: number,
    input: readonly PickLineInput[],
  ): Promise<OrderDetail> {
    await inTransaction(this.db, async (tx) => {
      const { order } = await this.lockSeen(ctx, tx, id);
      await this.picks.pickInTx(tx, ctx, order, warehouseId, input);
    });
    return this.queries.detail(ctx, id);
  }

  /**
   * DRAFT → CONFIRMED in one transaction (ADR-0055 #1): the products checked again, the prices of
   * today frozen per part, the stock reserved per line in its product's home warehouse (the rest
   * backordered); a draft from before ADR-0057 takes its number last.
   */
  async submit(actor: Actor | AuthContext, id: number): Promise<OrderDetail> {
    await inTransaction(this.db, async (tx) => {
      const { order } = await this.lockSeen(actor, tx, id);
      if (order.status !== 'DRAFT') throw stateError(order, 'DRAFT');
      await this.submitInTx(tx, actor, order);
    });
    return this.queries.detail(actor, id);
  }

  /**
   * Submits a draft made in the caller's transaction (the rep app's CONFIRM stage, ADR-0061 #6):
   * the row locked, then the submit as `submit` does it; no visibility check, the caller placed it.
   */
  async submitDraftInTx(tx: Tx, actor: Actor, id: number): Promise<void> {
    const [order] = await tx.select().from(salesOrders).where(eq(salesOrders.id, id)).for('update');
    if (!order) throw notFound('sales order', id);
    if (order.status !== 'DRAFT') throw stateError(order, 'DRAFT');
    await this.submitInTx(tx, actor, order);
  }

  /** Prices the order's lines today and reserves them (replacing earlier reservations when asked). */
  private async priceAndReserve(
    tx: Tx,
    actor: Actor,
    order: OrderRow,
    replace: boolean,
    picked: ReadonlySet<number> = new Set(),
  ) {
    const today = businessDate();
    const id = order.id;
    {
      for (const issue of orderHeaderIssues(
        {
          fulfilment: order.fulfilment,
          deliveryDate: order.deliveryDate,
          addressId: order.addressId,
          contactPhone: order.contactPhone,
        },
        today,
        // Owner 2026-12-08: a past delivery date is a reminder on the board, never a refusal.
      ).filter((entry) => entry.code !== 'notPast')) {
        throw invalid(issue.path, issue.code, `${issue.path}: ${issue.code}`);
      }
      const customer = await this.customers.lockForUpdate(tx, order.customerId);
      if (customer.status !== 'ACTIVE') {
        throw new AppError('CUSTOMER_INACTIVE', `customer ${customer.id} is inactive`, {
          id: customer.id,
        });
      }
      const lines = await tx
        .select()
        .from(salesOrderLines)
        .where(eq(salesOrderLines.orderId, id))
        .orderBy(asc(salesOrderLines.lineNo));
      if (lines.length === 0) throw invalid('lines', 'min', 'an order needs a line');
      const homes = await this.assertOrderable(
        tx,
        lines.map((line) => line.productId),
      );
      await this.renewStoredLines(tx, actor, order, lines);
      const quote = await this.quotes.quote(
        {
          list: 'WHOLESALE',
          date: today,
          pipelineId: order.pipelineId,
          lines: lines.map((line) => ({
            productUnitId: line.productUnitId,
            qty: line.qty,
            expiryBarcode: line.expiryBarcode,
            warehouseId: homes.get(line.productId) ?? line.warehouseId,
          })),
        },
        tx,
      );
      const unpriced = quote.lines.flatMap((quoted, index) =>
        quoted.result.priced ? [] : [index],
      );
      if (unpriced.length > 0) {
        const products = await this.catalog.getMany(
          unpriced.map((index) => lines[index]?.productId ?? 0),
          tx,
        );
        const sku = new Map(products.map((product) => [product.id, product.sku]));
        throw new AppError(
          'PRICE_MISSING',
          'a line has no price today',
          { count: unpriced.length },
          unpriced.map((index) => ({
            path: `lines.${index}`,
            constraint: 'priced',
            message: sku.get(lines[index]?.productId ?? 0) ?? '',
          })),
        );
      }
      await this.assertCredit(tx, customer, id, quote.total);

      const parts: (typeof salesOrderLineParts.$inferInsert)[] = [];
      const priced: {
        id: number;
        warehouseId: number;
        subtotal: unknown;
        discountAmount: unknown;
        total: unknown;
        freeQtyBase: unknown;
      }[] = [];
      for (const [index, line] of lines.entries()) {
        const quoted = quote.lines[index];
        if (!quoted?.result.priced) continue;
        const result = quoted.result;
        const warehouseId = homes.get(line.productId) ?? line.warehouseId;
        const free = freeQtyBaseOf(quoted);
        priced.push({
          id: line.id,
          warehouseId,
          subtotal: salesOrderLines.subtotal.mapToDriverValue(result.subtotal),
          discountAmount: salesOrderLines.discountAmount.mapToDriverValue(result.discountAmount),
          total: salesOrderLines.total.mapToDriverValue(result.total),
          freeQtyBase: free === null ? null : salesOrderLines.freeQtyBase.mapToDriverValue(free),
        });
        line.warehouseId = warehouseId;
        result.parts.forEach((part, partIndex) => {
          parts.push({
            lineId: line.id,
            partNo: partIndex + 1,
            productUnitId: part.unitId,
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
            applied: part.applied.map((applied) => ({
              programId: applied.programId,
              name: applied.name,
              scope: applied.scope,
              effect: applied.effect,
              threshold: applied.threshold.toFixed(),
              value: applied.value.toFixed(),
              amount: applied.amount?.toFixed(0) ?? null,
            })),
          });
        });
      }
      await tx.execute(sql`
        UPDATE sales_order_lines l
           SET warehouse_id = v.warehouse_id, subtotal = v.subtotal,
               discount_amount = v.discount_amount, total = v.total, free_qty_base = v.free_qty_base
          FROM unnest(${sql.param(priced.map((row) => row.id))}::bigint[],
                      ${sql.param(priced.map((row) => row.warehouseId))}::bigint[],
                      ${sql.param(priced.map((row) => row.subtotal))}::numeric[],
                      ${sql.param(priced.map((row) => row.discountAmount))}::numeric[],
                      ${sql.param(priced.map((row) => row.total))}::numeric[],
                      ${sql.param(priced.map((row) => row.freeQtyBase))}::numeric[])
               AS v (id, warehouse_id, subtotal, discount_amount, total, free_qty_base)
         WHERE l.id = v.id`);
      // One statement binds at most 65,535 values: the parts of a large order go in pieces.
      for (let at = 0; at < parts.length; at += PARTS_PER_INSERT) {
        await tx.insert(salesOrderLineParts).values(parts.slice(at, at + PARTS_PER_INSERT));
      }

      const request = {
        docType: 'SO' as const,
        docId: id,
        // A picked warehouse's goods are in its STAGING already (ADR-0126 #4).
        lines: lines
          .filter((line) => !picked.has(line.warehouseId))
          .map((line) => ({
            lineId: line.id,
            warehouseId: line.warehouseId,
            productId: line.productId,
            qtyBase: line.qtyBase,
          })),
      };
      const reserved = replace
        ? await this.reservations.replaceInTx(tx, request)
        : await this.reservations.reserveInTx(tx, request);
      await tx.execute(sql`
        UPDATE sales_order_lines l SET qty_approved = v.approved, qty_backordered = v.backordered
          FROM unnest(${sql.param(reserved.map((entry) => entry.lineId))}::bigint[],
                      ${sql.param(reserved.map((entry) => salesOrderLines.qtyApproved.mapToDriverValue(entry.reserved)))}::numeric[],
                      ${sql.param(reserved.map((entry) => salesOrderLines.qtyBackordered.mapToDriverValue(entry.backordered)))}::numeric[])
               AS v (id, approved, backordered)
         WHERE l.id = v.id`);
      return { quote, reserved };
    }
  }

  /**
   * The credit check (ADR-0060 #2): the customer's other confirmed orders not yet invoiced are
   * summed under the customer lock and handed to finance's checker with this order's total; a
   * refusal says why, with the amounts. Without a checker every order passes.
   */
  private async assertCredit(
    tx: Tx,
    customer: LockedCustomer,
    orderId: number,
    amount: Decimal,
  ): Promise<void> {
    if (!this.creditChecker) return;
    const decision = await this.creditChecker.check(tx, {
      customer,
      orderId,
      amount,
      openOrders: await this.queries.openExposureInTx(tx, customer.id, orderId),
    });
    if (decision.ok) return;
    throw new AppError('CREDIT_BLOCKED', `the credit check refused: ${decision.reason}`, {
      reason: decision.reason,
      exposure: decision.exposure.toFixed(0),
      limit: decision.limit?.toFixed(0) ?? null,
      excess: decision.excess.toFixed(0),
      overdueAmount: decision.overdueAmount.toFixed(0),
      oldestDueDate: decision.oldestDueDate,
    });
  }

  private async submitInTx(tx: Tx, actor: Actor, order: OrderRow): Promise<void> {
    const id = order.id;
    const today = businessDate();
    {
      const { quote, reserved } = await this.priceAndReserve(tx, actor, order, false);
      // An unnumbered draft (from before ADR-0057, or the rep app's, ADR-0061 #6) takes its number
      // here: the counter's lock after the stock's, and before the CONFIRMED row that needs it.
      const number = order.number ?? (await this.numberInTx(tx, id));
      await tx
        .update(salesOrders)
        .set({
          status: 'CONFIRMED',
          priceDate: today,
          subtotal: quote.subtotal,
          discountTotal: quote.discountTotal,
          total: quote.total,
          submittedAt: sql`now()`,
          submittedBy: actorUserId(actor),
          confirmedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(eq(salesOrders.id, id));
      await this.event(tx, actor, id, 'DRAFT', 'SUBMITTED', null);
      await this.event(tx, actor, id, 'SUBMITTED', 'CONFIRMED', null);
      await this.picks.syncInTx(tx, id);
      const waiting = reserved.filter((entry) => entry.backordered.gt(0));
      await this.audit.record(tx, actor, {
        action: 'CONFIRM',
        entity: 'sales_orders',
        entityId: id,
        after: {
          number,
          total: quote.total.toFixed(0),
          backordered: waiting.length,
        },
      });
      if (this.orderListener) {
        await this.orderListener.onConfirmed(tx, {
          orderId: id,
          orderNumber: number,
          channel: order.channel,
          createdBy: order.createdBy,
          customerId: order.customerId,
          orderTotal: quote.total.toFixed(0),
          backorderedLines: waiting.length,
          backordered: await this.backorderedLines(
            tx,
            waiting.slice(0, NOTIFIED_BACKORDER_LINES).map((entry) => entry.lineId),
          ),
        });
      }
    }
  }

  /** The backordered lines named in a confirmation: product, quantity and unit (ADR-0079 #8). */
  private async backorderedLines(tx: Tx, lineIds: readonly number[]): Promise<BackorderedLine[]> {
    if (lineIds.length === 0) return [];
    const lines = await tx
      .select({
        id: salesOrderLines.id,
        productId: salesOrderLines.productId,
        productUnitId: salesOrderLines.productUnitId,
        factorSnapshot: salesOrderLines.factorSnapshot,
        qtyBackordered: salesOrderLines.qtyBackordered,
      })
      .from(salesOrderLines)
      .where(idIn(salesOrderLines.id, lineIds))
      .orderBy(asc(salesOrderLines.lineNo));
    const products = new Map(
      (await this.catalog.getMany([...new Set(lines.map((line) => line.productId))], tx)).map(
        (product) => [product.id, product],
      ),
    );
    const units = await this.units.describe(
      [...new Set(lines.map((line) => line.productUnitId))],
      tx,
    );
    return lines.map((line) => {
      const product = products.get(line.productId);
      const inUnit = line.qtyBackordered.div(line.factorSnapshot);
      const whole = inUnit.isInteger() && !line.factorSnapshot.eq(1);
      return {
        productId: line.productId,
        name: product?.name ?? '',
        qty: (whole ? inUnit : line.qtyBackordered).toString(),
        unitName: whole
          ? (units.get(line.productUnitId)?.uomName ?? '')
          : (product?.baseUnit.uomName ?? ''),
      };
    });
  }

  /**
   * The main sale (ADR-0056 #3): the picked quantity of every line leaves STAGING under the order's
   * document; DELIVERED. Finance's sale sink then invoices the delivered quantities (ADR-0060 #3)
   * and the order ends INVOICED in the same transaction; the sale listener hears of it last
   * (ADR-0062 #4).
   */
  private async saleInTx(
    tx: Tx,
    actor: Actor,
    order: OrderRow,
    ebarimt: boolean,
    ebarimtBuyer: SaleEbarimtBuyer | null = null,
  ): Promise<void> {
    const id = order.id;
    const lines = await this.linesOf(tx, id);
    if (lines.some((line) => line.expiryBarcode)) await this.expiry().lockInTx(tx);
    // Expiry offers price the goods actually leaving, including bonus units. Reprice at sale
    // so a partial pick cannot retain a whole bundle discount or an old ordinary price.
    const markedPicked = lines.filter(
      (line) => line.expiryBarcode && (line.qtyPicked ?? new Decimal(0)).gt(0),
    );
    let repricedTotals: { subtotal: Decimal; discountTotal: Decimal; total: Decimal } | null = null;
    if (markedPicked.length) {
      await this.freezePrices(
        tx,
        order,
        markedPicked.map((line) => ({
          lineId: line.id,
          productUnitId: line.productUnitId,
          qty: (line.qtyPicked ?? new Decimal(0)).div(line.factorSnapshot),
          today: true,
        })),
        businessDate(),
        businessDate(),
      );
      repricedTotals = (await this.linesOf(tx, id)).reduce(
        (sum, line) => ({
          subtotal: sum.subtotal.plus(line.subtotal ?? 0),
          discountTotal: sum.discountTotal.plus(line.discountAmount ?? 0),
          total: sum.total.plus(line.total ?? 0),
        }),
        { subtotal: new Decimal(0), discountTotal: new Decimal(0), total: new Decimal(0) },
      );
    }
    const products = new Map(
      (
        await this.catalog.getMany(
          lines.map((line) => line.productId),
          tx,
        )
      ).map((p) => [p.id, p]),
    );
    const staging = new Map<number, number>();
    for (const warehouseId of new Set(lines.map((line) => line.warehouseId))) {
      staging.set(warehouseId, (await this.bins.systemBin(warehouseId, 'STAGING', tx)).id);
    }
    const movements: Movement[] = lines.flatMap((line) => {
      const picked = line.qtyPicked ?? new Decimal(0);
      const base = products.get(line.productId)?.baseUnit;
      if (picked.isZero() || !base) return [];
      return [
        {
          docType: 'SO' as const,
          docId: id,
          docLineId: line.id,
          movementType: 'DELIVERY_ISSUE' as const,
          leg: 1,
          warehouseId: line.warehouseId,
          binId: staging.get(line.warehouseId) ?? 0,
          productId: line.productId,
          qtyBase: picked.negated(),
          enteredQty: picked,
          productUnitId: base.id,
          factorSnapshot: new Decimal(1),
        },
      ];
    });
    await this.posting.post(tx, actor, {
      docs: [{ docType: 'SO', docId: id, external: true }],
      movements,
    });
    if (repricedTotals) {
      const customer = await this.customers.lockForUpdate(tx, order.customerId);
      await this.assertCredit(tx, customer, id, repricedTotals.total);
      await tx
        .update(salesOrders)
        .set({ ...repricedTotals, updatedAt: sql`now()` })
        .where(eq(salesOrders.id, id));
      Object.assign(order, repricedTotals);
    }
    await tx
      .update(salesOrderLines)
      .set({ qtyDelivered: sql`coalesce(qty_picked, 0)` })
      .where(eq(salesOrderLines.orderId, id));
    await tx
      .update(salesOrders)
      .set({
        status: 'DELIVERED',
        deliveredAt: sql`now()`,
        deliveredBy: actorUserId(actor),
        updatedAt: sql`now()`,
      })
      .where(eq(salesOrders.id, id));
    await this.event(tx, actor, id, 'PACKED', 'DELIVERED', null);
    const snapshot = await this.snapshotOf(tx, order, lines, products, ebarimt, ebarimtBuyer);
    const invoice = this.saleSink ? await this.saleSink.onSold(tx, actor, snapshot) : null;
    const marked = lines.filter(
      (line) => line.expiryBarcode && (line.qtyPicked ?? new Decimal(0)).gt(0),
    );
    if (marked.length > 0) {
      if (!invoice?.sourceLines || order.pipelineId === null)
        throw invalid(
          'expiryBarcode',
          'invoice',
          'an expiry sale needs a real sales invoice and pipeline',
        );
      const soldAt = new Date();
      for (const line of marked.sort(
        (a, b) => (a.expiryBarcode ?? '').localeCompare(b.expiryBarcode ?? '') || a.id - b.id,
      )) {
        const sold = snapshot.lines.find((row) => row.orderLineId === line.id);
        if (!sold || !line.expiryBarcode) continue;
        const parts = invoice.sourceLines.filter((part) => part.orderLineId === line.id);
        const invoicedQty = parts.reduce((sum, part) => sum.plus(part.qtyBase), new Decimal(0));
        if (!invoicedQty.eq(sold.qtyDelivered))
          throw invalid(
            'expiryBarcode',
            'invoice',
            'actual invoice quantity differs from the physical delivery',
          );
        const grossAmount = parts.reduce((sum, part) => sum.plus(part.grossAmount), new Decimal(0));
        const revenueAmount = parts.reduce(
          (sum, part) => sum.plus(part.revenueAmount),
          new Decimal(0),
        );
        await this.expiry().recordSaleInTx(tx, actor, {
          barcode: line.expiryBarcode,
          sourceKind: 'WHOLESALE',
          saleId: String(order.id),
          lineId: String(line.id),
          productId: line.productId,
          productUnitId: line.productUnitId,
          warehouseId: line.warehouseId,
          channel: 'WHOLESALE',
          contextId: order.pipelineId,
          qtyBase: sold.qtyDelivered,
          grossAmount,
          revenueAmount,
          baseUnitPrice: sold.parts[0]?.unitPrice.div(sold.parts[0].factorSnapshot),
          soldAt,
        });
      }
    }
    if (invoice) {
      await tx
        .update(salesOrders)
        .set({ status: 'INVOICED', updatedAt: sql`now()` })
        .where(eq(salesOrders.id, id));
      await this.event(tx, actor, id, 'DELIVERED', 'INVOICED', invoice.number);
    }
    await this.saleListener?.onSale(tx, {
      orderId: id,
      orderNumber: order.number ?? String(id),
      channel: order.channel,
      createdBy: order.createdBy,
      customerId: order.customerId,
      orderTotal: order.total?.toFixed(0) ?? null,
      invoiceId: invoice?.invoiceId ?? null,
      invoiceNumber: invoice?.number ?? null,
      invoiceTotal: invoice?.total.toFixed(0) ?? null,
    });
    await this.audit.record(tx, actor, {
      action: 'SALE',
      entity: 'sales_orders',
      entityId: id,
      after: {
        number: order.number,
        total: order.total?.toFixed(0) ?? null,
        lines: movements.length,
        invoice: invoice?.number ?? null,
      },
    });
  }

  /**
   * The pipeline's TRANSFER stage (ADR-0125): the picked goods leave STAGING for the pipeline's
   * store as one received push transfer per source warehouse, noted with the order's number; the
   * order is DELIVERED, with no invoice and no receivable. The stage's MOVE right is the
   * authorisation, as for a sale.
   */
  private async transferInTx(
    tx: Tx,
    ctx: AuthContext,
    order: OrderRow,
    destWarehouseId: number,
  ): Promise<void> {
    const id = order.id;
    const lines = await this.linesOf(tx, id);
    const products = new Map(
      (
        await this.catalog.getMany(
          lines.map((line) => line.productId),
          tx,
        )
      ).map((p) => [p.id, p]),
    );
    // ADR-0376: the parts already pushed into the hall when they were done are not pushed again.
    const moved = await this.picks.transferredWarehousesInTx(tx, id);
    const byWarehouse = new Map<number, Map<number, Decimal>>();
    for (const line of lines) {
      const picked = line.qtyPicked ?? new Decimal(0);
      if (picked.isZero() || moved.has(line.warehouseId)) continue;
      const perProduct = byWarehouse.get(line.warehouseId) ?? new Map<number, Decimal>();
      perProduct.set(
        line.productId,
        (perProduct.get(line.productId) ?? new Decimal(0)).plus(picked),
      );
      byWarehouse.set(line.warehouseId, perProduct);
    }
    const numbers: string[] = [];
    for (const [warehouseId, perProduct] of [...byWarehouse].sort((a, b) => a[0] - b[0])) {
      const staging = await this.bins.systemBin(warehouseId, 'STAGING', tx);
      const transfer = await this.transfers.pushInTx(tx, ctx, {
        sourceWarehouseId: warehouseId,
        destWarehouseId,
        note: order.number,
        lines: [...perProduct].map(([productId, qty]) => {
          const base = products.get(productId)?.baseUnit;
          if (!base) throw new Error(`product ${productId} has no base unit`);
          return { productUnitId: base.id, qty, binId: staging.id };
        }),
      });
      if (transfer.number) numbers.push(transfer.number);
    }
    // ADR-0376: the parts pushed when they were done count among the order's transfers too.
    if (moved.size > 0 && order.number !== null) {
      const earlier = (await this.transfers.pushesNoted(order.number, tx))
        .filter((transfer) => moved.has(transfer.sourceWarehouseId))
        .map((transfer) => transfer.number ?? '')
        .filter((number) => number !== '' && !numbers.includes(number));
      numbers.unshift(...earlier);
    }
    // A pushed part's lines keep what its push (and any correction since) made of them.
    await tx
      .update(salesOrderLines)
      .set({ qtyDelivered: sql`coalesce(qty_picked, 0)` })
      .where(
        moved.size === 0
          ? eq(salesOrderLines.orderId, id)
          : and(
              eq(salesOrderLines.orderId, id),
              notInArray(salesOrderLines.warehouseId, [...moved]),
            ),
      );
    await tx
      .update(salesOrders)
      .set({
        status: 'DELIVERED',
        deliveredAt: sql`now()`,
        deliveredBy: actorUserId(ctx),
        updatedAt: sql`now()`,
      })
      .where(eq(salesOrders.id, id));
    await this.event(
      tx,
      ctx,
      id,
      'PACKED',
      'DELIVERED',
      numbers.length ? numbers.join(', ') : null,
    );
    await this.audit.record(tx, ctx, {
      action: 'TRANSFER',
      entity: 'sales_orders',
      entityId: id,
      after: { number: order.number, warehouseId: destWarehouseId, transfers: numbers },
    });
  }

  /**
   * ADR-0302: the stage a sold order was sold on — the move made in the sale's transaction, so it
   * carries the sale's `now()`; null for an order sold before the boards or without a move.
   */
  private async soldStageOf(
    tx: Tx,
    order: OrderRow,
  ): Promise<{ id: number; name: string; ebarimt: boolean } | null> {
    if (!order.deliveredAt) return null;
    const [row] = await tx
      .select({ id: salesStages.id, name: salesStages.name, ebarimt: salesStages.ebarimt })
      .from(salesStageMoves)
      .innerJoin(salesStages, eq(salesStages.id, salesStageMoves.toStageId))
      // Compared in SQL: a JavaScript Date drops the microseconds both columns keep.
      .innerJoin(salesOrders, eq(salesOrders.id, salesStageMoves.orderId))
      .where(
        and(
          eq(salesStageMoves.orderId, order.id),
          eq(salesStageMoves.createdAt, salesOrders.deliveredAt),
          eq(salesStages.action, 'SALE'),
        ),
      )
      .orderBy(desc(salesStageMoves.id))
      .limit(1);
    return row ?? null;
  }

  /** The sold order by value for finance (ADR-0060 #1): header, branch, lines with their parts. */
  private async snapshotOf(
    tx: Tx,
    order: OrderRow,
    lines: readonly LineRow[],
    products: ReadonlyMap<number, ProductSummary>,
    ebarimt: boolean,
    ebarimtBuyer: SaleEbarimtBuyer | null,
  ): Promise<SaleSnapshot> {
    const parts =
      lines.length === 0
        ? []
        : await tx
            .select()
            .from(salesOrderLineParts)
            .where(
              idIn(
                salesOrderLineParts.lineId,
                lines.map((line) => line.id),
              ),
            )
            .orderBy(asc(salesOrderLineParts.lineId), asc(salesOrderLineParts.partNo));
    let branchId: number | null = null;
    if (order.pipelineId !== null) {
      const [board] = await tx
        .select({ branchId: salesBoards.branchId })
        .from(salesPipelines)
        .innerJoin(salesBoards, eq(salesBoards.id, salesPipelines.boardId))
        .where(eq(salesPipelines.id, order.pipelineId));
      branchId = board?.branchId ?? null;
    }
    const first = lines[0];
    if (branchId === null && first) {
      branchId = (await this.org.getWarehouse(first.warehouseId, tx)).branchId;
    }
    return {
      orderId: order.id,
      orderNumber: order.number ?? String(order.id),
      customerId: order.customerId,
      branchId,
      channel: order.channel,
      fulfilment: order.fulfilment,
      deliveryDate: order.deliveryDate,
      paymentMethod: order.paymentMethod,
      note: order.note,
      ebarimt,
      ebarimtBuyer: ebarimt ? ebarimtBuyer : null,
      lines: lines.map((line) => {
        const product = products.get(line.productId);
        return {
          orderLineId: line.id,
          lineNo: line.lineNo,
          productId: line.productId,
          sku: product?.sku ?? '',
          name: product?.name ?? '',
          baseUnit: {
            productUnitId: product?.baseUnit.id ?? line.productUnitId,
            uomName: product?.baseUnit.uomName ?? '',
          },
          vatType: product?.vatType ?? 'VAT_ABLE',
          cityTax: product?.cityTax ?? null,
          warehouseId: line.warehouseId,
          qtyBase: line.qtyBase,
          qtyDelivered: line.qtyPicked ?? new Decimal(0),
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
              discountAmount: part.discountAmount,
            })),
        };
      }),
    };
  }

  /** Cancels a draft or a confirmed order with a reason; a confirmed one releases its stock. */
  async cancel(actor: Actor | AuthContext, id: number, reason: string): Promise<OrderDetail> {
    await inTransaction(this.db, async (tx) => {
      const { order } = await this.lockSeen(actor, tx, id);
      await this.cancelInTx(tx, actor, order, reason);
    });
    return this.queries.detail(actor, id);
  }

  /** Takes a finished order off the board (ADR-0057 #5); the stage's EDIT right. */
  async archive(ctx: AuthContext, id: number): Promise<OrderDetail> {
    await inTransaction(this.db, async (tx) => {
      const { order, access } = await this.lockSeen(ctx, tx, id);
      if (!isFinished(order.status)) throw stateError(order, 'FINISHED');
      assertCanEdit(access, order);
      if (order.archivedAt) return;
      await tx
        .update(salesOrders)
        .set({ archivedAt: sql`now()`, archivedBy: actorUserId(ctx), updatedAt: sql`now()` })
        .where(eq(salesOrders.id, id));
      await this.audit.record(tx, ctx, { action: 'ARCHIVE', entity: 'sales_orders', entityId: id });
    });
    return this.queries.detail(ctx, id);
  }

  /** Puts an archived order back on the board. */
  async unarchive(ctx: AuthContext, id: number): Promise<OrderDetail> {
    await inTransaction(this.db, async (tx) => {
      const { order, access } = await this.lockSeen(ctx, tx, id);
      assertCanEdit(access, order);
      if (!order.archivedAt) return;
      await tx
        .update(salesOrders)
        .set({ archivedAt: null, archivedBy: null, updatedAt: sql`now()` })
        .where(eq(salesOrders.id, id));
      await this.audit.record(tx, ctx, {
        action: 'UNARCHIVE',
        entity: 'sales_orders',
        entityId: id,
      });
    });
    return this.queries.detail(ctx, id);
  }

  /**
   * Archives every finished order of a stage the caller sees (a stage's «⋯», ADR-0057 #5); the
   * stage's EDIT right. Returns how many were archived.
   */
  async archiveFinished(ctx: AuthContext, stageId: number): Promise<number> {
    return inTransaction(this.db, async (tx) => {
      const { rights, access } = await this.pipelines.stageFor(ctx, tx, stageId);
      if (!rights.edit) {
        throw new AppError('FORBIDDEN', 'the stage does not let this role edit orders', {
          stageId,
        });
      }
      const archived = await tx
        .update(salesOrders)
        .set({ archivedAt: sql`now()`, archivedBy: actorUserId(ctx), updatedAt: sql`now()` })
        .where(
          and(
            eq(salesOrders.stageId, stageId),
            isNull(salesOrders.archivedAt),
            inArray(salesOrders.status, [...FINISHED_STATUSES]),
            access.visibleSql(),
          ),
        )
        .returning({ id: salesOrders.id });
      if (archived.length > 0) {
        await this.audit.recordMany(
          tx,
          ctx,
          archived.map((row): AuditEntry => ({
            action: 'ARCHIVE',
            entity: 'sales_orders',
            entityId: row.id,
            after: { stageId },
          })),
        );
      }
      return archived.length;
    });
  }

  /** One order the caller sees (404 otherwise). */
  get(actor: Actor | AuthContext, id: number): Promise<OrderDetail> {
    return this.queries.get(actor, id);
  }

  /**
   * A cancelled order back to a draft (owner 2026-12-08), for the confirmation that follows in the
   * same transaction: the cancel and the earlier confirmation's frozen sums cleared, the lines'
   * prices taken again by the submit. Returns the row as it now stands.
   */
  private async reviveInTx(tx: Tx, actor: AuthContext, order: OrderRow): Promise<OrderRow> {
    const [row] = await tx
      .update(salesOrders)
      .set({
        status: 'DRAFT',
        cancelledAt: null,
        cancelledBy: null,
        cancelReason: null,
        submittedAt: null,
        submittedBy: null,
        confirmedAt: null,
        priceDate: null,
        subtotal: null,
        discountTotal: null,
        total: null,
        pickedAt: null,
        pickedBy: null,
        updatedAt: sql`now()`,
      })
      .where(eq(salesOrders.id, order.id))
      .returning();
    if (!row) throw notFound('sales order', order.id);
    // The confirmation prices the lines again and writes their parts anew.
    const lines = await this.linesOf(tx, order.id);
    await tx.delete(salesOrderLineParts).where(
      idIn(
        salesOrderLineParts.lineId,
        lines.map((line) => line.id),
      ),
    );
    await this.event(tx, actor, order.id, 'CANCELLED', 'DRAFT', null);
    await this.audit.record(tx, actor, {
      action: 'UPDATE',
      entity: 'sales_orders',
      entityId: order.id,
      before: { status: 'CANCELLED', cancelReason: order.cancelReason },
      after: { status: 'DRAFT', revived: true },
    });
    return row;
  }

  private async cancelInTx(
    tx: Tx,
    actor: Actor,
    order: OrderRow,
    reason: string | null | undefined,
  ): Promise<void> {
    const id = order.id;
    const why = text(reason);
    if (why === null) throw invalid('reason', 'required', 'a reason');
    if (why.length > ORDER_LIMITS.maxCancelReason) throw invalid('reason', 'maxLength', 'too long');
    {
      if (!isCancellable(order.status)) throw stateError(order, 'CANCELLABLE');
      // A picked part's goods go back from STAGING to the shelves they left (owner 2026-12-08).
      if (order.status === 'PICKING' || order.status === 'PACKED') {
        await this.picks.unpickInTx(tx, actor, order, [
          ...(await this.picks.doneWarehousesInTx(tx, id)),
        ]);
      }
      const released = await this.reservations.releaseInTx(tx, 'SO', id);
      await tx
        .update(salesOrders)
        .set({
          status: 'CANCELLED',
          cancelledAt: sql`now()`,
          cancelledBy: actorUserId(actor),
          cancelReason: why,
          // ADR-0280: a cancelled order needs no picking, so it leaves its batch.
          batchId: null,
          updatedAt: sql`now()`,
        })
        .where(eq(salesOrders.id, id));
      await this.event(tx, actor, id, order.status, 'CANCELLED', why);
      await this.audit.record(tx, actor, {
        action: 'CANCEL',
        entity: 'sales_orders',
        entityId: id,
        before: { status: order.status },
        after: { status: 'CANCELLED', reason: why, released },
      });
      await this.orderListener?.onCancelled(tx, {
        orderId: id,
        orderNumber: order.number ?? String(id),
        channel: order.channel,
        createdBy: order.createdBy,
        customerId: order.customerId,
        reason: why,
      });
    }
  }

  /** Each product's home warehouse, whether it may be sold and what is available there. */
  async productInfo(productIds: readonly number[]): Promise<ProductOrderInfo[]> {
    const ids = [...new Set(productIds)];
    const products = await this.catalog.getMany(ids);
    const homes = await this.locations.homeOf(ids);
    const available = await this.reservations.availableOf(ids);
    return products.map((product) => {
      const home = homes.get(product.id) ?? null;
      return {
        productId: product.id,
        homeWarehouseId: home,
        sellable: sellable(product),
        available:
          available.get(product.id)?.find((entry) => entry.warehouseId === home)?.available ??
          new Decimal(0),
      };
    });
  }

  // -------------------------------------------------------------------------------------------

  private linesOf(tx: Tx, id: number): Promise<LineRow[]> {
    return tx
      .select()
      .from(salesOrderLines)
      .where(eq(salesOrderLines.orderId, id))
      .orderBy(asc(salesOrderLines.lineNo));
  }

  /** The order row FOR UPDATE, if the caller sees it (a trusted actor always does). */
  private async lockSeen(
    actor: Actor | AuthContext,
    tx: Tx,
    id: number,
  ): Promise<{ order: OrderRow; access: Access }> {
    const [order] = await tx.select().from(salesOrders).where(eq(salesOrders.id, id)).for('update');
    if (!order) throw notFound('sales order', id);
    const access = await this.access.load(actor, tx);
    if (isContext(actor) && !access.canSee(order)) throw notFound('sales order', id);
    return { order, access };
  }

  /** The order's number, drawn last in its transaction; a number met before answers 409. */
  /**
   * A new order's number inside the transaction that created it (ADR-0057: drawn at creation), for
   * a caller that tells it on at once: the phone AI line reads it to the store (ADR-0232 #6).
   */
  async numberOf(tx: Db | Tx, id: number): Promise<string | null> {
    const [row] = await tx
      .select({ number: salesOrders.number })
      .from(salesOrders)
      .where(eq(salesOrders.id, id));
    return row?.number ?? null;
  }

  /** Finance calls before stock locks for an actual warehouse credit-note return. */
  async lockExpiryReturnsInTx(
    tx: Tx,
    orderId: number,
    orderLineIds: readonly number[],
  ): Promise<void> {
    if (orderLineIds.length === 0) return;
    const lines = await tx
      .select({ barcode: salesOrderLines.expiryBarcode })
      .from(salesOrderLines)
      .where(and(eq(salesOrderLines.orderId, orderId), idIn(salesOrderLines.id, orderLineIds)));
    if (lines.some((line) => line.barcode)) await this.expiry().lockInTx(tx);
  }

  /** A physical return names the immutable delivered order line; SKU/date cannot establish it. */
  async recordExpiryReturnInTx(
    tx: Tx,
    actor: Actor,
    input: {
      orderId: number;
      orderLineId: number;
      returnId: number;
      returnLineId: number;
      qtyBase: Decimal;
      returnedAt: Date;
    },
  ): Promise<void> {
    const [line] = await tx
      .select({ barcode: salesOrderLines.expiryBarcode })
      .from(salesOrderLines)
      .where(
        and(eq(salesOrderLines.orderId, input.orderId), eq(salesOrderLines.id, input.orderLineId)),
      );
    if (!line?.barcode) return;
    await this.expiry().recordReturnInTx(tx, actor, {
      sourceKind: 'WHOLESALE',
      saleId: String(input.orderId),
      lineId: String(input.orderLineId),
      returnId: String(input.returnId),
      returnLineId: String(input.returnLineId),
      qtyBase: input.qtyBase,
      returnedAt: input.returnedAt,
    });
  }

  private async numberInTx(tx: Tx, id: number): Promise<string> {
    const number = await this.settings.allocateNumber(tx);
    try {
      await tx.update(salesOrders).set({ number }).where(eq(salesOrders.id, id));
    } catch (error) {
      if (databaseErrorOf(error)?.code === '23505') {
        throw new AppError('ORDER_NUMBER_TAKEN', `${number} was given before`, { number });
      }
      throw error;
    }
    return number;
  }

  /** The header as stored: checked, trimmed, the address copied from the customer's. */
  private async checkedHeader(tx: Tx, input: OrderInput) {
    const contactPhone = text(input.contactPhone);
    for (const issue of orderHeaderIssues({
      fulfilment: input.fulfilment,
      deliveryDate: input.deliveryDate,
      addressId: input.addressId,
      contactPhone,
    })) {
      throw invalid(issue.path, issue.code, `${issue.path}: ${issue.code}`);
    }
    await this.customers.assertActive(tx, input.customerId);
    let address: { id: number; text: string | null; lat: Decimal | null; lng: Decimal | null } = {
      id: 0,
      text: null,
      lat: null,
      lng: null,
    };
    if (input.addressId !== null) {
      const found = (await this.addresses.ofCustomer(input.customerId, tx)).find(
        (row) => row.id === input.addressId,
      );
      if (!found)
        throw invalid('addressId', 'customerAddress', "not one of the customer's addresses");
      address = { id: found.id, text: found.address, lat: found.lat, lng: found.lng };
    }
    const contactName = text(input.contactName);
    if (contactName !== null && contactName.length > ORDER_LIMITS.maxContactName) {
      throw invalid('contactName', 'maxLength', 'too long');
    }
    const note = text(input.note);
    if (note !== null && note.length > ORDER_LIMITS.maxNote) {
      throw invalid('note', 'maxLength', 'too long');
    }
    if (input.lines.length > ORDER_LIMITS.maxLines) {
      throw invalid('lines', 'maxLines', `at most ${ORDER_LIMITS.maxLines} lines`);
    }
    return {
      customerId: input.customerId,
      fulfilment: input.fulfilment,
      deliveryDate: input.deliveryDate,
      addressId: input.addressId,
      addressText: input.addressId === null ? null : address.text,
      addressLat: input.addressId === null ? null : address.lat,
      addressLng: input.addressId === null ? null : address.lng,
      contactName,
      contactPhone: contactPhone === null ? null : normalizeMnPhone(contactPhone),
      paymentMethod: input.paymentMethod,
      note,
    };
  }

  /** A sale or a transfer needs a packed order; while picking, the missing warehouses are named. */
  private async assertPacked(tx: Tx, actor: AuthContext, order: OrderRow): Promise<void> {
    if (order.status === 'PACKED') return;
    if (order.status === 'CONFIRMED' || order.status === 'PICKING') {
      await this.picks.assertCompleteInTx(tx, order.id);
      // Every part done and still PICKING: an edit took the last unfinished warehouse off.
      if (await this.picks.settleInTx(tx, actor, order)) return;
    }
    throw stateError(order, 'PACKED');
  }

  /** Allocate only when entering or editing goods; stored lines never get split again on picking or invoicing. */
  private async saleLines(
    tx: Tx,
    pipelineId: number | null,
    lines: readonly OrderLineInput[],
    reserveExisting = true,
  ) {
    if (!pipelineId || !lines.length) return lines;
    const planned = await this.quotes.planSources(
      lines,
      'WHOLESALE',
      pipelineId,
      tx,
      null,
      reserveExisting,
    );
    if (planned.length > ORDER_LIMITS.maxLines) {
      throw invalid('lines', 'maxLines', `at most ${ORDER_LIMITS.maxLines} lines`);
    }
    return planned;
  }

  /** The lines an edit asks for, each with its product's home warehouse (where it would ship). */
  private async placedLines(
    tx: Tx,
    lines: readonly OrderLineInput[],
  ): Promise<
    { warehouseId: number; productUnitId: number; qty: Decimal; expiryBarcode: string | null }[]
  > {
    const converted = await this.convertedLines(tx, lines);
    const homes = await this.assertOrderable(
      tx,
      converted.map((line) => line.productId),
    );
    return converted.map((line, index) => ({
      warehouseId: homes.get(line.productId) ?? 0,
      productUnitId: line.unitId,
      qty: lines[index]?.qty ?? line.qtyBase,
      expiryBarcode: lines[index]?.expiryBarcode ?? null,
    }));
  }

  /** Positive quantities in base units, in the lines' order. */
  private async convertedLines(tx: Tx, lines: readonly OrderLineInput[]) {
    for (const [index, line] of lines.entries()) {
      if (!line.qty.gt(0)) throw invalid(`lines.${index}.qty`, 'min', 'a positive quantity');
    }
    return this.units.toBaseMany(
      lines.map((line) => ({ unitId: line.productUnitId, qty: line.qty })),
      tx,
    );
  }

  /** The picked counts of unchanged warehouses carried onto the rewritten lines, line by line. */
  private async keepPicked(tx: Tx, orderId: number, kept: readonly LineRow[]): Promise<void> {
    const fresh = await this.linesOf(tx, orderId);
    const pool = [...kept];
    for (const line of fresh) {
      const index = pool.findIndex(
        (old) =>
          old.warehouseId === line.warehouseId &&
          old.productUnitId === line.productUnitId &&
          old.expiryBarcode === line.expiryBarcode &&
          old.qty.equals(line.qty),
      );
      if (index < 0) continue;
      const [old] = pool.splice(index, 1);
      if (!old) continue;
      await tx
        .update(salesOrderLines)
        .set({
          qtyPicked: old.qtyPicked,
          qtyPickedBefore: old.qtyPickedBefore,
          pickBinId: old.pickBinId,
          qtyApproved: old.qtyApproved,
          qtyBackordered: old.qtyBackordered,
        })
        .where(eq(salesOrderLines.id, line.id));
    }
  }

  /**
   * Lines in base units, each in its product's home warehouse. A new order's quantities are its
   * first; an order rewritten after its draft takes each unit and warehouse's first quantity from
   * the lines it replaced (the first such line, summed), a unit it did not hold has none (ADR-0178).
   */
  private async writeLines(
    tx: Tx,
    orderId: number,
    lines: readonly OrderLineInput[],
    replaced: readonly LineRow[] | null = null,
  ): Promise<void> {
    if (lines.length === 0) return;
    const converted = await this.convertedLines(tx, lines);
    const homes = await this.assertOrderable(
      tx,
      converted.map((line) => line.productId),
    );
    const marked = lines.filter((line) => line.expiryBarcode);
    if (marked.length > 0) {
      const [order] = await tx
        .select({ pipelineId: salesOrders.pipelineId })
        .from(salesOrders)
        .where(eq(salesOrders.id, orderId));
      await this.quotes.quote(
        {
          list: 'WHOLESALE',
          date: businessDate(),
          pipelineId: order?.pipelineId ?? null,
          lines: [...marked],
        },
        tx,
      );
    }
    const firsts = new Map<string, Decimal | null>();
    for (const line of replaced ?? []) {
      const key = `${line.productUnitId}:${line.warehouseId}:${line.expiryBarcode ?? ''}`;
      const seen = firsts.get(key);
      firsts.set(
        key,
        line.originalQty === null
          ? (seen ?? null)
          : (seen ?? new Decimal(0)).plus(line.originalQty),
      );
    }
    const original = (
      unitId: number,
      warehouseId: number,
      qty: Decimal,
      expiryBarcode: string | null,
    ): Decimal | null => {
      if (replaced === null) return qty;
      const key = `${unitId}:${warehouseId}:${expiryBarcode ?? ''}`;
      const first = firsts.get(key) ?? null;
      firsts.delete(key);
      return first;
    };
    await tx.insert(salesOrderLines).values(
      converted.map((line, index) => ({
        orderId,
        lineNo: index + 1,
        productId: line.productId,
        productUnitId: line.unitId,
        expiryBarcode: lines[index]?.expiryBarcode ?? null,
        qty: lines[index]?.qty ?? line.qtyBase,
        originalQty: original(
          line.unitId,
          homes.get(line.productId) ?? 0,
          lines[index]?.qty ?? line.qtyBase,
          lines[index]?.expiryBarcode ?? null,
        ),
        factorSnapshot: line.factorSnapshot,
        qtyBase: line.qtyBase,
        warehouseId: homes.get(line.productId) ?? 0,
      })),
    );
  }

  /**
   * Every product active, complete and with a home warehouse (ADR-0055 #3); returns the homes.
   * The first product that fails names its line.
   */
  private async assertOrderable(
    tx: Tx,
    productIds: readonly number[],
  ): Promise<Map<number, number>> {
    const products = new Map(
      (await this.catalog.getMany(productIds, tx)).map((product) => [product.id, product]),
    );
    const homes = await this.locations.homeOf(productIds, tx);
    for (const [index, productId] of productIds.entries()) {
      const product = products.get(productId);
      if (!product) throw notFound('product', productId);
      if (!sellable(product)) {
        throw new AppError(
          'PRODUCT_NOT_SELLABLE',
          `${product.sku} cannot be sold`,
          { sku: product.sku },
          [{ path: `lines.${index}`, constraint: 'sellable', message: product.sku }],
        );
      }
      if (!homes.has(productId)) {
        throw new AppError(
          'PRODUCT_NO_HOME',
          `${product.sku} has no home warehouse`,
          { sku: product.sku },
          [{ path: `lines.${index}`, constraint: 'home', message: product.sku }],
        );
      }
    }
    return homes;
  }

  private async event(
    tx: Tx,
    actor: AuditActor,
    orderId: number,
    fromStatus: OrderStatus | null,
    toStatus: OrderStatus,
    reason: string | null,
  ): Promise<void> {
    await tx.insert(orderStatusEvents).values({
      orderId,
      fromStatus,
      toStatus,
      reason,
      actorId: actorUserId(actor),
      actorLabel:
        actor.kind === 'SYSTEM'
          ? actor.label
          : actor.kind === 'CUSTOMER'
            ? CUSTOMER_APP_LABEL
            : actor.kind === 'PHONE_LINE'
              ? PHONE_AI_LABEL
              : null,
    });
  }
}

const sellable = (product: ProductSummary): boolean =>
  product.status === 'ACTIVE' && product.saleReadyAt !== null;

/** The caller's EDIT right on the order's stage (or `sales.orders.manage` off any pipeline). */
function assertCanEdit(access: Access, order: OrderRow): void {
  if (access.canEdit(order)) return;
  throw new AppError(
    'FORBIDDEN',
    'the stage does not let this role edit orders',
    order.stageId === null ? { permission: 'sales.orders.manage' } : { stageId: order.stageId },
  );
}

/** The warehouses whose lines an edit changes: their products, units or quantities differ. */
function changedWarehouses(
  before: readonly LineRow[],
  after: readonly {
    warehouseId: number;
    productUnitId: number;
    qty: Decimal;
    expiryBarcode?: string | null;
  }[],
): Set<number> {
  const keys = (
    rows: readonly {
      warehouseId: number;
      productUnitId: number;
      qty: Decimal;
      expiryBarcode?: string | null;
    }[],
  ) => {
    const byWarehouse = new Map<number, string[]>();
    for (const row of rows) {
      byWarehouse.set(row.warehouseId, [
        ...(byWarehouse.get(row.warehouseId) ?? []),
        `${row.productUnitId}:${row.qty.toFixed()}:${row.expiryBarcode ?? ''}`,
      ]);
    }
    return new Map([...byWarehouse].map(([id, list]) => [id, list.sort().join('|')]));
  };
  const was = keys(before);
  const will = keys(after);
  const changed = new Set<number>();
  for (const id of new Set([...was.keys(), ...will.keys()])) {
    if (was.get(id) !== will.get(id)) changed.add(id);
  }
  return changed;
}

function stateError(order: OrderRow, expected: string): AppError {
  return new AppError('ORDER_STATE_INVALID', `the order is ${order.status}`, {
    status: order.status,
    expected,
  });
}

/** A frozen price part as an excluded line keeps it (ADR-0175 #2): decimals as strings. */
interface FrozenPart {
  productUnitId: number;
  uomName: string;
  basis: (typeof salesOrderLineParts.$inferSelect)['basis'];
  qty: string;
  factorSnapshot: string;
  qtyBase: string;
  listPrice: string;
  unitPrice: string;
  subtotal: string;
  discountAmount: string;
  total: string;
  applied: unknown;
}

/** The free base units an N+M gave a quoted line (ADR-0217); null when none. */
function freeQtyBaseOf(quoted: QuotedLine | undefined): Decimal | null {
  const free = quoted?.bonus?.freeQtyBase;
  return free?.gt(0) ? free : null;
}

function frozenPart(part: typeof salesOrderLineParts.$inferSelect): FrozenPart {
  return {
    productUnitId: part.productUnitId,
    uomName: part.uomName,
    basis: part.basis,
    qty: part.qty.toFixed(),
    factorSnapshot: part.factorSnapshot.toFixed(),
    qtyBase: part.qtyBase.toFixed(),
    listPrice: part.listPrice.toFixed(),
    unitPrice: part.unitPrice.toFixed(),
    subtotal: part.subtotal.toFixed(),
    discountAmount: part.discountAmount.toFixed(),
    total: part.total.toFixed(),
    applied: part.applied,
  };
}

function partRow(
  lineId: number,
  partNo: number,
  part: FrozenPart,
): typeof salesOrderLineParts.$inferInsert {
  return {
    lineId,
    partNo,
    productUnitId: part.productUnitId,
    uomName: part.uomName,
    basis: part.basis,
    qty: new Decimal(part.qty),
    factorSnapshot: new Decimal(part.factorSnapshot),
    qtyBase: new Decimal(part.qtyBase),
    listPrice: new Decimal(part.listPrice),
    unitPrice: new Decimal(part.unitPrice),
    subtotal: new Decimal(part.subtotal),
    discountAmount: new Decimal(part.discountAmount),
    total: new Decimal(part.total),
    applied: part.applied,
  };
}

/** ADR-0185/0302: a SALE stage that issues a VAT receipt. */
function isEbarimtStage(stage: { action: string; ebarimt: boolean }): boolean {
  return stage.action === 'SALE' && stage.ebarimt;
}

/** ADR-0302: the receipt's buyer the stage asks for, with the organisation found at the move. */
function buyerFor(
  stage: { ebarimt: boolean; ebarimtBuyer: string },
  found: MoveInput['ebarimtBuyer'],
): SaleEbarimtBuyer | null {
  if (!stage.ebarimt) return null;
  if (stage.ebarimtBuyer === 'CITIZEN') return { kind: 'CITIZEN' };
  if (stage.ebarimtBuyer === 'ORGANIZATION' && found) {
    return { kind: 'ORGANIZATION', tin: found.tin, name: found.name };
  }
  return null;
}

/** Whether `stageId` stands before `currentId` among the pipeline's stages (board order). */
function isEarlierStage(
  stages: readonly { id: number; position: number }[],
  stageId: number,
  currentId: number,
): boolean {
  const target = stages.find((entry) => entry.id === stageId);
  const current = stages.find((entry) => entry.id === currentId);
  return target !== undefined && current !== undefined && target.position < current.position;
}
