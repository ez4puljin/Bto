import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { type PoSupplierStatus } from '@tugeel/shared/procurement';
import { addDays, addMonths, businessDate } from '@tugeel/shared/time';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { type AuthContext, actorUserId, AuditService } from '../../identity';
import { ReceiptsService } from '../../inventory';
import { SuppliersService } from '../../partners';
import {
  purchaseOrderLines,
  purchaseOrders,
  purchaseOrderSuppliers,
  purchasePlans,
  supplierOrderRules,
} from '../schema';
import { MANAGE } from './support';

/** A month written `YYYY-MM`. */
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
/** The order-supplier statuses whose goods count as ordered, not yet received (ADR-0259). */
const ORDERED_STATUSES: readonly PoSupplierStatus[] = [
  'PREPARING',
  'SENT',
  'SHIPPING',
  'IN_TRANSIT',
  'ARRIVED',
];
/** From these on a typed shipped quantity replaces the ordered one, as on the way does. */
const SHIPPED_STATUSES: readonly PoSupplierStatus[] = ['SHIPPING', 'IN_TRANSIT', 'ARRIVED'];
/** Lookups by id go in slices this long. */
const SLICE = 5_000;
/** Receipts read per page while summing a month. */
const RECEIPT_PAGE = 200;
const ZERO = new Decimal(0);

/** One supplier's month on «Худалдан авалтын төлөвлөгөө» (ADR-0259). */
export interface PlanRow {
  supplierId: number;
  supplierCode: string;
  supplierName: string;
  /** The plan, MNT; null: «Сарын төлөвлөгөө оруулаагүй». */
  plan: Decimal | null;
  /** Σ of its posted goods receipts dated in the month, as the receipts list shows them. */
  received: Decimal;
  /** Σ of its open order suppliers not yet received, counted in the month of their delivery. */
  ordered: Decimal;
  /** received + ordered. */
  total: Decimal;
  /** received ÷ plan, %, 1 decimal; null without a plan above 0. */
  receivedPct: Decimal | null;
  /** (received + ordered) ÷ plan, %. */
  totalPct: Decimal | null;
  /** The supplier's smallest order, MNT (ADR-0266); null: none entered. */
  minOrder: Decimal | null;
}

export interface PlanMonth {
  month: string;
  rows: PlanRow[];
  /** The sums of the rows; percentages over the summed plans. */
  totals: Omit<PlanRow, 'supplierId' | 'supplierCode' | 'supplierName' | 'minOrder'>;
  /** May enter and change the plans (managers). */
  canEdit: boolean;
}

export interface PlanSetResult {
  supplierId: number;
  month: string;
  plan: Decimal | null;
}

/** A month's percentage of a plan; null without a plan above 0. */
function pct(value: Decimal, plan: Decimal | null): Decimal | null {
  if (plan === null || plan.lte(0)) return null;
  return value.times(100).div(plan).toDecimalPlaces(1);
}

export function assertMonth(month: string): void {
  if (!MONTH.test(month)) throw invalid('month', 'format', 'a month is written YYYY-MM');
}

/** The Ulaanbaatar month of an instant, `YYYY-MM`. */
export function businessMonth(at: Date = new Date()): string {
  return businessDate(at).slice(0, 7);
}

/** The month before a `YYYY-MM` month. */
export function previousMonth(month: string): string {
  return addMonths(`${month}-01`, -1).slice(0, 7);
}

/**
 * «Худалдан авалтын төлөвлөгөө» (ADR-0259, owner 2026-11-30): a monthly amount per supplier and its
 * fulfilment — what was received (posted goods receipts of the supplier dated in the month, at the
 * amount the receipts list shows) and what is ordered (open order suppliers before «Нягтлан
 * шалгаж», orders not archived: each line's quantity — shipped once typed from «Ачигдаж байна» on —
 * × the product's last purchase price per base unit, counted in the Ulaanbaatar month of its
 * expected delivery, else of its order date). Viewing is for price readers; managers enter the
 * plans, every change audited.
 */
@Injectable()
export class PurchasePlansService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly suppliers: SuppliersService,
    private readonly receipts: ReceiptsService,
  ) {}

  /**
   * The month's rows: every ACTIVE supplier with a plan or any purchase in it, by name; with
   * `supplierId`, that supplier's row alone (always, even without anything).
   */
  async month(ctx: AuthContext, month: string, supplierId?: number): Promise<PlanMonth> {
    assertMonth(month);
    const plans = new Map(
      (
        await this.db
          .select({ supplierId: purchasePlans.supplierId, amount: purchasePlans.amount })
          .from(purchasePlans)
          .where(
            and(
              eq(purchasePlans.month, month),
              supplierId === undefined ? undefined : eq(purchasePlans.supplierId, supplierId),
            ),
          )
      ).map((row) => [row.supplierId, row.amount]),
    );
    const received = await this.receivedIn(month, supplierId);
    const ordered = await this.orderedIn(month, supplierId);
    const minOrders = await this.minOrdersOf(supplierId === undefined ? undefined : [supplierId]);
    const ids = new Set<number>([...plans.keys(), ...received.keys(), ...ordered.keys()]);
    if (supplierId !== undefined) ids.add(supplierId);
    const suppliers = (await this.suppliers.getMany([...ids])).filter(
      (row) => row.status === 'ACTIVE' || row.id === supplierId,
    );
    if (supplierId !== undefined && suppliers.length === 0) throw notFound('supplier', supplierId);
    const rows: PlanRow[] = suppliers
      .map((supplier) => {
        const plan = plans.get(supplier.id) ?? null;
        const got = received.get(supplier.id) ?? ZERO;
        const open = ordered.get(supplier.id) ?? ZERO;
        const total = got.plus(open);
        return {
          supplierId: supplier.id,
          supplierCode: supplier.code,
          supplierName: supplier.name,
          plan,
          received: got,
          ordered: open,
          total,
          receivedPct: pct(got, plan),
          totalPct: pct(total, plan),
          minOrder: minOrders.get(supplier.id) ?? null,
        };
      })
      .sort((a, b) => a.supplierName.localeCompare(b.supplierName));
    const sum = (pick: (row: PlanRow) => Decimal) =>
      rows.reduce((acc, row) => acc.plus(pick(row)), ZERO);
    const planned = rows.some((row) => row.plan !== null) ? sum((row) => row.plan ?? ZERO) : null;
    const totalReceived = sum((row) => row.received);
    const totalOrdered = sum((row) => row.ordered);
    const total = totalReceived.plus(totalOrdered);
    return {
      month,
      rows,
      totals: {
        plan: planned,
        received: totalReceived,
        ordered: totalOrdered,
        total,
        receivedPct: pct(totalReceived, planned),
        totalPct: pct(total, planned),
      },
      canEdit: ctx.permissions.has(MANAGE),
    };
  }

  /** Enters, changes or (null) removes one supplier's plan for a month; managers only. */
  set(
    ctx: AuthContext,
    supplierId: number,
    month: string,
    amount: Decimal | null,
  ): Promise<PlanSetResult> {
    assertManager(ctx);
    assertMonth(month);
    if (amount !== null && (amount.lt(0) || amount.decimalPlaces() > 2)) {
      throw invalid('amount', 'min', 'a plan is an amount of at least 0 with at most 2 decimals');
    }
    return inTransaction(this.db, async (tx) => {
      const [supplier] = await this.suppliers.getMany([supplierId], tx);
      if (!supplier) throw notFound('supplier', supplierId);
      const [current] = await tx
        .select()
        .from(purchasePlans)
        .where(and(eq(purchasePlans.supplierId, supplierId), eq(purchasePlans.month, month)))
        .for('update');
      const entityId = `${supplierId}:${month}`;
      if (amount === null) {
        if (current) {
          await tx
            .delete(purchasePlans)
            .where(and(eq(purchasePlans.supplierId, supplierId), eq(purchasePlans.month, month)));
          await this.audit.record(tx, ctx, {
            action: 'DELETE',
            entity: 'purchase_plans',
            entityId,
            before: { supplierId, month, amount: current.amount.toFixed(2) },
          });
        }
        return { supplierId, month, plan: null };
      }
      if (current) {
        if (!current.amount.equals(amount)) {
          await tx
            .update(purchasePlans)
            .set({ amount, updatedBy: actorUserId(ctx), updatedAt: sql`now()` })
            .where(and(eq(purchasePlans.supplierId, supplierId), eq(purchasePlans.month, month)));
          await this.audit.record(tx, ctx, {
            action: 'UPDATE',
            entity: 'purchase_plans',
            entityId,
            before: { amount: current.amount.toFixed(2) },
            after: { amount: amount.toFixed(2) },
          });
        }
      } else {
        await tx.insert(purchasePlans).values({
          supplierId,
          month,
          amount,
          createdBy: actorUserId(ctx),
          updatedBy: actorUserId(ctx),
        });
        await this.audit.record(tx, ctx, {
          action: 'CREATE',
          entity: 'purchase_plans',
          entityId,
          after: { supplierId, month, amount: amount.toFixed(2) },
        });
      }
      return { supplierId, month, plan: amount };
    });
  }

  /** Each supplier's smallest order (ADR-0266); `undefined`: every supplier with one. */
  async minOrdersOf(supplierIds?: readonly number[]): Promise<Map<number, Decimal>> {
    if (supplierIds !== undefined && supplierIds.length === 0) return new Map();
    const rows = await this.db
      .select({
        supplierId: supplierOrderRules.supplierId,
        amount: supplierOrderRules.minOrderAmount,
      })
      .from(supplierOrderRules)
      .where(
        supplierIds === undefined
          ? undefined
          : inArray(supplierOrderRules.supplierId, [...supplierIds]),
      );
    return new Map(rows.map((row) => [row.supplierId, row.amount]));
  }

  /**
   * Enters, changes or (null) removes a supplier's smallest order, MNT (ADR-0266); managers only,
   * audited as `CREATE` / `UPDATE` / `DELETE supplier_order_rules`.
   */
  setMinOrder(
    ctx: AuthContext,
    supplierId: number,
    amount: Decimal | null,
  ): Promise<{ supplierId: number; minOrder: Decimal | null }> {
    assertManager(ctx);
    if (amount !== null && (amount.lt(0) || amount.decimalPlaces() > 2)) {
      throw invalid('amount', 'min', 'an amount of at least 0 with at most 2 decimals');
    }
    return inTransaction(this.db, async (tx) => {
      const [supplier] = await this.suppliers.getMany([supplierId], tx);
      if (!supplier) throw notFound('supplier', supplierId);
      const [current] = await tx
        .select()
        .from(supplierOrderRules)
        .where(eq(supplierOrderRules.supplierId, supplierId))
        .for('update');
      const entityId = String(supplierId);
      if (amount === null || amount.isZero()) {
        if (current) {
          await tx.delete(supplierOrderRules).where(eq(supplierOrderRules.supplierId, supplierId));
          await this.audit.record(tx, ctx, {
            action: 'DELETE',
            entity: 'supplier_order_rules',
            entityId,
            before: { minOrderAmount: current.minOrderAmount.toFixed(2) },
          });
        }
        return { supplierId, minOrder: null };
      }
      if (current) {
        if (!current.minOrderAmount.equals(amount)) {
          await tx
            .update(supplierOrderRules)
            .set({ minOrderAmount: amount, updatedBy: actorUserId(ctx), updatedAt: sql`now()` })
            .where(eq(supplierOrderRules.supplierId, supplierId));
          await this.audit.record(tx, ctx, {
            action: 'UPDATE',
            entity: 'supplier_order_rules',
            entityId,
            before: { minOrderAmount: current.minOrderAmount.toFixed(2) },
            after: { minOrderAmount: amount.toFixed(2) },
          });
        }
      } else {
        await tx.insert(supplierOrderRules).values({
          supplierId,
          minOrderAmount: amount,
          createdBy: actorUserId(ctx),
          updatedBy: actorUserId(ctx),
        });
        await this.audit.record(tx, ctx, {
          action: 'CREATE',
          entity: 'supplier_order_rules',
          entityId,
          after: { supplierId, minOrderAmount: amount.toFixed(2) },
        });
      }
      return { supplierId, minOrder: amount };
    });
  }

  /** The last purchase price per base unit of each product (the plan's «Захиалсан» uses it). */
  async lastBasePrices(productIds: readonly number[]): Promise<Map<number, Decimal>> {
    return new Map(
      (await this.receipts.lastPrices(productIds)).map((price) => [
        price.productId,
        price.basePrice,
      ]),
    );
  }

  /**
   * «Хуулах»: the previous month's plans into `month` for the suppliers that have none there yet
   * (a plan already entered is kept); managers only. Answers how many were copied.
   */
  copyPrevious(ctx: AuthContext, month: string): Promise<{ copied: number; from: string }> {
    assertManager(ctx);
    assertMonth(month);
    const from = previousMonth(month);
    return inTransaction(this.db, async (tx) => {
      const source = await tx.select().from(purchasePlans).where(eq(purchasePlans.month, from));
      const existing = new Set(
        (
          await tx
            .select({ supplierId: purchasePlans.supplierId })
            .from(purchasePlans)
            .where(eq(purchasePlans.month, month))
            .for('update')
        ).map((row) => row.supplierId),
      );
      const fresh = source.filter((row) => !existing.has(row.supplierId));
      if (fresh.length === 0) return { copied: 0, from };
      const inserted = await tx
        .insert(purchasePlans)
        .values(
          fresh.map((row) => ({
            supplierId: row.supplierId,
            month,
            amount: row.amount,
            createdBy: actorUserId(ctx),
            updatedBy: actorUserId(ctx),
          })),
        )
        .onConflictDoNothing()
        .returning();
      for (const row of inserted) {
        await this.audit.record(tx, ctx, {
          action: 'CREATE',
          entity: 'purchase_plans',
          entityId: `${row.supplierId}:${month}`,
          after: {
            supplierId: row.supplierId,
            month,
            amount: row.amount.toFixed(2),
            copiedFrom: from,
          },
        });
      }
      return { copied: inserted.length, from };
    });
  }

  /** Σ per supplier of the posted receipts dated in the month (the receipts list's amount). */
  private async receivedIn(month: string, supplierId?: number): Promise<Map<number, Decimal>> {
    const result = new Map<number, Decimal>();
    const from = `${month}-01`;
    // The list's `to` is inclusive: the month's last day.
    const to = addDays(addMonths(from, 1), -1);
    let cursor: string | undefined;
    do {
      const page = await this.receipts.list({
        status: 'POSTED',
        from,
        to,
        ...(supplierId === undefined ? {} : { supplierId }),
        ...(cursor === undefined ? {} : { cursor }),
        limit: RECEIPT_PAGE,
      });
      for (const row of page.data) {
        if (row.netAmount === null) continue;
        result.set(row.supplierId, (result.get(row.supplierId) ?? ZERO).plus(row.netAmount));
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return result;
  }

  /**
   * Σ per supplier of what its open order suppliers still bring (ADR-0259): before «Нягтлан
   * шалгаж», orders not archived, in the month of the expected delivery (else the order date).
   */
  private async orderedIn(month: string, supplierId?: number): Promise<Map<number, Decimal>> {
    const result = new Map<number, Decimal>();
    const open = await this.db
      .select({
        id: purchaseOrderSuppliers.id,
        supplierId: purchaseOrderSuppliers.supplierId,
        status: purchaseOrderSuppliers.status,
        expectedDeliveryAt: purchaseOrderSuppliers.expectedDeliveryAt,
        orderDate: purchaseOrders.orderDate,
      })
      .from(purchaseOrderSuppliers)
      .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderSuppliers.orderId))
      .where(
        and(
          inArray(purchaseOrderSuppliers.status, [...ORDERED_STATUSES]),
          isNull(purchaseOrders.archivedAt),
          supplierId === undefined ? undefined : eq(purchaseOrderSuppliers.supplierId, supplierId),
        ),
      );
    const counted = open.filter(
      (row) =>
        (row.expectedDeliveryAt === null
          ? row.orderDate.slice(0, 7)
          : businessMonth(row.expectedDeliveryAt)) === month,
    );
    if (counted.length === 0) return result;
    const byRow = new Map(counted.map((row) => [row.id, row]));
    const lines: { orderSupplierId: number; productId: number; qtyBase: Decimal }[] = [];
    const rowIds = [...byRow.keys()];
    for (let at = 0; at < rowIds.length; at += SLICE) {
      const slice = await this.db
        .select({
          orderSupplierId: purchaseOrderLines.orderSupplierId,
          productId: purchaseOrderLines.productId,
          qtyBase: purchaseOrderLines.qtyBase,
          shippedQty: purchaseOrderLines.shippedQty,
          factor: purchaseOrderLines.factorSnapshot,
        })
        .from(purchaseOrderLines)
        .where(inArray(purchaseOrderLines.orderSupplierId, rowIds.slice(at, at + SLICE)));
      for (const line of slice) {
        const row = byRow.get(line.orderSupplierId);
        const shipped =
          row !== undefined && SHIPPED_STATUSES.includes(row.status) && line.shippedQty !== null;
        lines.push({
          orderSupplierId: line.orderSupplierId,
          productId: line.productId,
          qtyBase:
            shipped && line.shippedQty !== null
              ? line.shippedQty.times(line.factor).toDecimalPlaces(3)
              : line.qtyBase,
        });
      }
    }
    const prices = new Map(
      (await this.receipts.lastPrices(lines.map((line) => line.productId))).map((price) => [
        price.productId,
        price.basePrice,
      ]),
    );
    for (const line of lines) {
      const price = prices.get(line.productId);
      const row = byRow.get(line.orderSupplierId);
      if (!price || !row) continue;
      result.set(
        row.supplierId,
        (result.get(row.supplierId) ?? ZERO).plus(price.times(line.qtyBase)),
      );
    }
    for (const [id, value] of result) result.set(id, value.toDecimalPlaces(2));
    return result;
  }
}

function assertManager(ctx: AuthContext): void {
  if (!ctx.permissions.has(MANAGE)) {
    throw new AppError('FORBIDDEN', 'purchase plans are entered by managers', {
      permission: MANAGE,
    });
  }
}
