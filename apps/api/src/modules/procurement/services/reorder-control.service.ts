import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { type PoSupplierStatus } from '@tugeel/shared/procurement';
import { addDays, addMonths, businessMonthStart, daysInMonth } from '@tugeel/shared/time';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { invalid } from '../../../common/errors/app-error';
import { decodeCursor, encodeCursor } from '../../../common/pagination/page';
import { CatalogService, ProductQueryService } from '../../catalog';
import { OrgService } from '../../identity';
import { ProductLocationsService, StockQueryService } from '../../inventory';
import { ProductSuppliersService, SuppliersService } from '../../partners';
import { purchaseOrderLines, purchaseOrders, purchaseOrderSuppliers } from '../schema';

/**
 * Days of cover below which a product is «Дуусаж буй» (ADR-0257): the owner's delivery of about
 * 5 days plus 7 days of safety stock. Phase 3 makes the lead time and the safety days per supplier.
 */
export const REORDER_ATTENTION_DAYS = 12;
/** The sales averages look back this many full calendar months. */
export const REORDER_SALES_MONTHS = 3;
/** One page of the window. */
export const REORDER_PAGE = 100;
/** Every active product at most (the catalog holds about 20,000). */
const PRODUCT_CAP = 100_000;
/** Lookups by product id go in slices this long (bound parameters). */
const SLICE = 5_000;
/** The sales of past months change rarely: kept this long in memory per period. */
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
  /** Σ of the last full months' sales ÷ their count. */
  monthlySales: Decimal;
  /** available ÷ the daily average, 1 decimal; null without sales. */
  daysLeft: Decimal | null;
  status: ReorderStatus;
}

export interface ReorderLocationRow extends ReorderFigures {
  warehouseId: number;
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
}

export interface ReorderPage {
  data: ReorderRow[];
  nextCursor: string | null;
  /** The rows the filters keep, the status included. */
  total: number;
  /** The rows of each status under the other filters: the filter bar's counts. */
  counts: Record<ReorderStatus, number>;
  locations: ReorderLocation[];
  /** The sales window, business dates, both ends included. */
  salesFrom: string;
  salesTo: string;
  salesDays: number;
  attentionDays: number;
  refreshedAt: Date;
}

/** The raw sums of one product in one location. */
interface Cell {
  onHand: Decimal;
  reserved: Decimal;
  available: Decimal;
  onTheWay: Decimal;
  minQty: Decimal | null;
  /** Σ over the sales window. */
  sales: Decimal;
  /** Of `sales`, what was shipped to each store (a transfer, not a customer's purchase). */
  toStores: Map<number, Decimal>;
  /** The product has a location row, stock, sales or goods on the way here. */
  present: boolean;
}

const ZERO = new Decimal(0);

/** A location's outflow over the window and, of it, the transfers to each store. */
interface Outflow {
  total: Decimal;
  toStores: Map<number, Decimal>;
}
const emptyCell = (): Cell => ({
  onHand: ZERO,
  reserved: ZERO,
  available: ZERO,
  onTheWay: ZERO,
  minQty: null,
  sales: ZERO,
  toStores: new Map(),
  present: false,
});

/**
 * The status rule of the reorder window (ADR-0257), over one scope: «Дууссан» when nothing is
 * available and the product sold in the window or has a minimum; «Дуусаж буй» when available plus
 * on the way is below the minimum, or the days of cover are under `REORDER_ATTENTION_DAYS`;
 * otherwise «Хэвийн». Sales at or below zero count as none.
 */
export function reorderFigures(
  cell: Pick<Cell, 'onHand' | 'reserved' | 'available' | 'onTheWay' | 'minQty' | 'sales'>,
  salesDays: number,
): ReorderFigures {
  const sold = cell.sales.gt(0);
  const hasMin = cell.minQty !== null && cell.minQty.gt(0);
  // available ÷ (sales ÷ days), kept exact for the comparison and rounded for the screen.
  const cover = sold ? cell.available.times(salesDays).div(cell.sales) : null;
  let status: ReorderStatus = 'OK';
  if (cell.available.lte(0) && (sold || hasMin)) status = 'OUT';
  else if (
    (hasMin && cell.minQty !== null && cell.available.plus(cell.onTheWay).lt(cell.minQty)) ||
    (cover !== null && cover.lt(REORDER_ATTENTION_DAYS))
  ) {
    status = 'LOW';
  }
  return {
    onHand: cell.onHand,
    reserved: cell.reserved,
    available: cell.available,
    onTheWay: cell.onTheWay,
    minQty: cell.minQty,
    monthlySales: cell.sales.div(REORDER_SALES_MONTHS).toDecimalPlaces(3),
    daysLeft: cover === null ? null : cover.toDecimalPlaces(1, Decimal.ROUND_DOWN),
    status,
  };
}

const RANK: Record<ReorderStatus, number> = { OUT: 0, LOW: 1, OK: 2 };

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
  } | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly org: OrgService,
    private readonly catalog: CatalogService,
    private readonly productQuery: ProductQueryService,
    private readonly links: ProductSuppliersService,
    private readonly suppliers: SuppliersService,
    private readonly locations: ProductLocationsService,
    private readonly stock: StockQueryService,
  ) {}

  async list(query: ReorderQuery, now: Date = new Date()): Promise<ReorderPage> {
    const all = (await this.org.listWarehouses())
      .filter(
        (row): row is typeof row & { kind: ReorderLocation['kind'] } =>
          row.status === 'ACTIVE' &&
          (LOCATION_KINDS as readonly string[]).includes(row.kind) &&
          (!query.storesOnly || row.kind === 'STORE'),
      )
      .map((row) => ({ id: row.id, code: row.code, name: row.name, kind: row.kind }));
    let scope = all;
    if (query.warehouseId !== undefined) {
      scope = all.filter((row) => row.id === query.warehouseId);
      if (scope.length === 0) {
        throw invalid('warehouseId', 'scope', 'not an active wholesale or store location');
      }
    }
    const inScope = new Set(scope.map((row) => row.id));
    const several = scope.length > 1;
    // Every location of the kinds counted: the window over all of them takes the goods on the way
    // to a product without a home too.
    const everywhere = query.warehouseId === undefined && !query.storesOnly;

    const monthStart = businessMonthStart(now);
    const salesFrom = addMonths(monthStart, -REORDER_SALES_MONTHS);
    const salesTo = addDays(monthStart, -1);
    let salesDays = 0;
    for (let month = 0; month < REORDER_SALES_MONTHS; month += 1) {
      salesDays += daysInMonth(addMonths(salesFrom, month).slice(0, 7));
    }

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
    const ids = indexed.map((row) => row.id);

    // productId → warehouseId → cell (scope locations only), and the product's home.
    const cells = new Map<number, Map<number, Cell>>();
    const cellOf = (productId: number, warehouseId: number): Cell => {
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
    for (const [productId, byWarehouse] of await this.salesOf(ids, salesFrom, salesTo)) {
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
    const order = new Map(ids.map((id, index) => [id, index]));
    const rows: { productId: number; figures: ReorderFigures }[] = [];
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
      const figures = reorderFigures(sum, salesDays);
      counts[figures.status] += 1;
      rows.push({ productId, figures });
    }
    const status = query.status ?? 'ATTENTION';
    const kept = rows.filter((row) =>
      status === 'ALL'
        ? true
        : status === 'ATTENTION'
          ? row.figures.status !== 'OK'
          : row.figures.status === status,
    );
    kept.sort((a, b) => {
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
    });

    const limit = Math.min(query.limit ?? REORDER_PAGE, REORDER_PAGE);
    const after = decodeCursor(query.cursor);
    const offset =
      typeof after?.offset === 'number' && Number.isSafeInteger(after.offset) && after.offset > 0
        ? after.offset
        : 0;
    const page = kept.slice(offset, offset + limit);
    const pageIds = page.map((row) => row.productId);
    const [products, mains] = await Promise.all([
      this.catalog.getMany(pageIds),
      this.links.mainSupplierOf(pageIds),
    ]);
    const productOf = new Map(products.map((product) => [product.id, product]));
    const supplierNames = new Map(
      (await this.suppliers.getMany([...new Set(mains.values())])).map((row) => [row.id, row.name]),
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
                  ? [{ warehouseId: location.id, ...reorderFigures(cell, salesDays) }]
                  : [];
              })
            : [],
        },
      ];
    });
    return {
      data,
      nextCursor: offset + limit < kept.length ? encodeCursor({ offset: offset + limit }) : null,
      total: kept.length,
      counts,
      locations: scope,
      salesFrom,
      salesTo,
      salesDays,
      attentionDays: REORDER_ATTENTION_DAYS,
      refreshedAt: now,
    };
  }

  /**
   * What the open purchase orders bring of each product, base units (ADR-0257): the ordered
   * quantity, or the shipped one once the supplier is loading or on the road and it is typed, of
   * order suppliers in «Бэлдэж» … «Замд» on orders not archived. One statement over this module's
   * tables.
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
    return result;
  }

  /**
   * Each product's sales per location over the window: inventory's outflow (wholesale deliveries
   * less credit-note returns plus transfers to a supermarket, the tills' sales less their returns)
   * with the transfers to each store apart, kept a few minutes per window since past months rarely
   * change.
   */
  private async salesOf(
    productIds: readonly number[],
    from: string,
    to: string,
  ): Promise<Map<number, Map<number, Outflow>>> {
    const key = `${from}:${to}`;
    const fresh =
      this.salesCache !== null &&
      this.salesCache.key === key &&
      Date.now() - this.salesCache.at < SALES_TTL_MS;
    const cache = fresh && this.salesCache ? this.salesCache : null;
    const known = cache?.known ?? new Set<number>();
    const byProduct = cache?.byProduct ?? new Map<number, Map<number, Outflow>>();
    const missing = productIds.filter((id) => !known.has(id));
    for (let at = 0; at < missing.length; at += SLICE) {
      const slice = missing.slice(at, at + SLICE);
      const outflow = await this.stock.outflowWithTransfersOf(slice, from, to);
      for (const id of slice) {
        known.add(id);
        const byWarehouse = outflow.get(id);
        if (byWarehouse) byProduct.set(id, byWarehouse);
      }
    }
    if (!cache) this.salesCache = { key, at: Date.now(), known, byProduct };
    const result = new Map<number, Map<number, Outflow>>();
    for (const id of productIds) {
      const byWarehouse = byProduct.get(id);
      if (byWarehouse) result.set(id, byWarehouse);
    }
    return result;
  }
}
