import { Injectable } from '@nestjs/common';
import { NEW_PRODUCT_DAYS } from '@tugeel/shared/catalog';
import { Decimal } from '@tugeel/shared/money';
import { homeStockCounts, REP_PRICE_SORT_MAX, type RepProductSort } from '@tugeel/shared/sales';
import type { SegmentCondition, SegmentDefinition } from '@tugeel/shared/segments';
import { businessDate, isIsoDate } from '@tugeel/shared/time';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import {
  DEFAULT_PAGE_LIMIT,
  decodeCursor,
  invalidCursor,
  toPage,
} from '../../../common/pagination/page';
import {
  type ProductImageUrls,
  type ProductIndexRow,
  type ProductListItem,
  type ProductListQuery,
  ProductFiltersService,
  ProductQueryService,
  UnitConversionService,
} from '../../catalog';
import { type AuthContext, actorUserId, OrgService } from '../../identity';
import { ProductLocationsService, StockQueryService } from '../../inventory';
import { CustomersService, ProductSuppliersService } from '../../partners';
import {
  type DealBook,
  type ProductDeal,
  ProductDealsService,
  ProductPricesService,
  type ShopPrices,
  type PackPrice,
} from '../../pricing';
import { overdueDto } from '../overdue';
import { AppSettingsService } from './app-settings.service';
import { SalesOrdersService } from './sales-orders.service';
import { SalesPipelinesService } from './sales-pipelines.service';
import { StaffAppAssortmentsService } from './staff-app-assortments.service';

/**
 * Whose shop a read is for: the product segments it narrows to, null for every sale-ready product.
 * «Bto300» has one segment from «Апп → Бараа» (ADR-0127 #1); each staff member has what their
 * settings name (ADR-0164). Required on every read, so none can forget it. `countedWarehouseIds`
 * is the app's stock setting (ADR-0173 #1): a product whose home warehouse is not among them shows
 * nothing available and cannot be ordered from the app; null or empty counts every warehouse.
 * `ownWarehouseIds` are the STORE warehouses of a staff member's own write scope (a hall's seller
 * ordering for their hall, owner 2026-12-10): the shop shows what they hold beside the home
 * warehouse's stock; null or absent for who has none (a rep, the office, «Bto300»).
 */
export interface ShopScope {
  segmentIds: readonly number[] | null;
  countedWarehouseIds: readonly number[] | null;
  ownWarehouseIds?: readonly number[] | null;
}

/** An app's stock setting as a scope holds it: null when it counts every warehouse. */
function counted(ids: readonly number[]): readonly number[] | null {
  return ids.length === 0 ? null : ids;
}

/** What every given list holds; undefined when no list is given. */
function common(lists: readonly (readonly number[] | null | undefined)[]): number[] | undefined {
  let kept: number[] | undefined;
  for (const list of lists) {
    if (list === null || list === undefined) continue;
    if (kept === undefined) {
      kept = [...list];
      continue;
    }
    const keep = new Set(list);
    kept = kept.filter((id) => keep.has(id));
  }
  return kept;
}

/** A product as the rep's shop shows it: units with their wholesale price, and the stock. */
export interface RepProduct {
  id: number;
  sku: string;
  name: string;
  categoryId: number;
  thumbUrl: string | null;
  /** Ready pictures, the primary first (the product page's pager). */
  images: ProductImageUrls[];
  /** Became sale-ready within the last NEW_PRODUCT_DAYS days: «Шинэ» (ADR-0068). */
  isNew: boolean;
  /** Active, complete and with a home warehouse: an order accepts it. */
  sellable: boolean;
  homeWarehouseId: number | null;
  /**
   * Base units free in the home warehouse (on hand, sellable, less what is reserved); 0 when
   * `stockBlocked`.
   */
  available: Decimal;
  /**
   * The app's stock setting does not count the home warehouse (ADR-0173 #1): shown «Дууссан»,
   * refused by the app's order (409 PRODUCT_OUT_OF_APP_STOCK).
   */
  stockBlocked: boolean;
  /**
   * Base units on hand in the caller's own STORE warehouses, summed (owner 2026-12-10); null for
   * a caller without one.
   */
  ownOnHand: Decimal | null;
  /** The home warehouse's minimum level (ADR-0039); null when none is set. */
  minLevel: Decimal | null;
  /** Base units of one whole pack, the unit the warehouse price is set in; null without one. */
  packBase: Decimal | null;
  /** One base unit in whole packs (the warehouse price), whole MNT; null without terms today. */
  basePrice: Decimal | null;
  /** The base price on the day asked for (a price-drop notice); null when not asked or none. */
  basePriceBefore: Decimal | null;
  units: {
    id: number;
    uomName: string;
    uomCode: string | null;
    factorToBase: Decimal;
    isBase: boolean;
    isDefaultSales: boolean;
    barcodes: string[];
    /** One unit at the WHOLESALE list, as a quote splits it; null without terms today. */
    wholesale: Decimal | null;
    basis: 'WAREHOUSE' | 'LOOSE' | 'MIXED' | null;
  }[];
}

/**
 * A rep product with its discount program's badge and the struck-through price, as «Bto300» shows
 * them (ADR-0092 #3, ADR-0093; the owner, 2026-10-23: rep orders are quoted with the same programs).
 */
export interface RepShopProduct extends RepProduct {
  /**
   * One base unit in whole packs after the product's unconditional programs, when lower than
   * `basePrice`; null otherwise.
   */
  dealPrice: Decimal | null;
  /** The badge; null when no program marks the product. */
  deal: ProductDeal | null;
}

/** The shop's filters and order (ADR-0068). */
export interface RepProductQuery {
  q?: string;
  /** Each with its subcategories. */
  categoryIds?: readonly number[];
  /** The products' home warehouse. */
  warehouseId?: number;
  /** Main suppliers. */
  supplierIds?: readonly number[];
  /** Only products with stock free in their home warehouse. */
  inStock?: boolean;
  /**
   * Only products the caller's own STORE warehouses hold none of while the home warehouse has
   * stock free (owner 2026-12-10); nothing narrows for a caller without an own warehouse.
   */
  ownOut?: boolean;
  /** Only these products (the customer app's favourites, ADR-0079 #4). */
  onlyIds?: readonly number[];
  /** Only products with a home warehouse (the customer app's shop, ADR-0079 #4). */
  withHome?: boolean;
  sort?: RepProductSort;
  cursor?: string;
  limit?: number;
}

export interface RepSupplier {
  id: number;
  name: string;
  productCount: number;
}

export interface RepCustomer {
  id: number;
  code: string;
  name: string;
  phone: string | null;
  /** The default address. */
  address: string | null;
  /** The overdue receivable, whole MNT (ADR-0101: a red reminder, never a block). */
  overdue: { amount: string; oldestDueDate: string | null } | null;
}

export interface RepCustomerDetail {
  id: number;
  code: string;
  name: string;
  phone: string | null;
  /** Active addresses, the default first. */
  addresses: { id: number; label: string | null; address: string | null; isDefault: boolean }[];
  contacts: { name: string | null; phone: string | null }[];
  /** The overdue receivable, whole MNT (ADR-0101: a red reminder, never a block). */
  overdue: { amount: string; oldestDueDate: string | null } | null;
}

const DAY_MS = 86_400_000;

/** Products with a home warehouse (the customer app's shop, ADR-0079 #4). */
const HOME_ANY: SegmentCondition = { field: 'homeWarehouse', op: 'ANY' };

/** The base units of the pack the warehouse price is set in; null for loose goods. */
function packBaseOf(row: ProductListItem, wholeUomId: number | null): Decimal | null {
  if (wholeUomId === null) return null;
  const unit = row.units.find((own) => own.uomId === wholeUomId);
  return unit && !unit.isBase ? unit.factorToBase : null;
}

/**
 * The category, home warehouse and main supplier filters as one product-list condition tree
 * (ADR-0049 #4): the owning modules answer them through the segments resolver. None set: no tree
 * (an empty one is refused).
 */
function shopWhere(query: RepProductQuery): SegmentDefinition | undefined {
  const conditions: SegmentCondition[] = [];
  if (query.categoryIds?.length) {
    conditions.push({ field: 'category', op: 'IN', ids: [...query.categoryIds] });
  }
  if (query.warehouseId !== undefined) {
    conditions.push({ field: 'homeWarehouse', op: 'IN', ids: [query.warehouseId] });
  }
  if (query.supplierIds?.length) {
    conditions.push({ field: 'supplier', op: 'MAIN_IN', ids: [...query.supplierIds] });
  }
  if (query.withHome) conditions.push(HOME_ANY);
  return conditions.length === 0
    ? undefined
    : { match: 'ALL', groups: [{ match: 'ALL', conditions }] };
}

/** A price sort's cursor: the sort, the last row's price (none when unpriced) and id, the day. */
function priceCursorOf(
  cursor: string | undefined,
  sort: RepProductSort,
): { price: string | null; id: number; date: string } | null {
  const after = decodeCursor(cursor);
  if (!after) return null;
  const price = after.p;
  if (
    after.s !== sort ||
    typeof after.id !== 'number' ||
    typeof after.d !== 'string' ||
    !isIsoDate(after.d) ||
    (price !== undefined && (typeof price !== 'string' || !/^\d{1,12}(\.\d{1,2})?$/.test(price)))
  ) {
    throw invalidCursor();
  }
  return { price: price ?? null, id: after.id, date: after.d };
}

/**
 * What the rep's shop and customer picker read (ADR-0061 #5, #7; ADR-0068): active, sale-ready
 * products with each unit's wholesale price and the home warehouse's stock, filtered and sorted as
 * the app asks; the suppliers to filter by; active customers with what an order needs, through
 * `CustomersService.visibleTo` (the hook reserved for rep zones). Prices and the discount badges
 * (`withDeals`) come from pricing: the app never computes one.
 */
@Injectable()
export class SalesRepShopService {
  constructor(
    private readonly products: ProductQueryService,
    private readonly productFilters: ProductFiltersService,
    private readonly orders: SalesOrdersService,
    private readonly prices: ProductPricesService,
    private readonly stock: StockQueryService,
    private readonly customers: CustomersService,
    private readonly productSuppliers: ProductSuppliersService,
    private readonly locations: ProductLocationsService,
    private readonly deals: ProductDealsService,
    private readonly settings: AppSettingsService,
    private readonly staffAssortments: StaffAppAssortmentsService,
    private readonly units: UnitConversionService,
    private readonly pipelines: SalesPipelinesService,
    private readonly org: OrgService,
  ) {}

  /** «Bto300»'s shop: the one segment of «Апп → Бараа», or everything (ADR-0127 #1). */
  async customerScope(): Promise<ShopScope> {
    const settings = await this.settings.current();
    const { segmentId } = await this.settings.assortment(settings);
    return {
      segmentIds: segmentId === null ? null : [segmentId],
      countedWarehouseIds: counted((await this.settings.countedWarehouses()).CUSTOMER),
    };
  }

  /** A staff member's shop: what their settings name, or everything (ADR-0164). */
  async staffScope(ctx: AuthContext): Promise<ShopScope> {
    const userId = actorUserId(ctx);
    return {
      segmentIds: userId === null ? null : await this.staffAssortments.segmentIdsOf(userId),
      countedWarehouseIds: counted((await this.settings.countedWarehouses()).STAFF),
      ownWarehouseIds: (await this.ownStores(ctx)).map((store) => store.id),
    };
  }

  /**
   * The caller's own location (owner 2026-12-10): the active STORE warehouses of their write
   * scope. Nobody unscoped has one: the office and the admin write everywhere.
   */
  async ownStores(ctx: AuthContext): Promise<{ id: number; name: string }[]> {
    const writable = ctx.writableWarehouseIds;
    if (writable === null) return [];
    return (await this.org.listWarehouses({ kind: 'STORE' }))
      .filter((warehouse) => warehouse.status === 'ACTIVE' && writable.has(warehouse.id))
      .map((warehouse) => ({ id: warehouse.id, name: warehouse.name }));
  }

  /** The WHOLESALE programs in force on `today` and the products they mark (one read per request). */
  async dealBook(
    today = businessDate(),
    channel: 'SALES_REP' | 'CUSTOMER_APP' = 'SALES_REP',
  ): Promise<DealBook> {
    return this.deals.book('WHOLESALE', today, await this.pipelines.channelPipeline(channel));
  }

  /**
   * These products with their badge and struck-through price from one deal book (today's when
   * none is given), in one batch; the same rule as «Bto300»'s cards (ADR-0093).
   */
  async withDeals(rows: readonly RepProduct[], book?: DealBook): Promise<RepShopProduct[]> {
    if (rows.length === 0) return [];
    const own = book ?? (await this.dealBook());
    const ids = rows.map((row) => row.id);
    const deals = await this.deals.dealsOf(own, ids);
    const groups = new Map<number | undefined, number[]>();
    for (const row of rows) {
      const warehouseId = row.homeWarehouseId ?? undefined;
      const ids = groups.get(warehouseId) ?? [];
      ids.push(row.id);
      groups.set(warehouseId, ids);
    }
    const packs = new Map<number, PackPrice>();
    for (const [warehouseId, productIds] of groups)
      for (const [id, price] of await this.deals.packPrices(own, productIds, warehouseId))
        packs.set(id, price);
    return rows.map((product) => {
      const pack = packs.get(product.id);
      return {
        ...product,
        dealPrice: pack && pack.price.lt(pack.regular) ? pack.price : null,
        deal: deals.get(product.id) ?? null,
      };
    });
  }

  /**
   * One page of the shop. NEW pages through catalog's keyset; a price sort orders every product
   * the filters keep by its base price (refused above REP_PRICE_SORT_MAX, never cut short) and
   * keeps the first page's day, so a page after midnight continues the same order.
   */
  async productPage(
    scope: ShopScope,
    query: RepProductQuery,
  ): Promise<{ data: RepProduct[]; nextCursor: string | null; total: number | null }> {
    const today = businessDate();
    const where = shopWhere(query);
    const own = scope.ownWarehouseIds ?? [];
    const ownOut = query.ownOut === true && own.length > 0;
    const inStock =
      query.inStock || ownOut
        ? await this.stock.productIdsAvailableAtHome(undefined, scope.countedWarehouseIds)
        : undefined;
    // «Заалд дууссан»: free at home, none on the caller's own floor.
    const held = ownOut ? new Set(await this.stock.productIdsHeldIn(own)) : null;
    const wanted = inStock && held ? inStock.filter((id) => !held.has(id)) : inStock;
    const onlyIds = common([query.onlyIds, wanted, await this.scopeIds(scope)]);
    const base: ProductListQuery = {
      ...(query.q ? { q: query.q } : {}),
      status: 'ACTIVE',
      saleReady: true,
      ...(where ? { where } : {}),
      ...(onlyIds ? { onlyIds } : {}),
    };
    const sort = query.sort ?? 'NEW';
    if (sort === 'NEW') {
      const page = await this.products.query({
        ...base,
        sort: 'NEW',
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        ...(query.limit === undefined ? {} : { limit: query.limit }),
      });
      return {
        data: await this.enrich(scope, page.data, today),
        nextCursor: page.nextCursor,
        total: page.total,
      };
    }
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const after = priceCursorOf(query.cursor, sort);
    const { ids, total } = await this.products.orderedIds(base, REP_PRICE_SORT_MAX);
    if (total > REP_PRICE_SORT_MAX) {
      throw new AppError(
        'SELECTION_TOO_LARGE',
        `${total} products match, a price sort orders at most ${REP_PRICE_SORT_MAX}`,
        { count: total, limit: REP_PRICE_SORT_MAX },
      );
    }
    const date = after?.date ?? today;
    const homes = await this.locations.homeOf(ids);
    const rows = await this.prices.orderedByBasePrice(
      ids,
      {
        direction: sort === 'PRICE_ASC' ? 'ASC' : 'DESC',
        after: after ? { price: after.price, id: after.id } : null,
        limit: limit + 1,
        date,
      },
      undefined,
      homes,
    );
    const page = toPage(rows, limit, (row) => ({
      s: sort,
      ...(row.price === null ? {} : { p: row.price }),
      id: row.productId,
      d: date,
    }));
    const items = await this.products.listItemsOf(page.data.map((row) => row.productId));
    return {
      data: await this.enrich(scope, items, today),
      nextCursor: page.nextCursor,
      total: query.cursor === undefined ? total : null,
    };
  }

  /**
   * Products by id (a cart refreshed, a scanned barcode, a notice), only those the shop would
   * list; with `priceBefore`, also each base price on that day (a price-drop notice's old price).
   */
  async productsOf(
    scope: ShopScope,
    ids: readonly number[],
    priceBefore?: string,
  ): Promise<RepProduct[]> {
    if (priceBefore !== undefined && !isIsoDate(priceBefore)) {
      throw invalid('priceBefore', 'isDate', 'priceBefore must be a date');
    }
    const rows = await this.products.listItemsOf(await this.inScope(scope, ids));
    return this.enrich(
      scope,
      rows.filter((row) => row.status === 'ACTIVE' && row.saleReadyAt !== null),
      businessDate(),
      priceBefore,
    );
  }

  /**
   * «Bto300»'s shop index (ADR-0093): every product the customer app lists — active, sale-ready,
   * with a home warehouse — in the NEW order, with its category and sale-ready moment.
   */
  async index(scope: ShopScope): Promise<ProductIndexRow[]> {
    const onlyIds = await this.scopeIds(scope);
    return this.products.index(
      {
        status: 'ACTIVE',
        saleReady: true,
        sort: 'NEW',
        where: { match: 'ALL', groups: [{ match: 'ALL', conditions: [HOME_ANY] }] },
        ...(onlyIds === null ? {} : { onlyIds }),
      },
      REP_PRICE_SORT_MAX,
    );
  }

  /**
   * An app order carries only products its shop lists (ADR-0127 #1, ADR-0164): every id must be
   * in the scope; 409 PRODUCT_NOT_IN_APP names the others.
   */
  async assertListed(scope: ShopScope, ids: readonly number[]): Promise<void> {
    const kept = new Set(await this.inScope(scope, ids));
    const outside = [...new Set(ids)].filter((id) => !kept.has(id));
    if (outside.length > 0) {
      throw new AppError(
        'PRODUCT_NOT_IN_APP',
        `products ${outside.join(', ')} are outside the apps' assortment`,
        { productIds: outside.join(', ') },
      );
    }
  }

  /** The same trusted source warehouses used when the submitted order freezes its prices. */
  async withSourceWarehouses<T extends { productUnitId: number; warehouseId?: number | null }>(
    lines: readonly T[],
  ): Promise<(T & { warehouseId: number | null })[]> {
    const units = await this.units.describe(lines.map((line) => line.productUnitId));
    const homes = await this.locations.homeOf([
      ...new Set([...units.values()].map((unit) => unit.productId)),
    ]);
    return lines.map((line) => ({
      ...line,
      warehouseId:
        line.warehouseId ?? homes.get(units.get(line.productUnitId)?.productId ?? 0) ?? null,
    }));
  }

  /**
   * The same for order lines: the units' products must be in the scope, and their home warehouse
   * one the app counts (ADR-0173 #1, 409 PRODUCT_OUT_OF_APP_STOCK naming the others).
   */
  async assertUnitsListed(scope: ShopScope, unitIds: readonly number[]): Promise<void> {
    const units = await this.units.describe(unitIds);
    const productIds = [...new Set([...units.values()].map((unit) => unit.productId))];
    await this.assertListed(scope, productIds);
    await this.assertCounted(scope, productIds);
  }

  /**
   * An app order carries only products whose stock the app counts (ADR-0173 #1): a product whose
   * home warehouse the app's setting leaves out is refused with 409 PRODUCT_OUT_OF_APP_STOCK
   * before anything is written. A product without a home stays PRODUCT_NO_HOME's, as before.
   */
  async assertCounted(scope: ShopScope, productIds: readonly number[]): Promise<void> {
    const listed = scope.countedWarehouseIds;
    if (listed === null || listed.length === 0 || productIds.length === 0) return;
    const homes = await this.locations.homeOf([...new Set(productIds)]);
    const blocked = [...new Set(productIds)]
      .filter((id) => {
        const home = homes.get(id);
        return home !== undefined && !homeStockCounts(home, listed);
      })
      .sort((a, b) => a - b);
    if (blocked.length > 0) {
      throw new AppError(
        'PRODUCT_OUT_OF_APP_STOCK',
        `products ${blocked.join(', ')} have their stock outside the app's warehouses`,
        { productIds: blocked.join(', ') },
      );
    }
  }

  /** What a scope's segments hold together; null when it narrows nothing. */
  private async scopeIds(scope: ShopScope): Promise<number[] | null> {
    if (scope.segmentIds === null) return null;
    const kept = new Set<number>();
    for (const segmentId of scope.segmentIds) {
      for (const id of (await this.products.within({ segmentId })) ?? []) kept.add(id);
    }
    return [...kept];
  }

  /** `ids` narrowed to a scope, else as given. */
  private async inScope(scope: ShopScope, ids: readonly number[]): Promise<number[]> {
    return common([ids, await this.scopeIds(scope)]) ?? [];
  }

  /** The main suppliers of the shop's products, with how many each has, the most first. */
  async suppliers(scope: ShopScope): Promise<RepSupplier[]> {
    const counts = await this.productSuppliers.mainSupplierCounts(await this.shopIds(scope));
    return counts.map((row) => ({
      id: row.supplierId,
      name: row.name,
      productCount: row.productCount,
    }));
  }

  /**
   * The primary picture's thumbnail of every product the shop lists: the phone downloads each one
   * once and keeps it (ADR-0068). The URLs never change; a new picture has a new URL.
   */
  async thumbs(scope: ShopScope): Promise<string[]> {
    return [...(await this.products.primaryThumbsOf(await this.shopIds(scope))).values()];
  }

  async customerPage(
    ctx: AuthContext,
    query: { q?: string; cursor?: string; limit?: number },
  ): Promise<{ data: RepCustomer[]; nextCursor: string | null }> {
    const page = await this.customers.list(ctx, { ...query, status: 'ACTIVE' });
    const overdue = await this.customers.overdueOf(page.data.map((customer) => customer.id));
    return {
      data: page.data.map((customer) => ({
        id: customer.id,
        code: customer.code,
        name: customer.name,
        phone: customer.phone,
        address: customer.address,
        overdue: overdueDto(overdue.get(customer.id) ?? null),
      })),
      nextCursor: page.nextCursor,
    };
  }

  async customer(id: number): Promise<RepCustomerDetail> {
    const customer = await this.customers.get(id);
    if (customer.status !== 'ACTIVE') throw notFound('customer', id);
    return {
      id: customer.id,
      code: customer.code,
      name: customer.name,
      phone: customer.phone,
      addresses: customer.addresses
        .filter((address) => address.archivedAt === null)
        .sort((a, b) => (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0) || a.id - b.id)
        .map((address) => ({
          id: address.id,
          label: address.label,
          address: address.address,
          isDefault: address.isDefault,
        })),
      contacts: customer.contacts.map((contact) => ({ name: contact.name, phone: contact.phone })),
      overdue: overdueDto((await this.customers.overdueOf([id])).get(id) ?? null),
    };
  }

  /**
   * The shop for a phone to keep (ADR-0225 #2): every product `productPage` lists to this scope
   * without a filter (`shopIds`: ACTIVE, sale-ready, within the segments), by id after `afterId`,
   * `limit` at a time, each row as the list enriches it. No search, no count; the id list is one
   * indexed read of ids, the rows are read only for the page.
   */
  async walkPage(
    scope: ShopScope,
    afterId: number,
    limit: number,
  ): Promise<{ data: RepProduct[]; lastId: number | null }> {
    const ids = (await this.shopIds(scope)).filter((id) => id > afterId).sort((a, b) => a - b);
    const pageIds = ids.slice(0, limit);
    const rows = await this.products.listItemsOf(pageIds);
    // A product that left the shop between the two reads is left out, as `productsOf` does.
    const kept = rows.filter((row) => row.status === 'ACTIVE' && row.saleReadyAt !== null);
    return {
      data: await this.enrich(scope, kept, businessDate()),
      lastId: ids.length > limit ? (pageIds[pageIds.length - 1] ?? null) : null,
    };
  }

  /**
   * Every product the shop can list: active and sale-ready (the ACTIVE stage), within the scope.
   */
  private async shopIds(scope: ShopScope): Promise<number[]> {
    return this.inScope(
      scope,
      await this.productFilters.idsWhere({ field: 'stage', op: 'IN', values: ['ACTIVE'] }),
    );
  }

  private async enrich(
    scope: ShopScope,
    rows: readonly ProductListItem[],
    today: string,
    priceBefore?: string,
  ): Promise<RepProduct[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const info = new Map((await this.orders.productInfo(ids)).map((own) => [own.productId, own]));
    const byWarehouse = new Map<number | undefined, number[]>();
    for (const id of ids) {
      const warehouseId = info.get(id)?.homeWarehouseId ?? undefined;
      const productIds = byWarehouse.get(warehouseId) ?? [];
      productIds.push(id);
      byWarehouse.set(warehouseId, productIds);
    }
    const prices = new Map<number, ShopPrices>();
    const before = priceBefore === undefined ? null : new Map<number, ShopPrices>();
    for (const [warehouseId, productIds] of byWarehouse) {
      for (const [id, price] of await this.prices.shopPricesOf(
        productIds,
        today,
        undefined,
        warehouseId,
      ))
        prices.set(id, price);
      if (before && priceBefore !== undefined)
        for (const [id, price] of await this.prices.shopPricesOf(
          productIds,
          priceBefore,
          undefined,
          warehouseId,
        ))
          before.set(id, price);
    }
    const images = await this.products.imagesOf(ids);
    const flags = await this.products.unitFlagsOf(ids);
    const terms = await this.prices.inForce(ids, today);
    const minLevels = new Map(
      (await this.locations.ofProductIds(ids))
        .filter((location) => location.isHome)
        .map((location) => [location.productId, location.minQty]),
    );
    const ownIds = new Set(scope.ownWarehouseIds ?? []);
    const balances = ownIds.size > 0 ? await this.stock.balancesOf(ids) : null;
    const newSince = Date.now() - NEW_PRODUCT_DAYS * DAY_MS;
    return rows.map((row) => {
      const own = info.get(row.id);
      const homeWarehouseId = own?.homeWarehouseId ?? null;
      // A home the app does not count shows nothing free (ADR-0173 #1); `sellable` stays as the
      // product is, the office may still order it.
      const stockBlocked =
        homeWarehouseId !== null && !homeStockCounts(homeWarehouseId, scope.countedWarehouseIds);
      const priced = prices.get(row.id);
      const table = new Map((priced?.units ?? []).map((unit) => [unit.unitId, unit]));
      return {
        id: row.id,
        sku: row.sku,
        name: row.name,
        categoryId: row.categoryId,
        thumbUrl: row.thumbUrl,
        images: images.get(row.id) ?? [],
        isNew: row.saleReadyAt !== null && row.saleReadyAt.getTime() >= newSince,
        sellable: own?.sellable === true && own.homeWarehouseId !== null,
        homeWarehouseId,
        available: stockBlocked ? new Decimal(0) : (own?.available ?? new Decimal(0)),
        stockBlocked,
        ownOnHand:
          balances === null
            ? null
            : (balances.get(row.id) ?? [])
                .filter((balance) => ownIds.has(balance.warehouseId))
                .reduce((sum, balance) => sum.plus(balance.onHand), new Decimal(0)),
        minLevel: minLevels.get(row.id) ?? null,
        packBase: packBaseOf(row, terms.get(row.id)?.wholeUomId ?? null),
        basePrice: priced?.locationPrice ?? priced?.basePrice ?? null,
        basePriceBefore:
          before?.get(row.id)?.locationPrice ?? before?.get(row.id)?.basePrice ?? null,
        units: row.units.map((unit) => {
          const unitPrices = table.get(unit.id);
          const flag = flags.get(unit.id);
          return {
            id: unit.id,
            uomName: unit.uomName,
            uomCode: flag?.uomCode ?? null,
            factorToBase: unit.factorToBase,
            isBase: unit.isBase,
            isDefaultSales: flag?.isDefaultSales ?? false,
            barcodes: unit.barcodes,
            wholesale: unitPrices?.wholesale ?? null,
            basis: unitPrices?.wholesaleBasis ?? null,
          };
        }),
      };
    });
  }
}
