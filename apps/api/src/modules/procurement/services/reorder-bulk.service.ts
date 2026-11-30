import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import {
  MAX_PO_CHANGES,
  PO_EDITABLE_STATUSES,
  type PoSupplierStatus,
} from '@tugeel/shared/procurement';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { invalid, notFound } from '../../../common/errors/app-error';
import { CatalogService, UnitConversionService } from '../../catalog';
import type { AuthContext } from '../../identity';
import { SuppliersService } from '../../partners';
import {
  purchaseOrderLines,
  purchaseOrders,
  purchaseOrderSkips,
  purchaseOrderSuppliers,
} from '../schema';
import {
  type GridChange,
  type GridRefusalReason,
  PurchaseOrderGridService,
} from './purchase-order-grid.service';
import { businessMonth, PurchasePlansService } from './purchase-plans.service';
import { ReorderAlertsService } from './reorder-alerts.service';
import {
  byAttention,
  ReorderControlService,
  type ReorderStatus,
  type ReorderSuggestion,
} from './reorder-control.service';
import { canWriteHome, editRight, ordererOf, PRICES } from './support';

/** The open orders the dialog offers, newest first, at most (as «Захиалах», ADR-0258). */
const ORDER_OPTIONS = 50;

/** An open order holding the supplier in an editable status. */
export interface BulkOrder {
  orderId: number;
  orderNumber: string;
  orderDate: string;
  status: PoSupplierStatus;
  /** May the caller type this supplier's quantities there (the grid's rule)? */
  canEdit: boolean;
}

/** A product the dialog would add (ADR-0260). */
export interface BulkItem {
  productId: number;
  sku: string;
  name: string;
  status: Exclude<ReorderStatus, 'OK'>;
  daysLeft: Decimal | null;
  suggestion: ReorderSuggestion;
  /** The product's line in the chosen order now; null: none. */
  line: { productUnitId: number; unitName: string; qty: Decimal } | null;
  /** Why the caller may not write it there (the grid's rule); null: may. */
  blocked: 'NO_HOME' | 'SCOPE' | 'NOT_EDITABLE' | null;
  /**
   * The last purchase price of one suggested unit, MNT (ADR-0266): price readers only; null
   * without a price or without the right.
   */
  unitPrice: Decimal | null;
}

/**
 * The money beside the suggestions (ADR-0266), for price readers: this month's plan of the
 * supplier and what is left of it after the received and ordered, and its smallest order.
 */
export interface BulkMoney {
  plan: Decimal | null;
  /** plan − (received + ordered) this month; null without a plan. */
  planLeft: Decimal | null;
  minOrder: Decimal | null;
}

export interface BulkPreview {
  supplierId: number;
  supplierName: string;
  orders: BulkOrder[];
  /** The order the items were read for: the one asked, else the newest; null: none open. */
  orderId: number | null;
  items: BulkItem[];
  /** Null without `procurement.prices.read`. */
  money: BulkMoney | null;
}

/** One product as the dialog sends it, with the line it showed. */
export interface BulkLine {
  productId: number;
  productUnitId: number;
  qty: Decimal;
  previous: { productUnitId: number; qty: Decimal } | null;
}

/** Left as it was, by rule: a line already there, «Энэ удаа захиалахгүй», «Огт захиалахгүй». */
export type BulkSkipReason = 'EXISTS' | 'SKIPPED' | 'NEVER_ORDER';
/** Not written: the grid's refusals, or a line changed since the dialog opened. */
export type BulkRefusal = Exclude<GridRefusalReason, 'SKIPPED' | 'NO_LINE'> | 'CHANGED';

export interface BulkResult {
  added: number[];
  replaced: number[];
  skipped: { productId: number; reason: BulkSkipReason }[];
  refused: {
    productId: number;
    reason: BulkRefusal;
    /** CHANGED: what the line holds now. */
    current: { productUnitId: number | null; qty: Decimal | null } | null;
  }[];
}

/**
 * «Саналыг захиалгад нэмэх» (ADR-0260, smart ordering phase 4): every suggestion of one main
 * supplier into one open order at once. The preview lists the products the window has out or
 * running low over every location with a suggestion above 0, not never-ordered and not «Энэ удаа
 * захиалахгүй» in that order, each with its line there now. The save sends the chosen lines in
 * one request through the order grid's `saveLines` — its rights, write scope, home, main-supplier
 * and stale checks, in one transaction — leaving a line already there unless the buyer asked to
 * replace it, and answers what was added, replaced, left and refused.
 */
@Injectable()
export class ReorderBulkService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly catalog: CatalogService,
    private readonly units: UnitConversionService,
    private readonly suppliers: SuppliersService,
    private readonly grid: PurchaseOrderGridService,
    private readonly reorder: ReorderControlService,
    private readonly alerts: ReorderAlertsService,
    private readonly plans: PurchasePlansService,
  ) {}

  async preview(
    ctx: AuthContext,
    supplierId: number,
    orderId?: number,
    now: Date = new Date(),
  ): Promise<BulkPreview> {
    const [supplier] = await this.suppliers.getMany([supplierId]);
    if (!supplier) throw notFound('supplier', supplierId);
    const open = await this.db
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
          eq(purchaseOrderSuppliers.supplierId, supplierId),
          inArray(purchaseOrderSuppliers.status, [...PO_EDITABLE_STATUSES]),
          isNull(purchaseOrders.archivedAt),
        ),
      )
      .orderBy(desc(purchaseOrders.id))
      .limit(ORDER_OPTIONS);
    const ordererId = await ordererOf(this.db, supplierId);
    const orders: BulkOrder[] = open.map((row) => ({
      orderId: row.orderId,
      orderNumber: row.orderNumber,
      orderDate: row.orderDate,
      status: row.status,
      canEdit: editRight(ctx, row.status, ordererId) !== null,
    }));
    const chosen = orderId === undefined ? open[0] : open.find((row) => row.orderId === orderId);
    if (orderId !== undefined && !chosen) {
      throw invalid('orderId', 'open', 'not an open order of this supplier in an editable status');
    }
    const prices = ctx.permissions.has(PRICES);
    let money: BulkMoney | null = null;
    if (prices) {
      const [row] = (await this.plans.month(ctx, businessMonth(now), supplierId)).rows;
      const plan = row?.plan ?? null;
      money = {
        plan,
        planLeft: plan === null || !row ? null : plan.minus(row.total),
        minOrder: row?.minOrder ?? null,
      };
    }
    const base = { supplierId, supplierName: supplier.name, orders, money };
    if (!chosen) return { ...base, orderId: null, items: [] };

    const window = await this.reorder.window({ supplierId }, now);
    const skipped = new Set(
      (
        await this.db
          .select({ productId: purchaseOrderSkips.productId })
          .from(purchaseOrderSkips)
          .where(eq(purchaseOrderSkips.orderSupplierId, chosen.orderSupplierId))
      ).map((row) => row.productId),
    );
    const wanted = window.rows
      .filter((row) => row.figures.status !== 'OK' && !skipped.has(row.productId))
      .sort(byAttention(window.order));
    const ids = wanted.map((row) => row.productId);
    const suggestions = await this.reorder.suggestionsOf(
      await this.reorder.companyFigures(ids, now),
    );
    const offered = wanted.filter((row) => {
      const suggestion = suggestions.get(row.productId);
      return suggestion !== undefined && suggestion.unit !== null && suggestion.qty.gt(0);
    });
    const offeredIds = offered.map((row) => row.productId);
    const lines =
      offeredIds.length === 0
        ? []
        : await this.db
            .select()
            .from(purchaseOrderLines)
            .where(
              and(
                eq(purchaseOrderLines.orderSupplierId, chosen.orderSupplierId),
                inArray(purchaseOrderLines.productId, offeredIds),
              ),
            );
    const lineOf = new Map(lines.map((line) => [line.productId, line]));
    const [products, unitNames] = await Promise.all([
      this.catalog.getMany(offeredIds),
      this.units.describe([...new Set(lines.map((line) => line.productUnitId))]),
    ]);
    const productOf = new Map(products.map((product) => [product.id, product]));
    const basePrices = prices
      ? await this.plans.lastBasePrices(offeredIds)
      : new Map<number, Decimal>();
    const right = editRight(ctx, chosen.status, ordererId);
    const items = offered.flatMap((row): BulkItem[] => {
      const product = productOf.get(row.productId);
      const suggestion = suggestions.get(row.productId);
      if (!product || !suggestion || row.figures.status === 'OK') return [];
      const line = lineOf.get(row.productId);
      const home = window.homes.get(row.productId);
      return [
        {
          productId: row.productId,
          sku: product.sku,
          name: product.name,
          status: row.figures.status,
          daysLeft: row.figures.daysLeft,
          suggestion,
          unitPrice: (() => {
            const price = basePrices.get(row.productId);
            return price && suggestion.unit
              ? price.times(suggestion.unit.factor).toDecimalPlaces(2)
              : null;
          })(),
          line: line
            ? {
                productUnitId: line.productUnitId,
                unitName: unitNames.get(line.productUnitId)?.uomName ?? '',
                qty: line.qty,
              }
            : null,
          blocked:
            right === null
              ? 'NOT_EDITABLE'
              : home === undefined
                ? 'NO_HOME'
                : !right.all && !canWriteHome(ctx, home)
                  ? 'SCOPE'
                  : null,
        },
      ];
    });
    return { ...base, orderId: chosen.orderId, items };
  }

  /**
   * «Нэмэх»: the chosen lines into the order in one request. A line the dialog showed is left
   * (`EXISTS`) unless `replace`; a never-ordered product is left (`NEVER_ORDER`); the rest go
   * through the grid's save, whose refusals and stale conflicts come back per product.
   */
  async add(
    ctx: AuthContext,
    supplierId: number,
    input: { orderId: number; replace: boolean; lines: readonly BulkLine[] },
  ): Promise<BulkResult> {
    if (input.lines.length === 0) throw invalid('lines', 'min', 'at least one product');
    if (input.lines.length > MAX_PO_CHANGES) {
      throw invalid('lines', 'max', `at most ${MAX_PO_CHANGES} products at once`);
    }
    const productIds = input.lines.map((line) => line.productId);
    if (new Set(productIds).size !== productIds.length) {
      throw invalid('lines', 'unique', 'one line per product');
    }
    if (input.lines.some((line) => line.qty.lte(0))) {
      throw invalid('lines', 'qty', 'a quantity above 0 is added');
    }
    const never = await this.reorder.neverOrdered();
    const result: BulkResult = { added: [], replaced: [], skipped: [], refused: [] };
    const changes: GridChange[] = [];
    for (const line of input.lines) {
      if (never.has(line.productId)) {
        result.skipped.push({ productId: line.productId, reason: 'NEVER_ORDER' });
      } else if (line.previous !== null && !input.replace) {
        result.skipped.push({ productId: line.productId, reason: 'EXISTS' });
      } else {
        changes.push({
          productId: line.productId,
          field: 'ORDERED',
          productUnitId: line.productUnitId,
          qty: line.qty,
          previous: line.previous,
        });
      }
    }
    if (changes.length === 0) return result;
    const saved = await this.grid.saveLines(ctx, input.orderId, supplierId, changes);
    const refusedOf = new Map(saved.refused.map((row) => [row.productId, row.reason]));
    const conflictOf = new Map(saved.conflicts.map((row) => [row.productId, row]));
    for (const change of changes) {
      const refusal = refusedOf.get(change.productId);
      const conflict = conflictOf.get(change.productId);
      if (refusal === 'SKIPPED') {
        result.skipped.push({ productId: change.productId, reason: 'SKIPPED' });
      } else if (refusal !== undefined && refusal !== 'NO_LINE') {
        result.refused.push({ productId: change.productId, reason: refusal, current: null });
      } else if (conflict) {
        result.refused.push({
          productId: change.productId,
          reason: 'CHANGED',
          current: { productUnitId: conflict.productUnitId, qty: conflict.qty },
        });
      } else if (change.previous === null) {
        result.added.push(change.productId);
      } else {
        result.replaced.push(change.productId);
      }
    }
    if (result.added.length > 0 || result.replaced.length > 0) this.alerts.forget();
    return result;
  }
}
