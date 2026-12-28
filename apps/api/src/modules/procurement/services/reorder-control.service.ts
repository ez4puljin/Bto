import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { type PoSupplierStatus } from '@tugeel/shared/procurement';
import { addDays, businessDate } from '@tugeel/shared/time';
import { and, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { invalid } from '../../../common/errors/app-error';
import { decodeCursor, encodeCursor } from '../../../common/pagination/page';
import { CatalogService, ProductQueryService, UnitConversionService } from '../../catalog';
import { OrgService } from '../../identity';
import { ProductLocationsService, StockQueryService } from '../../inventory';
import { ProductSuppliersService, SuppliersService } from '../../partners';
import {
  DEFAULT_CYCLE_DAYS,
  DEFAULT_LEAD,
  DEFAULT_LEAD_DAYS,
  DEFAULT_SAFETY_DAYS,
  type SupplierLead,
  SupplierLeadTimesService,
} from './supplier-lead-times.service';
import {
  productNeverOrder,
  purchaseOrderLines,
  purchaseOrders,
  purchaseOrderSkips,
  purchaseOrderSuppliers,
} from '../schema';

/**
 * The owner's numbers (ADR-0257, ADR-0258), since ADR-0259 and ADR-0266 only the defaults of a
 * supplier without history: each main supplier's delivery days, the days between its orders and
 * its safety days are learned from its own orders (`SupplierLeadTimesService`).
 */
export const REORDER_LEAD_DAYS = DEFAULT_LEAD_DAYS;
/** The days until the next order of the same supplier (default). */
export const REORDER_CYCLE_DAYS = DEFAULT_CYCLE_DAYS;
/** Safety stock, days (default). */
export const REORDER_SAFETY_DAYS = DEFAULT_SAFETY_DAYS;
/**
 * Days of cover below which a product is «Дуусаж буй» (ADR-0257): the delivery plus the safety
 * stock; 12 with the defaults (ADR-0266: the main supplier's own lead + its own safety).
 */
export const REORDER_ATTENTION_DAYS = REORDER_LEAD_DAYS + REORDER_SAFETY_DAYS;
/**
 * The days of sales an order should bring the company up to (ADR-0258): the delivery, the days to
 * the next order and the safety stock — 27 with the defaults (ADR-0266: the supplier's own).
 */
export const REORDER_TARGET_DAYS = REORDER_LEAD_DAYS + REORDER_CYCLE_DAYS + REORDER_SAFETY_DAYS;

/** «Дуусаж буй» below this many days of cover for a supplier (ADR-0259, ADR-0266). */
export function attentionDaysOf(lead: Pick<SupplierLead, 'days' | 'safetyDays'>): number {
  return lead.days + lead.safetyDays;
}

/** The days of sales an order brings the stock up to for a supplier (ADR-0259, ADR-0266). */
export function targetDaysOf(
  lead: Pick<SupplierLead, 'days' | 'cycleDays' | 'safetyDays'>,
): number {
  return lead.days + lead.cycleDays + lead.safetyDays;
}
/** The sales window: the last 90 days up to yesterday, moving every day (ADR-0266). */
export const REORDER_SALES_DAYS = 90;
/** The recent part of it, weighed apart for the trend (ADR-0266). */
export const REORDER_RECENT_DAYS = 28;
/** The sales are divided by the days the product could be sold, never by fewer than these. */
export const REORDER_MIN_STOCKED_DAYS = 14;
/** The recent weeks count for the trend only with this many days in stock. */
export const REORDER_RECENT_MIN_DAYS = 7;
/** The recent weeks' share of the daily rate (the rest is the whole window's). */
export const REORDER_RECENT_WEIGHT = new Decimal('0.5');
/** Last year's next days compared with last year's window: the season (ADR-0266). */
export const REORDER_SEASON_AHEAD_DAYS = 30;
/** Last year's window must have sold this many base units for a season to be read. */
export const REORDER_SEASON_MIN_SALES = 10;
/** The trend and the season each stay within these factors. */
export const REORDER_FACTOR_MIN = new Decimal('0.5');
export const REORDER_FACTOR_MAX = new Decimal(3);
/** A forecast month, days (the column «Сарын борлуулалт»). */
const MONTH_DAYS = 30;
/** One page of the window. */
export const REORDER_PAGE = 100;
/** Every active product at most (the catalog holds about 20,000). */
const PRODUCT_CAP = 100_000;
/** Lookups by product id go in slices this long (bound parameters). */
const SLICE = 5_000;
/** The window's sales and rates change slowly: kept this long in memory per day. */
const SALES_TTL_MS = 5 * 60_000;

/** The order-supplier statuses whose goods are on the way (ADR-0257). */
export const ON_THE_WAY_STATUSES: readonly PoSupplierStatus[] = [
  'PREPARING',
  'SENT',
  'SHIPPING',
  'IN_TRANSIT',
];
/** From these on the supplier's shipped quantity, where typed, replaces the ordered one. */
const SHIPPED_STATUSES: readonly PoSupplierStatus[] = ['SHIPPING', 'IN_TRANSIT'];
/** «Энэ удаа захиалахгүй» stands while its supplier is before this status (ADR-0258). */
const SKIP_ENDS_AT: PoSupplierStatus = 'RECEIVED';

/** The location kinds the window counts. */
const LOCATION_KINDS = ['WHOLESALE', 'STORE'] as const;

export type ReorderStatus = 'OUT' | 'LOW' | 'OK';
/** ATTENTION = OUT and LOW together, the window's default. */
export type ReorderStatusFilter = 'ATTENTION' | 'ALL' | ReorderStatus;

export interface ReorderQuery {
  /** One location; absent: every location of the scope. */
  warehouseId?: number;
  /** The supermarket's locations only (kind STORE). */
  storesOnly?: boolean;
  status?: ReorderStatusFilter;
  /** Products whose main supplier this is. */
  supplierId?: number;
  /** Products in this category or under it. */
  categoryId?: number;
  q?: string;
  /** Only these products (an alert line of the window, ADR-0260). */
  productIds?: ReadonlySet<number>;
  cursor?: string;
  limit?: number;
}

export interface ReorderLocation {
  id: number;
  code: string;
  name: string;
  kind: 'WHOLESALE' | 'STORE';
}

/** A product's figures over a scope (or one location), base units. */
export interface ReorderFigures {
  onHand: Decimal;
  reserved: Decimal;
  /** Σ per location of sellable − reserved, each never below 0. */
  available: Decimal;
  onTheWay: Decimal;
  /** Σ of the minimums set in the scope; null when none is set. */
  minQty: Decimal | null;
  /** The forecast daily sales × 30 (ADR-0266: days out of stock left out, trend and season). */
  monthlySales: Decimal;
  /** available ÷ the forecast daily sales, 1 decimal; null without sales. */
  daysLeft: Decimal | null;
  /** (available + on the way) ÷ the forecast daily sales, 1 decimal; null without sales. */
  daysWithIncoming: Decimal | null;
  status: ReorderStatus;
}

/**
 * How a product's daily sales are forecast (ADR-0266): its sales over the window ÷ `days` (the
 * days it could be sold, at least 14) × `factor` (the trend of the recent weeks × last year's
 * season).
 */
export interface SalesRate {
  days: Decimal;
  /** The days of the window it had stock or sold (before the floor). */
  stockedDays: number;
  /** The recent four weeks against the whole window: 1 = steady. */
  trend: Decimal;
  /** Last year's next 30 days against last year's window: 1 = none known. */
  season: Decimal;
  factor: Decimal;
}

/** A rate without history: the window's days, no trend, no season. */
export const PLAIN_RATE: SalesRate = {
  days: new Decimal(REORDER_SALES_DAYS),
  stockedDays: 0,
  trend: new Decimal(1),
  season: new Decimal(1),
  factor: new Decimal(1),
};

/** The forecast daily sales of `sales` over the window. */
export function dailyOf(sales: Decimal, rate: SalesRate): Decimal {
  return sales.gt(0) && rate.days.gt(0) ? sales.times(rate.factor).div(rate.days) : new Decimal(0);
}

function clampFactor(value: Decimal): Decimal {
  return Decimal.min(REORDER_FACTOR_MAX, Decimal.max(REORDER_FACTOR_MIN, value));
}

/**
 * A product's rate from its sales and stocked days over the window and the recent weeks, and
 * last year's window and next days (ADR-0266). Pure, for the tests.
 */
export function salesRateOf(input: {
  sales: Decimal;
  stockedDays: number;
  recentSales: Decimal;
  recentStockedDays: number;
  lastYearSales: Decimal;
  lastYearAhead: Decimal;
}): SalesRate {
  const days = new Decimal(
    Math.min(REORDER_SALES_DAYS, Math.max(REORDER_MIN_STOCKED_DAYS, input.stockedDays)),
  );
  let trend = new Decimal(1);
  if (input.sales.gt(0) && input.recentStockedDays >= REORDER_RECENT_MIN_DAYS) {
    const long = input.sales.div(days);
    const recent = Decimal.max(input.recentSales, 0).div(
      Math.max(REORDER_RECENT_MIN_DAYS, input.recentStockedDays),
    );
    const blended = recent
      .times(REORDER_RECENT_WEIGHT)
      .plus(long.times(new Decimal(1).minus(REORDER_RECENT_WEIGHT)));
    trend = clampFactor(blended.div(long)).toDecimalPlaces(3);
  }
  let season = new Decimal(1);
  if (input.lastYearSales.gte(REORDER_SEASON_MIN_SALES)) {
    const base = input.lastYearSales.div(REORDER_SALES_DAYS);
    const ahead = Decimal.max(input.lastYearAhead, 0).div(REORDER_SEASON_AHEAD_DAYS);
    season = clampFactor(ahead.div(base)).toDecimalPlaces(3);
  }
  return {
    days,
    stockedDays: input.stockedDays,
    trend,
    season,
    factor: trend.times(season).toDecimalPlaces(3),
  };
}

export interface ReorderLocationRow extends ReorderFigures {
  warehouseId: number;
}

/** The unit an order is suggested in: the default purchase unit, or the base unit (ADR-0258). */
export interface ReorderUnit {
  id: number;
  name: string;
  factor: Decimal;
}

/**
 * The suggested order over every location (ADR-0258): the target less what is available and on
 * the way, rounded up to whole units of `unit`; `qty` in that unit, `base` in base units.
 */
export interface ReorderSuggestion {
  /**
   * The stock to reach, base units: the forecast sales of the target days, at least the summed
   * minimum; the summed maximum only for a product without sales (ADR-0266).
   */
  target: Decimal;
  /** The days of sales the target is: the supplier's delivery + cycle + safety days. */
  targetDays: number;
  /** The sales need more than the summed maximum: the maximum is too low (ADR-0266). */
  overMax: boolean;
  qty: Decimal;
  base: Decimal;
  /** Null when nothing is suggested. */
  unit: ReorderUnit | null;
}

/** An open order where the buyer chose «Энэ удаа захиалахгүй» for the product (ADR-0258). */
export interface ReorderSkip {
  orderId: number;
  orderNumber: string;
  supplierId: number;
  reason: string;
}

/** What the suggestion reads of a product over every location of the window (ADR-0258). */
export interface CompanyFigures {
  available: Decimal;
  onTheWay: Decimal;
  /** Σ of the window's sales, transfers between the locations taken out. */
  sales: Decimal;
  /** Σ of the maximums set; null when none is set. */
  maxQty: Decimal | null;
  /** Σ of the minimums set; null when none is set. */
  minQty: Decimal | null;
  /** How the daily sales are forecast (ADR-0266). */
  rate: SalesRate;
  /** The main supplier's delivery, cycle and safety days (the defaults without one). */
  lead: SupplierLead;
  /** ADR-0330: the home warehouse's own levels and available stock (null levels: none set). */
  home?: { minQty: Decimal | null; maxQty: Decimal | null; available: Decimal };
}

/** How urgently a product is needed on the shelves now (ADR-0308). */
export interface StockUrgency {
  status: ReorderStatus;
  available: Decimal;
  /** The forecast daily sales, base units. */
  daily: Decimal;
  /** available ÷ daily, 1 decimal; null without sales. */
  daysLeft: Decimal | null;
}

/** `urgencyOf` for one product's company figures (ADR-0308). */
export function urgencyOfFigures(
  figures: Pick<CompanyFigures, 'available' | 'sales' | 'minQty' | 'rate' | 'lead'>,
): StockUrgency {
  const daily = figures.sales.gt(0) ? dailyOf(figures.sales, figures.rate) : ZERO;
  const daysLeft = daily.gt(0)
    ? figures.available.div(daily).toDecimalPlaces(1, Decimal.ROUND_DOWN)
    : null;
  const hasMin = figures.minQty !== null && figures.minQty.gt(0);
  let status: ReorderStatus = 'OK';
  if (figures.available.lte(0) && (daily.gt(0) || hasMin)) status = 'OUT';
  else if (
    (hasMin && figures.minQty !== null && figures.available.lt(figures.minQty)) ||
    (daysLeft !== null && daysLeft.lt(attentionDaysOf(figures.lead)))
  ) {
    status = 'LOW';
  }
  return { status, available: figures.available, daily: daily.toDecimalPlaces(3), daysLeft };
}

/** The earliest expected delivery of what is on the way (ADR-0259). */
export interface ReorderArrival {
  expectedAt: Date;
  /** Past it, the supplier still before «Ирсэн»: «Хоцорсон». */
  late: boolean;
}

export interface ReorderRow extends ReorderFigures {
  productId: number;
  sku: string;
  name: string;
  baseUnitName: string;
  homeWarehouseId: number | null;
  mainSupplierId: number | null;
  mainSupplierName: string | null;
  /** One line per location of the scope where the product has anything (scopes of several). */
  locations: ReorderLocationRow[];
  /** Over every location, whatever the scope (ADR-0258). */
  suggestion: ReorderSuggestion;
  /** The newest open order where it is not ordered this time; null: none. */
  skip: ReorderSkip | null;
  /** The main supplier's delivery, cycle and safety days and how many orders said so. */
  lead: SupplierLead;
  /** How the daily sales were forecast over every location (ADR-0266). */
  rate: SalesRate;
  /** The earliest expected delivery of the goods on the way; null when none is said. */
  arrival: ReorderArrival | null;
}

export interface ReorderPage {
  data: ReorderRow[];
  nextCursor: string | null;
  /** The rows the filters keep, the status included. */
  total: number;
  /**
   * The rows of each status under the other filters: the filter bar's counts. A product out or
   * running low that is not ordered this time on an open order counts in `skipped` instead.
   */
  counts: Record<ReorderStatus, number>;
  skipped: number;
  locations: ReorderLocation[];
  /** The sales window, business dates, both ends included: 90 days up to yesterday. */
  salesFrom: string;
  salesTo: string;
  salesDays: number;
  /** The recent weeks of the window, weighed for the trend. */
  recentFrom: string;
  attentionDays: number;
  targetDays: number;
  refreshedAt: Date;
}

/** The raw sums of one product in one location. */
export interface ReorderCell {
  onHand: Decimal;
  reserved: Decimal;
  available: Decimal;
  onTheWay: Decimal;
  minQty: Decimal | null;
  /** The maximum set here; null when none. */
  maxQty: Decimal | null;
  /** Σ over the sales window. */
  sales: Decimal;
  /** Of `sales`, what was shipped to each store (a transfer, not a customer's purchase). */
  toStores: Map<number, Decimal>;
  /** The product has a location row, stock, sales or goods on the way here. */
  present: boolean;
}

const ZERO = new Decimal(0);
const NOTHING: ReorderSuggestion = {
  target: ZERO,
  targetDays: REORDER_TARGET_DAYS,
  overMax: false,
  qty: ZERO,
  base: ZERO,
  unit: null,
};

/**
 * The sales window (ADR-0266): the last 90 days up to yesterday, business dates, both ends
 * included; its last four weeks; last year's same window and the 30 days after it.
 */
export function salesWindow(now: Date): {
  salesFrom: string;
  salesTo: string;
  salesDays: number;
  recentFrom: string;
  lastYearFrom: string;
  lastYearTo: string;
  lastYearAheadTo: string;
} {
  const salesTo = addDays(businessDate(now), -1);
  const lastYearTo = addDays(salesTo, -365);
  return {
    salesFrom: addDays(salesTo, -(REORDER_SALES_DAYS - 1)),
    salesTo,
    salesDays: REORDER_SALES_DAYS,
    recentFrom: addDays(salesTo, -(REORDER_RECENT_DAYS - 1)),
    lastYearFrom: addDays(lastYearTo, -(REORDER_SALES_DAYS - 1)),
    lastYearTo,
    lastYearAheadTo: addDays(lastYearTo, REORDER_SEASON_AHEAD_DAYS),
  };
}

/** A location's outflow over the window and, of it, the transfers to each store. */
interface Outflow {
  total: Decimal;
  toStores: Map<number, Decimal>;
}
const emptyCell = (): ReorderCell => ({
  onHand: ZERO,
  reserved: ZERO,
  available: ZERO,
  onTheWay: ZERO,
  minQty: null,
  maxQty: null,
  sales: ZERO,
  toStores: new Map(),
  present: false,
});

/**
 * ADR-0330: a location at or below its own minimum (above 0), counting what is on the way to it.
 */
export function homeMinReached(
  cell: Pick<ReorderCell, 'available' | 'onTheWay' | 'minQty'>,
): boolean {
  return (
    cell.minQty !== null && cell.minQty.gt(0) && cell.available.plus(cell.onTheWay).lte(cell.minQty)
  );
}

/**
 * ADR-0330: what a home warehouse at its minimum asks for at least, base units: its maximum (when
 * above the minimum), else twice the minimum, less what is available there and on the way; 0 when
 * the home is above its minimum or has none.
 */
export function homeMinFloor(figures: Pick<CompanyFigures, 'home' | 'onTheWay'>): Decimal {
  const home = figures.home;
  if (!home || home.minQty === null) return ZERO;
  const cell = { available: home.available, onTheWay: figures.onTheWay, minQty: home.minQty };
  if (!homeMinReached(cell)) return ZERO;
  const target =
    home.maxQty !== null && home.maxQty.gt(home.minQty) ? home.maxQty : home.minQty.times(2);
  return Decimal.max(target.minus(home.available).minus(figures.onTheWay), ZERO);
}

/**
 * The status rule of the reorder window (ADR-0257, ADR-0266), over one scope: «Дууссан» when
 * nothing is available and the product sold in the window or has a minimum; «Дуусаж буй» when
 * available plus on the way is below the minimum or lasts fewer days than `attentionDays` (the
 * main supplier's lead + safety); otherwise «Хэвийн». What is on the way counts, so an ordered
 * product leaves «Дуусаж буй» (it stays «Дууссан» until it arrives). Sales at or below zero count
 * as none.
 */
export function reorderFigures(
  cell: Pick<ReorderCell, 'onHand' | 'reserved' | 'available' | 'onTheWay' | 'minQty' | 'sales'>,
  rate: SalesRate = PLAIN_RATE,
  attentionDays: number = REORDER_ATTENTION_DAYS,
): ReorderFigures {
  const sold = cell.sales.gt(0);
  const hasMin = cell.minQty !== null && cell.minQty.gt(0);
  const daily = dailyOf(cell.sales, rate);
  const coming = cell.available.plus(cell.onTheWay);
  // Kept exact for the comparison and rounded for the screen.
  const cover = sold && daily.gt(0) ? cell.available.div(daily) : null;
  const coverComing = sold && daily.gt(0) ? coming.div(daily) : null;
  let status: ReorderStatus = 'OK';
  if (cell.available.lte(0) && (sold || hasMin)) status = 'OUT';
  else if (
    (hasMin && cell.minQty !== null && coming.lt(cell.minQty)) ||
    (coverComing !== null && coverComing.lt(attentionDays))
  ) {
    status = 'LOW';
  }
  return {
    onHand: cell.onHand,
    reserved: cell.reserved,
    available: cell.available,
    onTheWay: cell.onTheWay,
    minQty: cell.minQty,
    monthlySales: daily.times(MONTH_DAYS).toDecimalPlaces(3),
    daysLeft: cover === null ? null : cover.toDecimalPlaces(1, Decimal.ROUND_DOWN),
    daysWithIncoming:
      coverComing === null ? null : coverComing.toDecimalPlaces(1, Decimal.ROUND_DOWN),
    status,
  };
}

/**
 * The suggested quantity over every location (ADR-0258, ADR-0266), base units before rounding:
 * the target — the forecast daily sales × the target days (the main supplier's lead + cycle +
 * safety; 27 with the defaults), at least the summed minimum; the summed maximum only when the
 * product has no sales — less what is available and on the way, never below 0. `overMax`: the
 * sales need more than the maximum set.
 */
export function reorderNeed(
  figures: Pick<CompanyFigures, 'available' | 'onTheWay' | 'sales' | 'maxQty'> & {
    minQty?: Decimal | null;
    rate?: SalesRate;
    lead?: Pick<SupplierLead, 'days' | 'cycleDays' | 'safetyDays'>;
  },
): { target: Decimal; need: Decimal; targetDays: number; overMax: boolean } {
  const targetDays = targetDaysOf(figures.lead ?? DEFAULT_LEAD);
  const salesTarget = dailyOf(figures.sales, figures.rate ?? PLAIN_RATE).times(targetDays);
  const hasMax = figures.maxQty !== null && figures.maxQty.gt(0);
  let target = salesTarget.gt(0) ? salesTarget : hasMax && figures.maxQty ? figures.maxQty : ZERO;
  const minQty = figures.minQty ?? null;
  if (minQty !== null && minQty.gt(target)) target = minQty;
  const overMax = hasMax && figures.maxQty !== null && salesTarget.gt(figures.maxQty);
  const need = target.minus(figures.available).minus(figures.onTheWay);
  return { target, need: need.gt(0) ? need : ZERO, targetDays, overMax };
}

/** A base quantity in whole units of `factor` pieces, rounded up (ADR-0258). */
export function wholeUnitsUp(base: Decimal, factor: Decimal): Decimal {
  if (base.lte(0)) return ZERO;
  return base.div(factor.gt(0) ? factor : 1).ceil();
}

const RANK: Record<ReorderStatus, number> = { OUT: 0, LOW: 1, OK: 2 };

/**
 * The window's order (ADR-0257): «Дууссан» first, then «Дуусаж буй» by days of cover ascending
 * (none last), then the catalog's order.
 */
export function byAttention(
  order: ReadonlyMap<number, number>,
): (
  a: { productId: number; figures: ReorderFigures },
  b: { productId: number; figures: ReorderFigures },
) => number {
  return (a, b) => {
    const rank = RANK[a.figures.status] - RANK[b.figures.status];
    if (rank !== 0) return rank;
    if (a.figures.status === 'LOW') {
      const da = a.figures.daysLeft;
      const db = b.figures.daysLeft;
      if (da !== null && db !== null && !da.equals(db)) return da.lt(db) ? -1 : 1;
      if (da === null && db !== null) return 1;
      if (da !== null && db === null) return -1;
    }
    return (order.get(a.productId) ?? 0) - (order.get(b.productId) ?? 0);
  };
}

/** One product of the window before paging: its figures over the scope and its raw sales. */
export interface ReorderWindowRow {
  productId: number;
  figures: ReorderFigures;
  /** Out or running low but not ordered this time on an open order (ADR-0258). */
  held: boolean;
  /** Σ of the window's sales over the scope, transfers between its locations taken out. */
  sales: Decimal;
  /** How its daily sales are forecast (ADR-0266). */
  rate: SalesRate;
  /**
   * ADR-0330: its home warehouse is in the scope and at or below the minimum set there, nothing on
   * the way: «Доод үлдэгдэлд хүрсэн», at least «Дуусаж буй».
   */
  atHomeMin: boolean;
}

/**
 * The window over a scope before its status filter, order and paging (ADR-0257): every product's
 * figures, the raw cells per location and what the rows were built from. The alerts (ADR-0260)
 * read the same.
 */
export interface ReorderWindow {
  scope: ReorderLocation[];
  salesFrom: string;
  salesTo: string;
  salesDays: number;
  recentFrom: string;
  /** The products in the catalog's order (a search ranks first). */
  order: Map<number, number>;
  rows: ReorderWindowRow[];
  counts: Record<ReorderStatus, number>;
  skipped: number;
  /** productId → warehouseId → cell, locations of the scope only. */
  cells: Map<number, Map<number, ReorderCell>>;
  homes: Map<number, number>;
  mains: Map<number, number>;
  skips: Map<number, ReorderSkip>;
  leadOf: (productId: number) => SupplierLead;
  rateOf: (productId: number) => SalesRate;
}

/**
 * «Захиалах барааны хяналт» (ADR-0257, phase 1 of the owner's smart ordering): every active product's
 * stock over the chosen locations — on hand, reserved, available, on the way, the minimum and the
 * sales of the last three full months — with its status, out of stock first, then running low by
 * days of cover, then by name. Read-only. Each owner's data is read once per request in a few
 * set-based statements whatever the product count (the catalog's list, inventory's balances,
 * levels and outflow, this module's open order lines); the window is put together and ordered in
 * memory and paged by offset, as the order grid is.
 */
@Injectable()
export class ReorderControlService {
  private salesCache: {
    key: string;
    at: number;
    known: Set<number>;
    byProduct: Map<number, Map<number, Outflow>>;
    rates: Map<number, SalesRate>;
  } | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly org: OrgService,
    private readonly catalog: CatalogService,
    private readonly units: UnitConversionService,
    private readonly productQuery: ProductQueryService,
    private readonly links: ProductSuppliersService,
    private readonly suppliers: SuppliersService,
    private readonly locations: ProductLocationsService,
    private readonly stock: StockQueryService,
    private readonly leadTimes: SupplierLeadTimesService,
  ) {}

  /**
   * The window over a scope (ADR-0257): every active product of the filters that has anything
   * there, with its figures, before the status filter and paging.
   */
  async window(
    query: Omit<ReorderQuery, 'status' | 'cursor' | 'limit'>,
    now: Date = new Date(),
  ): Promise<ReorderWindow> {
    const all = (await this.windowLocations()).filter(
      (row) => !query.storesOnly || row.kind === 'STORE',
    );
    let scope = all;
    if (query.warehouseId !== undefined) {
      scope = all.filter((row) => row.id === query.warehouseId);
      if (scope.length === 0) {
        throw invalid('warehouseId', 'scope', 'not an active wholesale or store location');
      }
    }
    const inScope = new Set(scope.map((row) => row.id));
    // Every location of the kinds counted: the window over all of them takes the goods on the way
    // to a product without a home too.
    const everywhere = query.warehouseId === undefined && !query.storesOnly;

    const { salesFrom, salesTo, salesDays, recentFrom } = salesWindow(now);

    const onlyIds =
      query.supplierId === undefined
        ? undefined
        : await this.links.productIdsWhere({
            field: 'supplier',
            op: 'MAIN_IN',
            ids: [query.supplierId],
          });
    const q = query.q?.trim();
    const indexed =
      onlyIds?.length === 0
        ? []
        : await this.productQuery.index(
            {
              ...(q ? { q } : {}),
              ...(query.categoryId === undefined ? {} : { categoryId: query.categoryId }),
              status: 'ACTIVE',
              ...(onlyIds === undefined ? {} : { onlyIds }),
            },
            PRODUCT_CAP,
          );
    // «Огт захиалахгүй» leaves the window altogether (ADR-0258).
    const never = await this.neverOrdered();
    const only = query.productIds;
    const ids = indexed
      .map((row) => row.id)
      .filter((id) => !never.has(id) && (only === undefined || only.has(id)));
    const skips = await this.openSkips(ids);
    // The status rule takes each product's main supplier's lead (ADR-0259).
    const mainsAll = await this.mainSuppliersOf(ids);
    const leads = await this.leadTimes.leadsOf();
    const leadOf = (productId: number): SupplierLead => {
      const supplierId = mainsAll.get(productId);
      return (supplierId === undefined ? undefined : leads.get(supplierId)) ?? DEFAULT_LEAD;
    };

    // productId → warehouseId → cell (scope locations only), and the product's home.
    const cells = new Map<number, Map<number, ReorderCell>>();
    const cellOf = (productId: number, warehouseId: number): ReorderCell => {
      let byWarehouse = cells.get(productId);
      if (!byWarehouse) {
        byWarehouse = new Map();
        cells.set(productId, byWarehouse);
      }
      let cell = byWarehouse.get(warehouseId);
      if (!cell) {
        cell = emptyCell();
        byWarehouse.set(warehouseId, cell);
      }
      return cell;
    };
    const homes = new Map<number, number>();
    // Goods on the way to a product without a home: counted only in the window over everything.
    const homeless = new Map<number, Decimal>();

    for (let at = 0; at < ids.length; at += SLICE) {
      const slice = ids.slice(at, at + SLICE);
      const [levels, balances] = await Promise.all([
        this.locations.ofProductIds(slice),
        this.stock.balancesOf(slice),
      ]);
      for (const level of levels) {
        if (level.isHome) homes.set(level.productId, level.warehouseId);
        if (!inScope.has(level.warehouseId)) continue;
        const cell = cellOf(level.productId, level.warehouseId);
        cell.present = true;
        cell.minQty = level.minQty;
        cell.maxQty = level.maxQty;
      }
      for (const [productId, list] of balances) {
        for (const balance of list) {
          if (!inScope.has(balance.warehouseId)) continue;
          const cell = cellOf(productId, balance.warehouseId);
          cell.present = true;
          cell.onHand = balance.onHand;
          cell.reserved = balance.reserved;
          cell.available = balance.available;
        }
      }
    }
    for (const [productId, qty] of await this.onTheWay(ids)) {
      const home = homes.get(productId);
      if (home === undefined) {
        if (everywhere) homeless.set(productId, qty);
        continue;
      }
      if (!inScope.has(home)) continue;
      const cell = cellOf(productId, home);
      cell.present = true;
      cell.onTheWay = qty;
    }
    const { sales: salesByProduct, rates } = await this.salesOf(ids, now);
    const rateOf = (productId: number): SalesRate => rates.get(productId) ?? PLAIN_RATE;
    for (const [productId, byWarehouse] of salesByProduct) {
      for (const [warehouseId, outflow] of byWarehouse) {
        if (!inScope.has(warehouseId) || outflow.total.isZero()) continue;
        const cell = cellOf(productId, warehouseId);
        cell.present = true;
        cell.sales = outflow.total;
        cell.toStores = outflow.toStores;
      }
    }

    // The window's rows: products with anything in the scope, with their figures over it.
    const counts: Record<ReorderStatus, number> = { OUT: 0, LOW: 0, OK: 0 };
    let skipped = 0;
    const order = new Map(ids.map((id, index) => [id, index]));
    const rows: ReorderWindowRow[] = [];
    for (const productId of ids) {
      const byWarehouse = cells.get(productId);
      const extra = homeless.get(productId);
      if (!byWarehouse && extra === undefined) continue;
      const sum = emptyCell();
      for (const cell of byWarehouse?.values() ?? []) {
        sum.onHand = sum.onHand.plus(cell.onHand);
        sum.reserved = sum.reserved.plus(cell.reserved);
        sum.available = sum.available.plus(cell.available);
        sum.onTheWay = sum.onTheWay.plus(cell.onTheWay);
        sum.sales = sum.sales.plus(cell.sales);
        // A transfer between two locations of the scope is no sale of the scope: the store's
        // till sale counts those goods (ADR-0257).
        for (const [storeId, qty] of cell.toStores) {
          if (inScope.has(storeId)) sum.sales = sum.sales.minus(qty);
        }
        if (cell.minQty !== null) sum.minQty = (sum.minQty ?? ZERO).plus(cell.minQty);
      }
      if (extra !== undefined) sum.onTheWay = sum.onTheWay.plus(extra);
      let figures = reorderFigures(sum, rateOf(productId), attentionDaysOf(leadOf(productId)));
      // ADR-0330: the home warehouse at its own minimum is ordered whatever the other locations
      // hold (the halls fill from it); an order on the way lifts it.
      const home = homes.get(productId);
      const homeCell = home === undefined ? undefined : byWarehouse?.get(home);
      const atHomeMin = homeCell !== undefined && homeMinReached(homeCell);
      if (atHomeMin && figures.status === 'OK') figures = { ...figures, status: 'LOW' };
      // Not ordered this time on an open order: out of the views that need attention (ADR-0258).
      const held = figures.status !== 'OK' && skips.has(productId);
      if (held) skipped += 1;
      else counts[figures.status] += 1;
      rows.push({
        productId,
        figures,
        held,
        sales: sum.sales,
        rate: rateOf(productId),
        atHomeMin,
      });
    }
    return {
      scope,
      salesFrom,
      salesTo,
      salesDays,
      recentFrom,
      order,
      rows,
      counts,
      skipped,
      cells,
      homes,
      mains: mainsAll,
      skips,
      leadOf,
      rateOf,
    };
  }

  async list(query: ReorderQuery, now: Date = new Date()): Promise<ReorderPage> {
    const {
      scope,
      salesFrom,
      salesTo,
      salesDays,
      recentFrom,
      order,
      rows,
      counts,
      skipped,
      cells,
      homes,
      mains,
      skips,
      leadOf,
      rateOf,
    } = await this.window(query, now);
    const several = scope.length > 1;
    const status = query.status ?? 'ATTENTION';
    const kept = rows.filter((row) =>
      status === 'ALL'
        ? true
        : row.held
          ? false
          : status === 'ATTENTION'
            ? row.figures.status !== 'OK'
            : row.figures.status === status,
    );
    kept.sort(byAttention(order));

    const limit = Math.min(query.limit ?? REORDER_PAGE, REORDER_PAGE);
    const after = decodeCursor(query.cursor);
    const offset =
      typeof after?.offset === 'number' && Number.isSafeInteger(after.offset) && after.offset > 0
        ? after.offset
        : 0;
    const page = kept.slice(offset, offset + limit);
    const pageIds = page.map((row) => row.productId);
    const [products, company, arrivals] = await Promise.all([
      this.catalog.getMany(pageIds),
      this.companyFigures(pageIds, now),
      this.arrivalsOf(pageIds, now),
    ]);
    const suggestions = await this.suggestionsOf(company);
    const productOf = new Map(products.map((product) => [product.id, product]));
    const pageMains = [
      ...new Set(pageIds.flatMap((id) => (mains.has(id) ? [mains.get(id) ?? 0] : []))),
    ];
    const supplierNames = new Map(
      (await this.suppliers.getMany(pageMains)).map((row) => [row.id, row.name]),
    );
    const data = page.flatMap((row): ReorderRow[] => {
      const product = productOf.get(row.productId);
      if (!product) return [];
      const mainId = mains.get(row.productId) ?? null;
      const byWarehouse = cells.get(row.productId);
      return [
        {
          productId: row.productId,
          sku: product.sku,
          name: product.name,
          baseUnitName: product.baseUnit.uomName,
          homeWarehouseId: homes.get(row.productId) ?? null,
          mainSupplierId: mainId,
          mainSupplierName: mainId === null ? null : (supplierNames.get(mainId) ?? null),
          ...row.figures,
          locations: several
            ? scope.flatMap((location) => {
                const cell = byWarehouse?.get(location.id);
                return cell?.present
                  ? [
                      {
                        warehouseId: location.id,
                        ...reorderFigures(
                          cell,
                          rateOf(row.productId),
                          attentionDaysOf(leadOf(row.productId)),
                        ),
                      },
                    ]
                  : [];
              })
            : [],
          suggestion: suggestions.get(row.productId) ?? NOTHING,
          skip: skips.get(row.productId) ?? null,
          lead: leadOf(row.productId),
          rate: rateOf(row.productId),
          arrival: arrivals.get(row.productId) ?? null,
        },
      ];
    });
    return {
      data,
      nextCursor: offset + limit < kept.length ? encodeCursor({ offset: offset + limit }) : null,
      total: kept.length,
      counts,
      skipped,
      locations: scope,
      salesFrom,
      salesTo,
      salesDays,
      recentFrom,
      attentionDays: REORDER_ATTENTION_DAYS,
      targetDays: REORDER_TARGET_DAYS,
      refreshedAt: now,
    };
  }

  /**
   * Each product's figures over every location of the window, whatever a page's scope (ADR-0258):
   * goods come into the home warehouse and go on to the supermarket by transfer, so the order is
   * suggested for the company. Available and the maximums summed over the ACTIVE wholesale and
   * store locations, everything on the way, and the window's sales with the transfers between
   * those locations taken out.
   */
  async companyFigures(
    productIds: readonly number[],
    now: Date = new Date(),
  ): Promise<Map<number, CompanyFigures>> {
    const result = new Map<number, CompanyFigures>();
    if (productIds.length === 0) return result;
    const counted = new Set((await this.windowLocations()).map((row) => row.id));
    const of = (productId: number): CompanyFigures => {
      let figures = result.get(productId);
      if (!figures) {
        figures = {
          available: ZERO,
          onTheWay: ZERO,
          sales: ZERO,
          maxQty: null,
          minQty: null,
          rate: PLAIN_RATE,
          lead: DEFAULT_LEAD,
        };
        result.set(productId, figures);
      }
      return figures;
    };
    for (const id of productIds) of(id);
    // The target days follow the main supplier's lead, cycle and safety (ADR-0259, ADR-0266).
    const mains = await this.mainSuppliersOf(productIds);
    const leads = await this.leadTimes.leadsOf([...new Set(mains.values())]);
    for (const [productId, supplierId] of mains) {
      of(productId).lead = leads.get(supplierId) ?? DEFAULT_LEAD;
    }
    const homeOf = new Map<number, number>();
    for (let at = 0; at < productIds.length; at += SLICE) {
      const slice = productIds.slice(at, at + SLICE);
      const [levels, balances] = await Promise.all([
        this.locations.ofProductIds(slice),
        this.stock.balancesOf(slice),
      ]);
      for (const level of levels) {
        if (level.isHome) {
          const figures = of(level.productId);
          figures.home = {
            minQty: level.minQty,
            maxQty: level.maxQty,
            available: figures.home?.available ?? ZERO,
          };
          homeOf.set(level.productId, level.warehouseId);
        }
        if (!counted.has(level.warehouseId)) continue;
        const figures = of(level.productId);
        if (level.maxQty !== null) figures.maxQty = (figures.maxQty ?? ZERO).plus(level.maxQty);
        if (level.minQty !== null) figures.minQty = (figures.minQty ?? ZERO).plus(level.minQty);
      }
      for (const [productId, list] of balances) {
        for (const balance of list) {
          if (!counted.has(balance.warehouseId)) continue;
          const figures = of(productId);
          figures.available = figures.available.plus(balance.available);
          if (figures.home && homeOf.get(productId) === balance.warehouseId) {
            figures.home.available = figures.home.available.plus(balance.available);
          }
        }
      }
    }
    for (const [productId, qty] of await this.onTheWay(productIds)) {
      of(productId).onTheWay = qty;
    }
    const { sales, rates } = await this.salesOf(productIds, now);
    for (const [productId, byWarehouse] of sales) {
      of(productId).sales = companySales(byWarehouse, counted);
    }
    for (const [productId, rate] of rates) of(productId).rate = rate;
    return result;
  }

  /**
   * How urgently each product is needed on the shelves now (ADR-0308: what the first truck brings):
   * over every location like the suggestion, but on what is available alone — the goods of the order
   * being loaded are what is on the way. «Дууссан» (OUT) when nothing is available and it sells or has
   * a minimum; «Дуусаж буй» (LOW) below the minimum or under the main supplier's lead + safety days of
   * cover; otherwise OK. `daysLeft` 1 decimal, null without sales.
   */
  async urgencyOf(
    productIds: readonly number[],
    now: Date = new Date(),
  ): Promise<Map<number, StockUrgency>> {
    const company = await this.companyFigures(productIds, now);
    const result = new Map<number, StockUrgency>();
    for (const [productId, figures] of company) result.set(productId, urgencyOfFigures(figures));
    return result;
  }

  /**
   * The suggestion of each product (ADR-0258), in whole units of its default purchase unit (the
   * base unit when none is marked); the unit is looked up only where something is suggested.
   */
  async suggestionsOf(
    company: Map<number, CompanyFigures>,
  ): Promise<Map<number, ReorderSuggestion>> {
    const needs = new Map<number, ReturnType<typeof reorderNeed>>();
    for (const [productId, figures] of company) {
      const need = reorderNeed(figures);
      // ADR-0330: a home at its minimum asks at least for its maximum, else twice its minimum.
      const floor = homeMinFloor(figures);
      needs.set(productId, floor.gt(need.need) ? { ...need, need: floor } : need);
    }
    const wanted = [...needs].filter(([, value]) => value.need.gt(0)).map(([id]) => id);
    const units = await this.purchaseUnitsOf(wanted);
    const result = new Map<number, ReorderSuggestion>();
    for (const [productId, { target, need, targetDays, overMax }] of needs) {
      const unit = units.get(productId) ?? null;
      if (need.isZero() || unit === null) {
        result.set(productId, { target, targetDays, overMax, qty: ZERO, base: ZERO, unit: null });
        continue;
      }
      const qty = wholeUnitsUp(need, unit.factor);
      result.set(productId, {
        target,
        targetDays,
        overMax,
        qty,
        base: qty.times(unit.factor),
        unit,
      });
    }
    return result;
  }

  /**
   * Each product's default purchase unit (`product_units.is_default_purchase`), its base unit when
   * none is marked: one statement through the catalog's unit service for the whole page.
   */
  async purchaseUnitsOf(productIds: readonly number[]): Promise<Map<number, ReorderUnit>> {
    const units = await this.units.defaultPurchaseUnits(productIds);
    return new Map(
      [...units].map(([productId, unit]) => [
        productId,
        { id: unit.unitId, name: unit.uomName, factor: unit.factorToBase },
      ]),
    );
  }

  /** The products the buyer never orders again («Огт захиалахгүй», ADR-0258). */
  async neverOrdered(): Promise<Set<number>> {
    const rows = await this.db
      .select({ productId: productNeverOrder.productId })
      .from(productNeverOrder);
    return new Set(rows.map((row) => row.productId));
  }

  /**
   * «Энэ удаа захиалахгүй» on open orders (ADR-0258): order suppliers before «Орлого авсан», orders
   * not archived; the newest order per product.
   */
  async openSkips(productIds: readonly number[]): Promise<Map<number, ReorderSkip>> {
    const result = new Map<number, ReorderSkip>();
    if (productIds.length === 0) return result;
    const rows = await this.db
      .select({
        productId: purchaseOrderSkips.productId,
        reason: purchaseOrderSkips.reason,
        orderId: purchaseOrders.id,
        orderNumber: purchaseOrders.number,
        supplierId: purchaseOrderSuppliers.supplierId,
      })
      .from(purchaseOrderSkips)
      .innerJoin(
        purchaseOrderSuppliers,
        eq(purchaseOrderSuppliers.id, purchaseOrderSkips.orderSupplierId),
      )
      .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderSuppliers.orderId))
      .where(
        and(ne(purchaseOrderSuppliers.status, SKIP_ENDS_AT), isNull(purchaseOrders.archivedAt)),
      )
      .orderBy(purchaseOrders.id);
    const wanted = new Set(productIds);
    for (const row of rows) if (wanted.has(row.productId)) result.set(row.productId, row);
    return result;
  }

  /** Each product's main supplier, read in slices. */
  private async mainSuppliersOf(productIds: readonly number[]): Promise<Map<number, number>> {
    const result = new Map<number, number>();
    for (let at = 0; at < productIds.length; at += SLICE) {
      for (const [productId, supplierId] of await this.links.mainSupplierOf(
        productIds.slice(at, at + SLICE),
      )) {
        result.set(productId, supplierId);
      }
    }
    return result;
  }

  /**
   * The earliest expected delivery (ADR-0259) of each product's goods on the way: order suppliers
   * in «Бэлдэж» … «Замд» on orders not archived, with a line of the product and a delivery time
   * typed; late when it has passed. One statement over this module's tables.
   */
  async arrivalsOf(
    productIds: readonly number[],
    now: Date = new Date(),
  ): Promise<Map<number, ReorderArrival>> {
    const result = new Map<number, ReorderArrival>();
    if (productIds.length === 0) return result;
    const rows = await this.db
      .select({
        productId: purchaseOrderLines.productId,
        expectedAt: sql<Date>`min(${purchaseOrderSuppliers.expectedDeliveryAt})`.mapWith(
          purchaseOrderSuppliers.expectedDeliveryAt,
        ),
      })
      .from(purchaseOrderLines)
      .innerJoin(
        purchaseOrderSuppliers,
        eq(purchaseOrderSuppliers.id, purchaseOrderLines.orderSupplierId),
      )
      .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderSuppliers.orderId))
      .where(
        and(
          inArray(purchaseOrderLines.productId, [...productIds]),
          inArray(purchaseOrderSuppliers.status, [...ON_THE_WAY_STATUSES]),
          isNull(purchaseOrders.archivedAt),
          isNotNull(purchaseOrderSuppliers.expectedDeliveryAt),
        ),
      )
      .groupBy(purchaseOrderLines.productId);
    for (const row of rows) {
      if (row.expectedAt === null) continue;
      result.set(row.productId, {
        expectedAt: row.expectedAt,
        late: row.expectedAt.getTime() < now.getTime(),
      });
    }
    return result;
  }

  /** The ACTIVE wholesale and store locations: the locations the window counts. */
  private async windowLocations(): Promise<ReorderLocation[]> {
    return (await this.org.listWarehouses())
      .filter(
        (row): row is typeof row & { kind: ReorderLocation['kind'] } =>
          row.status === 'ACTIVE' && (LOCATION_KINDS as readonly string[]).includes(row.kind),
      )
      .map((row) => ({ id: row.id, code: row.code, name: row.name, kind: row.kind }));
  }

  /**
   * What the open purchase orders bring of each product, base units (ADR-0257): the ordered
   * quantity, or the shipped one once the supplier is loading or on the road and it is typed, of
   * order suppliers in «Бэлдэж» … «Замд» on orders not archived. One statement over this module's
   * tables; and what receipts already took in that has not arrived yet (ADR-0421).
   */
  async onTheWay(productIds: readonly number[]): Promise<Map<number, Decimal>> {
    const result = new Map<number, Decimal>();
    if (productIds.length === 0) return result;
    const qty = sql<string>`sum(CASE
        WHEN ${inArray(purchaseOrderSuppliers.status, [...SHIPPED_STATUSES])}
             AND ${purchaseOrderLines.shippedQty} IS NOT NULL
        THEN round(${purchaseOrderLines.shippedQty} * ${purchaseOrderLines.factorSnapshot}, 3)
        ELSE ${purchaseOrderLines.qtyBase} END)::text`;
    const rows = await this.db
      .select({ productId: purchaseOrderLines.productId, qty })
      .from(purchaseOrderLines)
      .innerJoin(
        purchaseOrderSuppliers,
        eq(purchaseOrderSuppliers.id, purchaseOrderLines.orderSupplierId),
      )
      .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderSuppliers.orderId))
      .where(
        and(
          inArray(purchaseOrderSuppliers.status, [...ON_THE_WAY_STATUSES]),
          isNull(purchaseOrders.archivedAt),
        ),
      )
      .groupBy(purchaseOrderLines.productId);
    const wanted = new Set(productIds);
    for (const row of rows) {
      if (!wanted.has(row.productId)) continue;
      const value = new Decimal(row.qty);
      if (value.gt(0)) result.set(row.productId, value);
    }
    for (const [productId, qty] of await this.stock.awaitedOf(productIds)) {
      result.set(productId, (result.get(productId) ?? ZERO).plus(qty));
    }
    return result;
  }

  /**
   * Each product's sales per location over the window (ADR-0266: the last 90 days up to
   * yesterday) — inventory's outflow: wholesale deliveries less credit-note returns plus transfers
   * to a supermarket, the tills' sales less their returns — with the transfers to each store apart,
   * and its rate over every counted location: the days it could be sold, the trend of the last four
   * weeks and last year's season. Kept a few minutes per day.
   */
  private async salesOf(
    productIds: readonly number[],
    now: Date,
  ): Promise<{ sales: Map<number, Map<number, Outflow>>; rates: Map<number, SalesRate> }> {
    const w = salesWindow(now);
    const key = `${w.salesFrom}:${w.salesTo}`;
    const fresh =
      this.salesCache !== null &&
      this.salesCache.key === key &&
      Date.now() - this.salesCache.at < SALES_TTL_MS;
    const cache = fresh && this.salesCache ? this.salesCache : null;
    const known = cache?.known ?? new Set<number>();
    const byProduct = cache?.byProduct ?? new Map<number, Map<number, Outflow>>();
    const rates = cache?.rates ?? new Map<number, SalesRate>();
    const missing = productIds.filter((id) => !known.has(id));
    if (missing.length > 0) {
      const counted = new Set((await this.windowLocations()).map((row) => row.id));
      for (let at = 0; at < missing.length; at += SLICE) {
        const slice = missing.slice(at, at + SLICE);
        const [outflow, recent, lastYear, ahead, stocked] = await Promise.all([
          this.stock.outflowWithTransfersOf(slice, w.salesFrom, w.salesTo),
          this.stock.outflowWithTransfersOf(slice, w.recentFrom, w.salesTo),
          this.stock.outflowWithTransfersOf(slice, w.lastYearFrom, w.lastYearTo),
          this.stock.outflowWithTransfersOf(slice, addDays(w.lastYearTo, 1), w.lastYearAheadTo),
          this.stock.stockedDaysOf(slice, [...counted], w.salesFrom, w.salesTo, w.recentFrom),
        ]);
        for (const id of slice) {
          known.add(id);
          const byWarehouse = outflow.get(id);
          if (byWarehouse) byProduct.set(id, byWarehouse);
          const sales = byWarehouse ? companySales(byWarehouse, counted) : ZERO;
          const lastYearSales = companySales(lastYear.get(id), counted);
          if (!sales.gt(0) && !lastYearSales.gt(0)) continue;
          const days = stocked.get(id);
          rates.set(
            id,
            salesRateOf({
              sales,
              stockedDays: days?.days ?? 0,
              recentSales: companySales(recent.get(id), counted),
              recentStockedDays: days?.recentDays ?? 0,
              lastYearSales,
              lastYearAhead: companySales(ahead.get(id), counted),
            }),
          );
        }
      }
    }
    if (!cache) this.salesCache = { key, at: Date.now(), known, byProduct, rates };
    const sales = new Map<number, Map<number, Outflow>>();
    const result = new Map<number, SalesRate>();
    for (const id of productIds) {
      const byWarehouse = byProduct.get(id);
      if (byWarehouse) sales.set(id, byWarehouse);
      const rate = rates.get(id);
      if (rate) result.set(id, rate);
    }
    return { sales, rates: result };
  }
}

/**
 * A product's sales over every counted location: each location's outflow less its transfers to
 * another counted location (the store's till sale counts those goods, ADR-0257).
 */
function companySales(
  byWarehouse: ReadonlyMap<number, Outflow> | undefined,
  counted: ReadonlySet<number>,
): Decimal {
  let total = ZERO;
  for (const [warehouseId, flow] of byWarehouse ?? []) {
    if (!counted.has(warehouseId)) continue;
    total = total.plus(flow.total);
    for (const [storeId, qty] of flow.toStores) {
      if (counted.has(storeId)) total = total.minus(qty);
    }
  }
  return total;
}
