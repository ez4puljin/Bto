import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { PO_EDITABLE_STATUSES, type PoSupplierStatus } from '@tugeel/shared/procurement';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { decodeCursor, encodeCursor } from '../../../common/pagination/page';
import {
  CatalogService,
  type ProductStatus,
  ProductBulkService,
  ProductQueryService,
} from '../../catalog';
import {
  actorUserId,
  type AuthContext,
  AuditService,
  OrgService,
  UserNamesService,
} from '../../identity';
import { ProductLocationsService, StockQueryService } from '../../inventory';
import { ProductSuppliersService, SuppliersService } from '../../partners';
import {
  productNeverOrder,
  purchaseOrderLines,
  purchaseOrders,
  purchaseOrderSkips,
  purchaseOrderSuppliers,
} from '../schema';
import { type GridSaveResult, PurchaseOrderGridService } from './purchase-order-grid.service';
import {
  REORDER_TARGET_DAYS,
  type ReorderSuggestion,
  type ReorderUnit,
  ReorderControlService,
} from './reorder-control.service';
import { canWriteHome, editRight, lockOrderSupplier, ordererOf } from './support';

/** The catalog's right the product page deactivates a product with (ADR-0051). */
const CATALOG_MANAGE = 'catalog.products.manage';
/** The open orders the «Захиалах» dialog offers, newest first, at most. */
const ORDER_OPTIONS = 50;
/** One page of «Огт захиалахгүй бараа». */
export const NEVER_PAGE = 100;
/** Every never-ordered product at most, for the search. */
const NEVER_CAP = 100_000;

/** A unit of the product as the dialog offers it. */
export interface DecisionUnit {
  id: number;
  name: string;
  factor: Decimal;
  isBase: boolean;
}

/** An open order the product may be ordered on, or skipped in (ADR-0258). */
export interface DecisionOrder {
  orderId: number;
  orderNumber: string;
  orderDate: string;
  status: PoSupplierStatus;
  /** The product's line there now; null: not ordered. */
  line: { productUnitId: number; qty: Decimal } | null;
  /** «Энэ удаа захиалахгүй» there: its reason. */
  skipReason: string | null;
  /** May the caller change the product's cell there (the grid's rule)? */
  canEdit: boolean;
}

export interface DecisionOptions {
  productId: number;
  sku: string;
  name: string;
  mainSupplierId: number | null;
  mainSupplierName: string | null;
  homeWarehouseId: number | null;
  units: DecisionUnit[];
  /** The default purchase unit, the base unit when none is marked. */
  defaultUnitId: number;
  suggestion: ReorderSuggestion;
  orders: DecisionOrder[];
}

/** «Захиалах» or «Энэ удаа захиалахгүй» against the value the dialog opened with. */
export interface DecisionResult {
  applied: boolean;
  /** Someone changed the line since: what it holds now (nothing was written). */
  conflict: { productUnitId: number | null; qty: Decimal | null } | null;
  refused: GridSaveResult['refused'][number]['reason'] | null;
}

export interface NeverLocation {
  warehouseId: number;
  warehouseName: string;
  onHand: Decimal;
  reserved: Decimal;
  available: Decimal;
}

export interface NeverRow {
  productId: number;
  sku: string;
  name: string;
  status: ProductStatus;
  baseUnitName: string;
  reason: string;
  createdBy: number | null;
  createdByName: string | null;
  createdAt: Date;
  onHand: Decimal;
  reserved: Decimal;
  available: Decimal;
  /** Every location with a stock row of the product. */
  locations: NeverLocation[];
  /** Nothing on hand anywhere and still ACTIVE: «Идэвхгүй болгох» may be pressed. */
  canDeactivate: boolean;
}

const ZERO = new Decimal(0);

/**
 * The buyer's three decisions on the reorder window (ADR-0258, smart ordering phase 2): «Захиалах»
 * writes the product's line through the order grid's own save (its rights, scope, home, main
 * supplier and stale check); «Энэ удаа захиалахгүй» empties and locks the product's line in one
 * open order with a reason, until «Буцаах»; «Огт захиалахгүй» takes the product out of the window
 * for good, until «Сэргээх», and lets a product without stock anywhere be deactivated through the
 * catalog. Every decision is audited in its transaction; the order is locked as the grid locks it.
 */
@Injectable()
export class ReorderDecisionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly org: OrgService,
    private readonly userNames: UserNamesService,
    private readonly catalog: CatalogService,
    private readonly productQuery: ProductQueryService,
    private readonly bulk: ProductBulkService,
    private readonly links: ProductSuppliersService,
    private readonly suppliers: SuppliersService,
    private readonly locations: ProductLocationsService,
    private readonly stock: StockQueryService,
    private readonly grid: PurchaseOrderGridService,
    private readonly reorder: ReorderControlService,
  ) {}

  /**
   * What the «Захиалах» and «Энэ удаа захиалахгүй» dialogs offer: the product's units, its default
   * purchase unit, the suggestion over every location, and the open orders — not archived, with
   * the product's main supplier in an editable status — each with the product's line there.
   */
  async options(ctx: AuthContext, productId: number): Promise<DecisionOptions> {
    const product = await this.catalog.get(productId);
    const mainSupplierId = (await this.links.mainSupplierOf([productId])).get(productId) ?? null;
    const homeWarehouseId = (await this.locations.homeOf([productId])).get(productId) ?? null;
    const current = product.units.filter((unit) => unit.supersededAt === null);
    const units = current.map((unit) => ({
      id: unit.id,
      name: unit.uomName,
      factor: unit.factorToBase,
      isBase: unit.isBase,
    }));
    const preferred =
      current.find((unit) => unit.isDefaultPurchase) ?? current.find((unit) => unit.isBase);
    const defaultUnit: ReorderUnit | null = preferred
      ? { id: preferred.id, name: preferred.uomName, factor: preferred.factorToBase }
      : null;
    const company = await this.reorder.companyFigures([productId]);
    const suggestion = (await this.reorder.suggestionsOf(company)).get(productId) ?? {
      target: ZERO,
      targetDays: REORDER_TARGET_DAYS,
      overMax: false,
      qty: ZERO,
      base: ZERO,
      unit: null,
    };
    let orders: DecisionOrder[] = [];
    let mainSupplierName: string | null = null;
    if (mainSupplierId !== null) {
      mainSupplierName = (await this.suppliers.getMany([mainSupplierId]))[0]?.name ?? null;
      const rows = await this.db
        .select({
          orderSupplierId: purchaseOrderSuppliers.id,
          status: purchaseOrderSuppliers.status,
          orderId: purchaseOrders.id,
          orderNumber: purchaseOrders.number,
          orderDate: purchaseOrders.orderDate,
        })
        .from(purchaseOrderSuppliers)
        .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderSuppliers.orderId))
        .where(
          and(
            eq(purchaseOrderSuppliers.supplierId, mainSupplierId),
            inArray(purchaseOrderSuppliers.status, [...PO_EDITABLE_STATUSES]),
            isNull(purchaseOrders.archivedAt),
          ),
        )
        .orderBy(desc(purchaseOrders.id))
        .limit(ORDER_OPTIONS);
      const ids = rows.map((row) => row.orderSupplierId);
      const lines =
        ids.length === 0
          ? []
          : await this.db
              .select()
              .from(purchaseOrderLines)
              .where(
                and(
                  inArray(purchaseOrderLines.orderSupplierId, ids),
                  eq(purchaseOrderLines.productId, productId),
                ),
              );
      const skips =
        ids.length === 0
          ? []
          : await this.db
              .select()
              .from(purchaseOrderSkips)
              .where(
                and(
                  inArray(purchaseOrderSkips.orderSupplierId, ids),
                  eq(purchaseOrderSkips.productId, productId),
                ),
              );
      const lineOf = new Map(lines.map((line) => [line.orderSupplierId, line]));
      const skipOf = new Map(skips.map((skip) => [skip.orderSupplierId, skip.reason]));
      const ordererId = await ordererOf(this.db, mainSupplierId);
      orders = rows.map((row) => {
        const right = editRight(ctx, row.status, ordererId);
        const line = lineOf.get(row.orderSupplierId);
        return {
          orderId: row.orderId,
          orderNumber: row.orderNumber,
          orderDate: row.orderDate,
          status: row.status,
          line: line ? { productUnitId: line.productUnitId, qty: line.qty } : null,
          skipReason: skipOf.get(row.orderSupplierId) ?? null,
          canEdit:
            right !== null &&
            homeWarehouseId !== null &&
            (right.all || canWriteHome(ctx, homeWarehouseId)),
        };
      });
    }
    return {
      productId,
      sku: product.sku,
      name: product.name,
      mainSupplierId,
      mainSupplierName,
      homeWarehouseId,
      units,
      defaultUnitId: defaultUnit?.id ?? units[0]?.id ?? 0,
      suggestion,
      orders,
    };
  }

  /**
   * «Захиалах» (ADR-0258): the product's line in the order, from its main supplier, written by the
   * grid's own save — the same rights, scope, home and stale check — replacing the line the dialog
   * showed. A product not ordered this time there is 409 `PO_LINE_SKIPPED`.
   */
  async order(
    ctx: AuthContext,
    productId: number,
    input: {
      orderId: number;
      productUnitId: number;
      qty: Decimal;
      previous: { productUnitId: number; qty: Decimal } | null;
    },
  ): Promise<DecisionResult> {
    if (input.qty.lte(0)) throw invalid('qty', 'positive', 'a quantity above 0 is ordered');
    const supplierId = await this.mainSupplier(productId);
    const result = await this.grid.saveLines(ctx, input.orderId, supplierId, [
      {
        productId,
        field: 'ORDERED',
        productUnitId: input.productUnitId,
        qty: input.qty,
        previous: input.previous,
      },
    ]);
    const refused = result.refused[0]?.reason ?? null;
    if (refused === 'SKIPPED') {
      throw new AppError('PO_LINE_SKIPPED', `product ${productId} is not ordered this time`, {
        orderId: input.orderId,
        productId,
      });
    }
    const conflict = result.conflicts[0];
    return {
      applied: result.applied > 0,
      conflict: conflict ? { productUnitId: conflict.productUnitId, qty: conflict.qty } : null,
      refused,
    };
  }

  /**
   * «Энэ удаа захиалахгүй» (ADR-0258): in one open order the product's line is removed (against
   * the value the dialog showed) and its cell locked with the reason, under the grid's rule of who
   * edits the cell. Done again it changes the reason.
   */
  skip(
    ctx: AuthContext,
    productId: number,
    input: {
      orderId: number;
      reason: string;
      previous: { productUnitId: number; qty: Decimal } | null;
    },
  ): Promise<DecisionResult> {
    const reason = input.reason.trim();
    if (reason.length === 0) throw invalid('reason', 'required', 'a reason is required');
    return inTransaction(this.db, async (tx) => {
      const supplierId = await this.mainSupplier(productId, tx);
      const { supplier, right } = await this.lockEditable(ctx, tx, input.orderId, supplierId);
      const home = (await this.locations.homeOf([productId], tx)).get(productId);
      if (home === undefined) return { applied: false, conflict: null, refused: 'NO_HOME' };
      if (!right.all && !canWriteHome(ctx, home)) {
        return { applied: false, conflict: null, refused: 'SCOPE' };
      }
      const [line] = await tx
        .select()
        .from(purchaseOrderLines)
        .where(
          and(
            eq(purchaseOrderLines.orderSupplierId, supplier.id),
            eq(purchaseOrderLines.productId, productId),
          ),
        );
      const same =
        !line || !input.previous
          ? !line && !input.previous
          : line.productUnitId === input.previous.productUnitId &&
            line.qty.equals(input.previous.qty);
      if (!same) {
        return {
          applied: false,
          conflict: { productUnitId: line?.productUnitId ?? null, qty: line?.qty ?? null },
          refused: null,
        };
      }
      if (line) {
        await tx.delete(purchaseOrderLines).where(eq(purchaseOrderLines.id, line.id));
        await this.audit.record(tx, ctx, {
          action: 'UPDATE',
          entity: 'purchase_order_suppliers',
          entityId: supplier.id,
          before: line,
          after: { productId, line: null },
        });
      }
      const [before] = await tx
        .select()
        .from(purchaseOrderSkips)
        .where(
          and(
            eq(purchaseOrderSkips.orderSupplierId, supplier.id),
            eq(purchaseOrderSkips.productId, productId),
          ),
        );
      await tx
        .insert(purchaseOrderSkips)
        .values({ orderSupplierId: supplier.id, productId, reason, createdBy: actorUserId(ctx) })
        .onConflictDoUpdate({
          target: [purchaseOrderSkips.orderSupplierId, purchaseOrderSkips.productId],
          set: { reason, createdBy: actorUserId(ctx), createdAt: sql`now()` },
        });
      await this.audit.record(tx, ctx, {
        action: 'SKIP',
        entity: 'purchase_order_suppliers',
        entityId: supplier.id,
        before: before ?? null,
        after: { productId, reason },
      });
      await touchOrder(tx, input.orderId);
      return { applied: true, conflict: null, refused: null };
    });
  }

  /**
   * «Буцаах» of «Энэ удаа захиалахгүй» (ADR-0258): the cell is open again, by whoever may edit it
   * now. The skip is found by order and product, whichever supplier it was made for.
   */
  unskip(ctx: AuthContext, productId: number, orderId: number): Promise<void> {
    return inTransaction(this.db, async (tx) => {
      const [found] = await tx
        .select({ supplierId: purchaseOrderSuppliers.supplierId })
        .from(purchaseOrderSkips)
        .innerJoin(
          purchaseOrderSuppliers,
          eq(purchaseOrderSuppliers.id, purchaseOrderSkips.orderSupplierId),
        )
        .where(
          and(
            eq(purchaseOrderSuppliers.orderId, orderId),
            eq(purchaseOrderSkips.productId, productId),
          ),
        );
      if (!found) throw notFound('purchase order skip', productId);
      const { supplier, right } = await this.lockEditable(ctx, tx, orderId, found.supplierId);
      const home = (await this.locations.homeOf([productId], tx)).get(productId);
      if (!right.all && !canWriteHome(ctx, home)) {
        throw new AppError('FORBIDDEN', `product ${productId} is not in your warehouses`, {
          reason: 'SCOPE',
        });
      }
      const [removed] = await tx
        .delete(purchaseOrderSkips)
        .where(
          and(
            eq(purchaseOrderSkips.orderSupplierId, supplier.id),
            eq(purchaseOrderSkips.productId, productId),
          ),
        )
        .returning();
      if (!removed) throw notFound('purchase order skip', productId);
      await this.audit.record(tx, ctx, {
        action: 'UNSKIP',
        entity: 'purchase_order_suppliers',
        entityId: supplier.id,
        before: removed,
        after: { productId },
      });
      await touchOrder(tx, orderId);
    });
  }

  /** «Огт захиалахгүй» (ADR-0258): out of the window for good; done again it changes the reason. */
  neverOrder(ctx: AuthContext, productId: number, reasonText: string): Promise<void> {
    const reason = reasonText.trim();
    if (reason.length === 0) throw invalid('reason', 'required', 'a reason is required');
    return inTransaction(this.db, async (tx) => {
      if ((await this.catalog.getMany([productId], tx)).length === 0) {
        throw notFound('product', productId);
      }
      const [before] = await tx
        .select()
        .from(productNeverOrder)
        .where(eq(productNeverOrder.productId, productId))
        .for('update');
      await tx
        .insert(productNeverOrder)
        .values({ productId, reason, createdBy: actorUserId(ctx) })
        .onConflictDoUpdate({
          target: productNeverOrder.productId,
          set: { reason, createdBy: actorUserId(ctx), createdAt: sql`now()` },
        });
      await this.audit.record(tx, ctx, {
        action: before ? 'UPDATE' : 'CREATE',
        entity: 'product_never_order',
        entityId: productId,
        before: before ?? null,
        after: { productId, reason },
      });
    });
  }

  /** «Сэргээх» (ADR-0258): the product is suggested again. */
  restore(ctx: AuthContext, productId: number): Promise<void> {
    return inTransaction(this.db, async (tx) => {
      const [removed] = await tx
        .delete(productNeverOrder)
        .where(eq(productNeverOrder.productId, productId))
        .returning();
      if (!removed) throw notFound('never-ordered product', productId);
      await this.audit.record(tx, ctx, {
        action: 'DELETE',
        entity: 'product_never_order',
        entityId: productId,
        before: removed,
      });
    });
  }

  /**
   * «Огт захиалахгүй бараа» (ADR-0258): the products with their reason, who and when, newest first,
   * and every location's stock: on hand, reserved and free per location and in total.
   */
  async neverList(query: {
    q?: string;
    cursor?: string;
    limit?: number;
  }): Promise<{ data: NeverRow[]; nextCursor: string | null; total: number }> {
    let rows = await this.db
      .select()
      .from(productNeverOrder)
      .orderBy(desc(productNeverOrder.createdAt), desc(productNeverOrder.productId));
    const q = query.q?.trim();
    if (q && rows.length > 0) {
      const found = new Set(
        (
          await this.productQuery.index({ q, onlyIds: rows.map((row) => row.productId) }, NEVER_CAP)
        ).map((row) => row.id),
      );
      rows = rows.filter((row) => found.has(row.productId));
    }
    const limit = Math.min(query.limit ?? NEVER_PAGE, NEVER_PAGE);
    const after = decodeCursor(query.cursor);
    const offset =
      typeof after?.offset === 'number' && Number.isSafeInteger(after.offset) && after.offset > 0
        ? after.offset
        : 0;
    const page = rows.slice(offset, offset + limit);
    const ids = page.map((row) => row.productId);
    const [products, balances, names, warehouses] = await Promise.all([
      this.catalog.getMany(ids),
      this.stock.balancesOf(ids),
      this.userNames.namesOf(
        page.flatMap((row) => (row.createdBy === null ? [] : [row.createdBy])),
      ),
      this.org.listWarehouses(),
    ]);
    const productOf = new Map(products.map((product) => [product.id, product]));
    const warehouseName = new Map(warehouses.map((row) => [row.id, row.name]));
    const data = page.flatMap((row): NeverRow[] => {
      const product = productOf.get(row.productId);
      if (!product) return [];
      const locations = (balances.get(row.productId) ?? [])
        .filter((line) => !line.onHand.isZero() || !line.reserved.isZero())
        .map((line) => ({
          warehouseId: line.warehouseId,
          warehouseName: warehouseName.get(line.warehouseId) ?? String(line.warehouseId),
          onHand: line.onHand,
          reserved: line.reserved,
          available: line.available,
        }))
        .sort((a, b) => a.warehouseName.localeCompare(b.warehouseName));
      const sum = (pick: (line: NeverLocation) => Decimal) =>
        locations.reduce((total, line) => total.plus(pick(line)), ZERO);
      return [
        {
          productId: row.productId,
          sku: product.sku,
          name: product.name,
          status: product.status,
          baseUnitName: product.baseUnit.uomName,
          reason: row.reason,
          createdBy: row.createdBy,
          createdByName: row.createdBy === null ? null : (names.get(row.createdBy) ?? null),
          createdAt: row.createdAt,
          onHand: sum((line) => line.onHand),
          reserved: sum((line) => line.reserved),
          available: sum((line) => line.available),
          locations,
          canDeactivate:
            product.status === 'ACTIVE' && locations.every((line) => line.onHand.isZero()),
        },
      ];
    });
    return {
      data,
      nextCursor: offset + limit < rows.length ? encodeCursor({ offset: offset + limit }) : null,
      total: rows.length,
    };
  }

  /**
   * «Идэвхгүй болгох» of a never-ordered product (ADR-0258 #5): with the catalog's right, only when
   * nothing is on hand in any location (409 `PRODUCT_HAS_STOCK` otherwise). One transaction: the
   * catalog locks the product row, the balances are read under that lock, and the catalog sets it
   * INACTIVE and audits it. Every stock posting holds `FOR KEY SHARE` on the product from its first
   * ledger (or new balance) row to its commit, so a posting either commits before the read and is
   * seen, or waits until the product is INACTIVE. No `warehouse_stock` row is locked here: a
   * posting takes those before its ledger insert, so holding them after the product would deadlock
   * with it.
   */
  async deactivate(ctx: AuthContext, productId: number): Promise<void> {
    if (!ctx.permissions.has(CATALOG_MANAGE)) {
      throw new AppError('FORBIDDEN', 'products are deactivated by catalog managers', {
        permission: CATALOG_MANAGE,
      });
    }
    await inTransaction(this.db, async (tx) => {
      const [row] = await tx
        .select({ productId: productNeverOrder.productId })
        .from(productNeverOrder)
        .where(eq(productNeverOrder.productId, productId));
      if (!row) throw notFound('never-ordered product', productId);
      await this.bulk.setStatusInTx(tx, ctx, [productId], 'INACTIVE', async () => {
        // Read after the lock is granted: under READ COMMITTED this statement sees every posting
        // committed before it, and no posting of this product can commit until this transaction does.
        const held = (await this.stock.balancesOf([productId])).get(productId) ?? [];
        const stocked = held.filter((line) => !line.onHand.isZero());
        if (stocked.length > 0) {
          throw new AppError('PRODUCT_HAS_STOCK', `product ${productId} still has stock`, {
            productId,
            onHand: stocked.reduce((total, line) => total.plus(line.onHand), ZERO).toFixed(),
            warehouses: stocked.length,
          });
        }
      });
    });
  }

  // -------------------------------------------------------------------------------------------

  private async mainSupplier(productId: number, executor: Db | Tx = this.db): Promise<number> {
    const supplierId = (await this.links.mainSupplierOf([productId], executor)).get(productId);
    if (supplierId === undefined) {
      throw invalid('productId', 'supplier', 'the product has no main supplier');
    }
    return supplierId;
  }

  /** Locks the order and its suppliers; refuses an archived order or a cell the caller may not edit. */
  private async lockEditable(ctx: AuthContext, tx: Tx, orderId: number, supplierId: number) {
    const { order, supplier } = await lockOrderSupplier(tx, orderId, supplierId);
    if (order.archivedAt !== null) {
      throw new AppError('PO_NOT_EDITABLE', `order ${orderId} is archived`, {
        status: supplier.status,
        reason: 'ARCHIVED',
      });
    }
    const right = editRight(ctx, supplier.status, await ordererOf(tx, supplierId));
    if (right === null) {
      throw new AppError('PO_NOT_EDITABLE', `supplier ${supplierId} is not editable now`, {
        status: supplier.status,
        reason: supplier.status,
      });
    }
    return { order, supplier, right };
  }
}

async function touchOrder(tx: Tx, orderId: number): Promise<void> {
  await tx
    .update(purchaseOrders)
    .set({ updatedAt: sql`now()` })
    .where(eq(purchaseOrders.id, orderId));
}
