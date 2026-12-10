import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { type PoSupplierStatus } from '@tugeel/shared/procurement';
import { addDays, businessDate } from '@tugeel/shared/time';
import { and, asc, eq, inArray, isNotNull, isNull, lt } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { CatalogService } from '../../catalog';
import type { AuthContext } from '../../identity';
import { StockQueryService } from '../../inventory';
import { SuppliersService } from '../../partners';
import { purchaseOrders, purchaseOrderSuppliers } from '../schema';
import { businessMonth, PurchasePlansService } from './purchase-plans.service';
import {
  attentionDaysOf,
  byAttention,
  dailyOf,
  ON_THE_WAY_STATUSES,
  type ReorderCell,
  ReorderControlService,
  type ReorderStatus,
  reorderFigures,
  reorderNeed,
  type ReorderWindow,
  type SalesRate,
} from './reorder-control.service';
import { type SupplierLead } from './supplier-lead-times.service';
import { PRICES } from './support';

/**
 * «Борлуулалт огцом өссөн» (ADR-0260, owner 2026-11-30): the last `ALERT_SURGE_DAYS` days' sales at
 * least `ALERT_SURGE_FACTOR` times the usual week (the window's daily average over the days the
 * product could be sold × 7, ADR-0266) …
 *
 * A product with no sales in those three months is never a surge (owner 2026-11-30): 2 × 0 would
 * flag any new product as soon as it sells the floor.
 */
export const ALERT_SURGE_FACTOR = 2;
/** … over the last this many days, today included … */
export const ALERT_SURGE_DAYS = 7;
/** … and at least this many base units, so slow movers never trigger it. */
export const ALERT_SURGE_FLOOR = 5;
/** «Хэт их нөөц»: more than this many days of cover, with sales in the window. */
export const ALERT_OVERSTOCK_DAYS = 90;
/** The items one alert line answers at most (its count is always whole). */
export const ALERT_ITEMS = 200;
/**
 * The menu's badge and the list's alert filter may reuse alerts this old (one process); the panel
 * itself always computes them afresh.
 */
export const ALERTS_TTL_MS = 30_000;

export const REORDER_ALERT_KINDS = [
  'MIN',
  'OUT',
  'LATE',
  'SURGE',
  'OVERSTOCK',
  'TRANSFER',
  'NO_SUPPLIER',
  'PLAN',
] as const;
export type ReorderAlertKind = (typeof REORDER_ALERT_KINDS)[number];
/** The alerts whose line filters the window to its products. */
export const PRODUCT_ALERT_KINDS = [
  'MIN',
  'OUT',
  'SURGE',
  'OVERSTOCK',
  'TRANSFER',
  'NO_SUPPLIER',
] as const;
export type ProductAlertKind = (typeof PRODUCT_ALERT_KINDS)[number];

/** A product of an alert line, with its figures over every location. */
export interface AlertProduct {
  productId: number;
  sku: string;
  name: string;
  baseUnitName: string;
  mainSupplierName: string | null;
  available: Decimal;
  monthlySales: Decimal;
  daysLeft: Decimal | null;
}

/** «Борлуулалт огцом өссөн»: the last days' sales beside the usual week. */
export interface AlertSurge extends AlertProduct {
  lastDays: Decimal;
  usualDays: Decimal;
}

/**
 * «Шилжүүлэх боломжтой»: a supermarket location out or running low while a wholesale location
 * has the product free; `qty` is what a transfer request would ask for, base units.
 */
export interface AlertTransfer {
  productId: number;
  sku: string;
  name: string;
  baseUnitId: number;
  baseUnitName: string;
  storeId: number;
  storeName: string;
  storeStatus: Exclude<ReorderStatus, 'OK'>;
  storeAvailable: Decimal;
  sourceId: number;
  sourceName: string;
  sourceAvailable: Decimal;
  qty: Decimal;
}

/** «Хоцорсон хүргэлт»: a supplier of an open order past its expected delivery. */
export interface AlertLate {
  orderId: number;
  orderNumber: string;
  supplierId: number;
  supplierName: string;
  status: PoSupplierStatus;
  expectedAt: Date;
}

/** «Төлөвлөгөө хэтэрсэн»: a supplier whose month is over its plan (price readers only). */
export interface AlertPlan {
  supplierId: number;
  supplierName: string;
  plan: Decimal;
  total: Decimal;
  totalPct: Decimal | null;
}

export interface ReorderAlerts {
  counts: Record<ReorderAlertKind, number>;
  /** «Доод үлдэгдэлд хүрсэн» (ADR-0330): the home warehouse at its own minimum. */
  atMin: AlertProduct[];
  /**
   * The menu's badge: Σ of the counts the viewer sees, TRANSFER only with
   * `inventory.transfers.manage` (the line is still shown, for information).
   */
  total: number;
  out: AlertProduct[];
  late: AlertLate[];
  surge: AlertSurge[];
  overstock: AlertProduct[];
  transfers: AlertTransfer[];
  /** «Нийлүүлэгчгүй бараа»: out or running low without a main supplier (ADR-0266). */
  noSupplier: AlertProduct[];
  /** Null without `procurement.prices.read`: the money alert is not shown. */
  plan: AlertPlan[] | null;
  computedAt: Date;
}

/** Every alert but the plan's, as one window computed them. */
interface Core {
  /** Every product of each product line (TRANSFER: its products; `transfers` has one per store). */
  ids: Record<ProductAlertKind, number[]>;
  atMin: AlertProduct[];
  out: AlertProduct[];
  late: AlertLate[];
  surge: AlertSurge[];
  overstock: AlertProduct[];
  transfers: AlertTransfer[];
  noSupplier: AlertProduct[];
  computedAt: Date;
}

const ZERO = new Decimal(0);

/**
 * The right «Шилжүүлэг үүсгэх» needs (inventory's transfers): without it «Шилжүүлэх боломжтой» is
 * shown for information but never counted in the badge (ADR-0260).
 */
const TRANSFERS = 'inventory.transfers.manage';

/**
 * The window's alerts (ADR-0260, smart ordering phase 4): computed live from the same data as
 * «Захиалах барааны хяналт» over every location — nothing is stored. Sold out, late deliveries,
 * a sudden rise of sales, too much stock, a supermarket short of what a wholesale location has
 * free, and, for price readers, the suppliers over their monthly plan. The panel computes them
 * afresh; the menu's badge and the list's alert filter may reuse an answer up to `ALERTS_TTL_MS`
 * old in this process.
 */
@Injectable()
export class ReorderAlertsService {
  /** One answer per category for every viewer: the viewer's rights are applied after reading it. */
  private cache = new Map<string, { at: number; core: Core }>();
  /** The computation under way per key, which a caller that may reuse an answer joins. */
  private running = new Map<string, { generation: number; core: Promise<Core> }>();
  private planCache: { at: number; month: string; rows: AlertPlan[] } | null = null;
  /**
   * Raised by `forget()`: a computation that started before it may answer its own caller but never
   * stores what it read, so a decision made meanwhile is not hidden for the TTL.
   */
  private generation = 0;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly reorder: ReorderControlService,
    private readonly catalog: CatalogService,
    private readonly suppliers: SuppliersService,
    private readonly stock: StockQueryService,
    private readonly plans: PurchasePlansService,
  ) {}

  /** Every alert the viewer may see; `maxAgeMs`: an answer that old may be reused. */
  async alerts(
    ctx: AuthContext,
    options: { categoryId?: number; maxAgeMs?: number } = {},
    now: Date = new Date(),
  ): Promise<ReorderAlerts> {
    const core = await this.core(options.categoryId, options.maxAgeMs, now);
    const plan = ctx.permissions.has(PRICES)
      ? await this.overPlan(ctx, options.maxAgeMs, now)
      : null;
    const counts: Record<ReorderAlertKind, number> = {
      MIN: core.ids.MIN.length,
      OUT: core.ids.OUT.length,
      LATE: core.late.length,
      SURGE: core.ids.SURGE.length,
      OVERSTOCK: core.ids.OVERSTOCK.length,
      TRANSFER: core.ids.TRANSFER.length,
      NO_SUPPLIER: core.ids.NO_SUPPLIER.length,
      PLAN: plan?.length ?? 0,
    };
    // «Шилжүүлэх боломжтой» is shown to every reader, counted only for who may make the transfer.
    const counted = REORDER_ALERT_KINDS.filter(
      (kind) => kind !== 'TRANSFER' || ctx.permissions.has(TRANSFERS),
    );
    return {
      counts,
      total: counted.reduce((sum, kind) => sum + counts[kind], 0),
      atMin: core.atMin,
      out: core.out,
      late: core.late,
      surge: core.surge,
      overstock: core.overstock,
      transfers: core.transfers,
      noSupplier: core.noSupplier,
      plan,
      computedAt: core.computedAt,
    };
  }

  /** The menu's badge: the alerts' total, reusing an answer up to `ALERTS_TTL_MS` old. */
  async count(ctx: AuthContext, now: Date = new Date()): Promise<number> {
    return (await this.alerts(ctx, { maxAgeMs: ALERTS_TTL_MS }, now)).total;
  }

  /** The products of one alert line, for the window's filter (an answer up to the TTL old). */
  async productIdsOf(
    kind: ProductAlertKind,
    options: { categoryId?: number } = {},
    now: Date = new Date(),
  ): Promise<Set<number>> {
    return new Set((await this.core(options.categoryId, ALERTS_TTL_MS, now)).ids[kind]);
  }

  /** A decision or an order changed what the alerts read: the next answer is computed afresh. */
  forget(): void {
    this.generation += 1;
    this.cache.clear();
    this.planCache = null;
  }

  // -------------------------------------------------------------------------------------------

  private async core(
    categoryId: number | undefined,
    maxAgeMs: number | undefined,
    now: Date,
  ): Promise<Core> {
    const key = categoryId === undefined ? 'all' : `category:${categoryId}`;
    const cached = this.cache.get(key);
    if (cached && maxAgeMs !== undefined && Date.now() - cached.at < maxAgeMs) return cached.core;
    // One computation at a time per key (2026-12-11): the badge of every open tab asks within the
    // same moments, and each read of the whole window takes about two seconds of this process; a
    // caller that may reuse an answer waits for the one already running instead of starting another.
    const running = this.running.get(key);
    if (running && maxAgeMs !== undefined && running.generation === this.generation) {
      return running.core;
    }
    const generation = this.generation;
    const core = this.compute(categoryId, now);
    const entry = { generation, core };
    this.running.set(key, entry);
    try {
      const result = await core;
      if (generation === this.generation) this.cache.set(key, { at: Date.now(), core: result });
      return result;
    } finally {
      if (this.running.get(key) === entry) this.running.delete(key);
    }
  }

  private async compute(categoryId: number | undefined, now: Date): Promise<Core> {
    const window = await this.reorder.window(categoryId === undefined ? {} : { categoryId }, now);
    const rows = [...window.rows].sort(byAttention(window.order));
    const rowOf = new Map(rows.map((row) => [row.productId, row]));

    // «Дууссан бараа»: out over every location, not left this time on an open order and not
    // already on its way (ADR-0266: «Хоцорсон хүргэлт» tells of a late one).
    const outIds = rows
      .filter((row) => row.figures.status === 'OUT' && !row.held && !row.figures.onTheWay.gt(0))
      .map((row) => row.productId);

    // «Доод үлдэгдэлд хүрсэн» (ADR-0330): the home warehouse at or below its own minimum with what
    // is on the way, not left this time on an open order; an order enough to lift it removes it.
    const minIds = rows.filter((row) => row.atHomeMin && !row.held).map((row) => row.productId);

    // «Нийлүүлэгчгүй бараа»: out or running low with no main supplier to order it from.
    const noSupplierIds = rows
      .filter((row) => row.figures.status !== 'OK' && !row.held && !window.mains.has(row.productId))
      .map((row) => row.productId);

    // «Хэт их нөөц»: more than 90 days of cover at the forecast sales, with sales in the window.
    const coverOf = (row: { figures: { available: Decimal }; sales: Decimal; rate: SalesRate }) => {
      const daily = dailyOf(row.sales, row.rate);
      return daily.gt(0) ? row.figures.available.div(daily) : null;
    };
    const overIds = rows
      .filter((row) => coverOf(row)?.gt(ALERT_OVERSTOCK_DAYS) ?? false)
      .sort((a, b) => (coverOf(b) ?? ZERO).comparedTo(coverOf(a) ?? ZERO))
      .map((row) => row.productId);

    // «Борлуулалт огцом өссөн»: the last days against the usual week.
    const lastDays = await this.lastDaysSales(window, now);
    const surgeRows: { productId: number; last: Decimal; usual: Decimal }[] = [];
    for (const row of rows) {
      // No sales in the window: nothing to compare with, never a surge.
      if (!row.sales.gt(0) || !row.rate.days.gt(0)) continue;
      const last = lastDays.get(row.productId) ?? ZERO;
      if (last.lt(ALERT_SURGE_FLOOR)) continue;
      const usual = row.sales.times(ALERT_SURGE_DAYS).div(row.rate.days);
      if (last.gte(usual.times(ALERT_SURGE_FACTOR))) {
        surgeRows.push({ productId: row.productId, last, usual });
      }
    }
    surgeRows.sort((a, b) => b.last.minus(b.usual).comparedTo(a.last.minus(a.usual)));

    // «Шилжүүлэх боломжтой»: a store out or running low, a wholesale location with it free.
    const stores = window.scope.filter((location) => location.kind === 'STORE');
    const wholesale = window.scope.filter((location) => location.kind === 'WHOLESALE');
    const nameOf = new Map(window.scope.map((location) => [location.id, location.name]));
    const moves: Omit<AlertTransfer, 'sku' | 'name' | 'baseUnitId' | 'baseUnitName'>[] = [];
    for (const row of rows) {
      const byWarehouse = window.cells.get(row.productId);
      if (!byWarehouse) continue;
      const lead = window.leadOf(row.productId);
      let source: { id: number; cell: ReorderCell } | null = null;
      for (const location of wholesale) {
        const cell = byWarehouse.get(location.id);
        if (cell && cell.available.gt(0) && (!source || cell.available.gt(source.cell.available))) {
          source = { id: location.id, cell };
        }
      }
      if (!source) continue;
      for (const store of stores) {
        const cell = byWarehouse.get(store.id);
        if (!cell?.present) continue;
        const figures = reorderFigures(cell, row.rate, attentionDaysOf(lead));
        if (figures.status === 'OK') continue;
        moves.push({
          productId: row.productId,
          storeId: store.id,
          storeName: nameOf.get(store.id) ?? String(store.id),
          storeStatus: figures.status,
          storeAvailable: cell.available,
          sourceId: source.id,
          sourceName: nameOf.get(source.id) ?? String(source.id),
          sourceAvailable: source.cell.available,
          qty: storeAsk(cell, source.cell.available, row.rate, lead),
        });
      }
    }
    moves.sort((a, b) => (a.storeStatus === b.storeStatus ? 0 : a.storeStatus === 'OUT' ? -1 : 1));
    const transferIds = [...new Set(moves.map((move) => move.productId))];

    // Only the shown items are described.
    const shownMin = minIds.slice(0, ALERT_ITEMS);
    const shownOut = outIds.slice(0, ALERT_ITEMS);
    const shownOver = overIds.slice(0, ALERT_ITEMS);
    const shownSurge = surgeRows.slice(0, ALERT_ITEMS);
    const shownMoves = moves.slice(0, ALERT_ITEMS);
    const shownNoSupplier = noSupplierIds.slice(0, ALERT_ITEMS);
    const described = [
      ...new Set([
        ...shownMin,
        ...shownOut,
        ...shownNoSupplier,
        ...shownOver,
        ...shownSurge.map((row) => row.productId),
        ...shownMoves.map((move) => move.productId),
      ]),
    ];
    const products = new Map(
      (await this.catalog.getMany(described)).map((product) => [product.id, product]),
    );
    const mainIds = [
      ...new Set(
        described.flatMap((id) => (window.mains.has(id) ? [window.mains.get(id) ?? 0] : [])),
      ),
    ];
    const late = await this.late(now);
    const supplierNames = new Map(
      (
        await this.suppliers.getMany([
          ...new Set([...mainIds, ...late.map((row) => row.supplierId)]),
        ])
      ).map((row) => [row.id, row.name]),
    );
    const describe = (productId: number): AlertProduct[] => {
      const product = products.get(productId);
      const row = rowOf.get(productId);
      if (!product || !row) return [];
      const mainId = window.mains.get(productId);
      return [
        {
          productId,
          sku: product.sku,
          name: product.name,
          baseUnitName: product.baseUnit.uomName,
          mainSupplierName: mainId === undefined ? null : (supplierNames.get(mainId) ?? null),
          available: row.figures.available,
          monthlySales: row.figures.monthlySales,
          daysLeft: row.figures.daysLeft,
        },
      ];
    };
    return {
      ids: {
        MIN: minIds,
        OUT: outIds,
        SURGE: surgeRows.map((row) => row.productId),
        OVERSTOCK: overIds,
        TRANSFER: transferIds,
        NO_SUPPLIER: noSupplierIds,
      },
      atMin: shownMin.flatMap(describe),
      out: shownOut.flatMap(describe),
      noSupplier: shownNoSupplier.flatMap(describe),
      overstock: shownOver.flatMap(describe),
      surge: shownSurge.flatMap((row) =>
        describe(row.productId).map((product) => ({
          ...product,
          lastDays: row.last,
          usualDays: row.usual.toDecimalPlaces(3),
        })),
      ),
      transfers: shownMoves.flatMap((move) => {
        const product = products.get(move.productId);
        return product
          ? [
              {
                ...move,
                sku: product.sku,
                name: product.name,
                baseUnitId: product.baseUnit.id,
                baseUnitName: product.baseUnit.uomName,
              },
            ]
          : [];
      }),
      late: late.map((row) => ({
        ...row,
        supplierName: supplierNames.get(row.supplierId) ?? String(row.supplierId),
      })),
      computedAt: now,
    };
  }

  /**
   * Each product's sales over the last `ALERT_SURGE_DAYS` business days, today included, over
   * every location of the window, the transfers between them taken out (as the window's sales).
   */
  private async lastDaysSales(window: ReorderWindow, now: Date): Promise<Map<number, Decimal>> {
    const result = new Map<number, Decimal>();
    const ids = window.rows.map((row) => row.productId);
    if (ids.length === 0) return result;
    const counted = new Set(window.scope.map((location) => location.id));
    const to = businessDate(now);
    const from = addDays(to, -(ALERT_SURGE_DAYS - 1));
    for (let at = 0; at < ids.length; at += SLICE) {
      const outflow = await this.stock.outflowWithTransfersOf(ids.slice(at, at + SLICE), from, to);
      for (const [productId, byWarehouse] of outflow) {
        let total = ZERO;
        for (const [warehouseId, flow] of byWarehouse) {
          if (!counted.has(warehouseId)) continue;
          total = total.plus(flow.total);
          for (const [storeId, qty] of flow.toStores) {
            if (counted.has(storeId)) total = total.minus(qty);
          }
        }
        if (total.gt(0)) result.set(productId, total);
      }
    }
    return result;
  }

  /**
   * «Хоцорсон хүргэлт»: order suppliers before «Ирсэн» whose expected delivery has passed, orders
   * not archived, the latest first. One statement over this module's tables.
   */
  private async late(now: Date): Promise<Omit<AlertLate, 'supplierName'>[]> {
    const rows = await this.db
      .select({
        orderId: purchaseOrders.id,
        orderNumber: purchaseOrders.number,
        supplierId: purchaseOrderSuppliers.supplierId,
        status: purchaseOrderSuppliers.status,
        expectedAt: purchaseOrderSuppliers.expectedDeliveryAt,
      })
      .from(purchaseOrderSuppliers)
      .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderSuppliers.orderId))
      .where(
        and(
          inArray(purchaseOrderSuppliers.status, [...ON_THE_WAY_STATUSES]),
          isNull(purchaseOrders.archivedAt),
          isNotNull(purchaseOrderSuppliers.expectedDeliveryAt),
          lt(purchaseOrderSuppliers.expectedDeliveryAt, now),
        ),
      )
      .orderBy(asc(purchaseOrderSuppliers.expectedDeliveryAt), asc(purchaseOrders.id));
    return rows.flatMap((row) =>
      row.expectedAt === null ? [] : [{ ...row, expectedAt: row.expectedAt }],
    );
  }

  /** «Төлөвлөгөө хэтэрсэн»: this month's suppliers whose received + ordered exceed the plan. */
  private async overPlan(
    ctx: AuthContext,
    maxAgeMs: number | undefined,
    now: Date,
  ): Promise<AlertPlan[]> {
    const month = businessMonth(now);
    const cached = this.planCache;
    if (
      cached &&
      cached.month === month &&
      maxAgeMs !== undefined &&
      Date.now() - cached.at < maxAgeMs
    ) {
      return cached.rows;
    }
    const generation = this.generation;
    const rows = (await this.plans.month(ctx, month)).rows.flatMap((row): AlertPlan[] =>
      row.plan !== null && row.total.gt(row.plan)
        ? [
            {
              supplierId: row.supplierId,
              supplierName: row.supplierName,
              plan: row.plan,
              total: row.total,
              totalPct: row.totalPct,
            },
          ]
        : [],
    );
    if (generation === this.generation) this.planCache = { at: Date.now(), month, rows };
    return rows;
  }
}

/** Lookups by product id go in slices this long (bound parameters). */
const SLICE = 5_000;

/**
 * What a supermarket location would ask a wholesale location for (ADR-0260, ADR-0266), base units:
 * the window's suggestion rule on the store's own figures — its forecast sales of the target days,
 * at least its minimum, its maximum only without sales — less what it has free; at least 1;
 * rounded up and never more than the source has free. The request is a draft, changed before it
 * is sent.
 */
export function storeAsk(
  cell: Pick<ReorderCell, 'available' | 'minQty' | 'maxQty' | 'sales'>,
  sourceFree: Decimal,
  rate: SalesRate,
  lead: SupplierLead,
): Decimal {
  const need = reorderNeed({
    available: cell.available,
    onTheWay: ZERO,
    sales: cell.sales,
    maxQty: cell.maxQty,
    minQty: cell.minQty,
    rate,
    lead,
  }).need;
  const wanted = Decimal.max(need.ceil(), new Decimal(1));
  return Decimal.min(wanted, sourceFree);
}
