import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { addDays, businessDate, businessInstant } from '@tugeel/shared/time';
import { and, asc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { CatalogService, UnitConversionService } from '../../catalog';
import { actorUserId, type AuthContext, AuditService } from '../../identity';
import { SuppliersService } from '../../partners';
import {
  purchaseOrderLines,
  purchaseOrderLoadLines,
  purchaseOrderLoads,
  purchaseOrders,
  purchaseOrderSuppliers,
  trucks,
} from '../schema';
import { assertManage, lockOrderSupplier } from './support';
import { ReorderControlService, type StockUrgency } from './reorder-control.service';

export interface Truck {
  id: number;
  name: string;
  plate: string | null;
  capacityKg: Decimal | null;
  isActive: boolean;
}

export interface TruckInput {
  name: string;
  plate: string | null;
  capacityKg: Decimal | null;
}

/** A quantity of one order line riding on a load, in the line's own unit (boxes). */
export interface OrderLoadItem {
  lineId: number;
  supplierId: number;
  productId: number;
  qty: Decimal;
}

/**
 * A truck's planned load on one delivery day (ADR-0259): every load line on the truck whose order
 * supplier is expected that Ulaanbaatar day, across all orders (`date` null: this order's load
 * alone, its suppliers without a day). Products without a weight count 0 and are counted apart.
 */
export interface TruckDayPlan {
  date: string | null;
  capacityKg: Decimal | null;
  plannedKg: Decimal;
  /** capacity − planned; null without a capacity. */
  leftKg: Decimal | null;
  over: boolean;
  /** Products on it without a weight («Жингүй бараа»). */
  unweighted: number;
}

/** The picker's figures for one supplier and one truck (ADR-0259). */
export interface SupplierTruckPlan extends TruckDayPlan {
  truckId: number;
  truckName: string;
  /** What this supplier would carry on the truck once chosen. */
  supplierKg: Decimal;
}

export interface OrderLoad {
  id: number;
  orderId: number;
  truckId: number;
  truckName: string;
  /** The truck's trip on this order, 1, 2, … (ADR-0308). */
  trip: number;
  plate: string | null;
  capacityKg: Decimal | null;
  /** The truck was deactivated meanwhile; the load keeps its name. */
  truckActive: boolean;
  note: string | null;
  /** What this load itself carries, kg (ADR-0308), and its products without a weight. */
  kg: Decimal;
  unweighted: number;
  items: OrderLoadItem[];
  /** The truck's planned weight on each delivery day of the suppliers riding on it (ADR-0259). */
  days: TruckDayPlan[];
}

/** What the dispatcher puts on a load: a quantity of a supplier's product (0 takes it off). */
export interface LoadLineInput {
  supplierId: number;
  productId: number;
  qty: Decimal;
}

export interface LoadLinesQuery {
  q?: string;
  supplierId?: number;
  /** Only lines with something still off every truck. */
  unassigned?: boolean;
  /** URGENCY (ADR-0308): «Дууссан» first, then «Дуусаж буй» by days left, then the rest. */
  sort?: 'NAME' | 'URGENCY';
  cursor?: string;
  limit?: number;
}

/** One order line as the loading screen reads it (ADR-0122): ordered, on which trucks, remaining. */
export interface LoadLineView {
  lineId: number;
  supplierId: number;
  supplierName: string;
  productId: number;
  sku: string;
  productName: string;
  unitName: string;
  /** Ordered, in the line's unit. */
  qty: Decimal;
  factor: Decimal;
  /** Weight of one line unit, kg (null without a product weight). */
  unitWeightKg: Decimal | null;
  loads: { loadId: number; qty: Decimal }[];
  remaining: Decimal;
  /** How urgently the shelves need it now (ADR-0308). */
  urgency: StockUrgency | null;
}

export interface LoadLinesPage {
  data: LoadLineView[];
  nextCursor: string | null;
  total: number;
}

/** Load lines read per page at most. */
export const LOAD_LINES_PAGE = 200;
const URGENCY_RANK = { OUT: 0, LOW: 1, OK: 2 } as const;

/** «Дууссан» first, then «Дуусаж буй» by fewest days left (none last), then the rest (ADR-0308). */
function byUrgency(a: StockUrgency | null, b: StockUrgency | null): number {
  const rank = URGENCY_RANK[a?.status ?? 'OK'] - URGENCY_RANK[b?.status ?? 'OK'];
  if (rank !== 0) return rank;
  if (a?.status !== 'LOW' || b?.status !== 'LOW') return 0;
  if (a.daysLeft === null) return b.daysLeft === null ? 0 : 1;
  if (b.daysLeft === null) return -1;
  return a.daysLeft.comparedTo(b.daysLeft);
}

/** Trips of one truck on one order at most (ADR-0308; the table's check). */
const MAX_TRIPS = 20;
/** Lines written in one call at most. */
const MAX_LOAD_CHANGES = 500;

/**
 * The company's trucks and the loads of a purchase order (owner 2026-10-30, after Butenorgil's
 * «Машины ачилт», ADR-0121; by line since ADR-0122): a manager names a truck on an order, which
 * makes a load, and puts quantities of the suppliers' lines on it — a whole supplier at once, or
 * some of its lines, or a part of a line, so one supplier's goods may ride on several trucks.
 * Nothing here moves stock, money or a status: the loads are the dispatcher's plan.
 */
@Injectable()
export class OrderLoadsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly catalog: CatalogService,
    private readonly units: UnitConversionService,
    private readonly suppliers: SuppliersService,
    private readonly reorder: ReorderControlService,
  ) {}

  async trucks(includeInactive = false, executor: Db | Tx = this.db): Promise<Truck[]> {
    const rows = await executor
      .select()
      .from(trucks)
      .where(includeInactive ? undefined : eq(trucks.isActive, true))
      .orderBy(asc(trucks.name));
    return rows.map(truckOf);
  }

  createTruck(ctx: AuthContext, input: TruckInput): Promise<Truck> {
    assertManage(ctx);
    return inTransaction(this.db, async (tx) => {
      const [taken] = await tx
        .select({ id: trucks.id })
        .from(trucks)
        .where(eq(trucks.name, input.name));
      if (taken) throw invalid('name', 'unique', 'a truck of this name exists');
      const [row] = await tx
        .insert(trucks)
        .values({ name: input.name, plate: input.plate, capacityKg: input.capacityKg })
        .returning();
      if (!row) throw new Error('truck insert returned nothing');
      await this.audit.record(tx, ctx, {
        action: 'CREATE',
        entity: 'trucks',
        entityId: row.id,
        after: row,
      });
      return truckOf(row);
    });
  }

  updateTruck(
    ctx: AuthContext,
    id: number,
    patch: Partial<TruckInput> & { isActive?: boolean },
  ): Promise<Truck> {
    assertManage(ctx);
    return inTransaction(this.db, async (tx) => {
      const [before] = await tx.select().from(trucks).where(eq(trucks.id, id)).for('update');
      if (!before) throw notFound('truck', id);
      if (patch.name !== undefined && patch.name !== before.name) {
        const [taken] = await tx
          .select({ id: trucks.id })
          .from(trucks)
          .where(eq(trucks.name, patch.name));
        if (taken) throw invalid('name', 'unique', 'a truck of this name exists');
      }
      const [row] = await tx
        .update(trucks)
        .set({
          ...(patch.name === undefined ? {} : { name: patch.name }),
          ...(patch.plate === undefined ? {} : { plate: patch.plate }),
          ...(patch.capacityKg === undefined ? {} : { capacityKg: patch.capacityKg }),
          ...(patch.isActive === undefined ? {} : { isActive: patch.isActive }),
          updatedAt: sql`now()`,
        })
        .where(eq(trucks.id, id))
        .returning();
      if (!row) throw notFound('truck', id);
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'trucks',
        entityId: id,
        before,
        after: row,
      });
      return truckOf(row);
    });
  }

  /** The order's loads with their trucks and what rides on each, oldest first. */
  async loadsOf(orderId: number, executor: Db | Tx = this.db): Promise<OrderLoad[]> {
    const rows = await executor
      .select({ load: purchaseOrderLoads, truck: trucks })
      .from(purchaseOrderLoads)
      .innerJoin(trucks, eq(trucks.id, purchaseOrderLoads.truckId))
      .where(eq(purchaseOrderLoads.orderId, orderId))
      .orderBy(asc(purchaseOrderLoads.id));
    if (rows.length === 0) return [];
    const items = await executor
      .select({
        loadId: purchaseOrderLoadLines.loadId,
        lineId: purchaseOrderLoadLines.lineId,
        qty: purchaseOrderLoadLines.qty,
        supplierId: purchaseOrderSuppliers.supplierId,
        productId: purchaseOrderLines.productId,
        factor: purchaseOrderLines.factorSnapshot,
        expectedDeliveryAt: purchaseOrderSuppliers.expectedDeliveryAt,
      })
      .from(purchaseOrderLoadLines)
      .innerJoin(purchaseOrderLines, eq(purchaseOrderLines.id, purchaseOrderLoadLines.lineId))
      .innerJoin(
        purchaseOrderSuppliers,
        eq(purchaseOrderSuppliers.id, purchaseOrderLines.orderSupplierId),
      )
      .where(
        inArray(
          purchaseOrderLoadLines.loadId,
          rows.map((row) => row.load.id),
        ),
      )
      .orderBy(asc(purchaseOrderLoadLines.id));
    const days = new Map<number, TruckDayPlan[]>();
    for (const { load, truck } of rows) {
      const dates = [
        ...new Set(
          items
            .filter((item) => item.loadId === load.id)
            .map((item) =>
              item.expectedDeliveryAt === null ? null : businessDate(item.expectedDeliveryAt),
            ),
        ),
      ].sort((a, b) => (a ?? '9999').localeCompare(b ?? '9999'));
      const plans: TruckDayPlan[] = [];
      for (const date of dates) {
        const weighed = await this.weigh(
          await this.dayLines(executor, truck.id, date, orderId),
          executor,
        );
        plans.push(planOf(date, truck.capacityKg, weighed.kg, weighed.unweighted));
      }
      days.set(load.id, plans);
    }
    const own = new Map<number, { kg: Decimal; unweighted: number }>();
    for (const { load } of rows) {
      own.set(
        load.id,
        await this.weigh(
          items.filter((item) => item.loadId === load.id),
          executor,
        ),
      );
    }
    return rows.map(({ load, truck }) => ({
      id: load.id,
      orderId: load.orderId,
      truckId: load.truckId,
      truckName: truck.name,
      trip: load.trip,
      kg: own.get(load.id)?.kg ?? new Decimal(0),
      unweighted: own.get(load.id)?.unweighted ?? 0,
      plate: truck.plate,
      capacityKg: truck.capacityKg,
      truckActive: truck.isActive,
      note: load.note,
      items: items
        .filter((item) => item.loadId === load.id)
        .map((item) => ({
          lineId: item.lineId,
          supplierId: item.supplierId,
          productId: item.productId,
          qty: item.qty,
        })),
      days: days.get(load.id) ?? [],
    }));
  }

  /**
   * The picker beside «Хүргэх огноо, цаг» (ADR-0259): the truck's capacity, what is planned on it
   * for `date` across all orders with this supplier as it would ride once chosen, the supplier's
   * own weight and what is left.
   */
  async truckPlan(
    orderId: number,
    supplierId: number,
    truckId: number,
    date: string | null,
    loadId: number | null = null,
  ): Promise<SupplierTruckPlan> {
    const [truck] = await this.db.select().from(trucks).where(eq(trucks.id, truckId));
    if (!truck) throw notFound('truck', truckId);
    const [row] = await this.db
      .select()
      .from(purchaseOrderSuppliers)
      .where(
        and(
          eq(purchaseOrderSuppliers.orderId, orderId),
          eq(purchaseOrderSuppliers.supplierId, supplierId),
        ),
      );
    if (!row) throw notFound('purchase order supplier', supplierId);
    const projected = await this.projection(this.db, orderId, row.id, truckId, loadId);
    const others = (await this.dayLines(this.db, truckId, date, orderId)).filter(
      (line) => line.orderSupplierId !== row.id,
    );
    const own = await this.weigh(
      projected.map((line) => ({ ...line, orderSupplierId: row.id })),
      this.db,
    );
    const rest = await this.weigh(others, this.db);
    const unweighted = new Set([...own.unweightedIds, ...rest.unweightedIds]).size;
    return {
      truckId,
      truckName: truck.name,
      supplierKg: own.kg,
      ...planOf(date, truck.capacityKg, own.kg.plus(rest.kg), unweighted),
    };
  }

  /**
   * «Машин» chosen with the supplier's delivery (ADR-0259), a manager's step like every load: the
   * truck's load on this order (made when missing), this supplier's quantities moved onto it from
   * the one other truck it rode on (a supplier split over several trucks keeps its split), and
   * whatever of its lines is still off every truck put on it.
   */
  placeSupplier(
    ctx: AuthContext,
    orderId: number,
    supplierId: number,
    truckId: number,
    wantedLoadId: number | null = null,
  ): Promise<void> {
    assertManage(ctx);
    return inTransaction(this.db, async (tx) => {
      const { order, supplier } = await lockOrderSupplier(tx, orderId, supplierId);
      assertLive(order.archivedAt, orderId);
      const [truck] = await tx.select().from(trucks).where(eq(trucks.id, truckId));
      if (!truck || !truck.isActive) throw notFound('truck', truckId);
      // A trip named by its load (ADR-0308); else the truck's first trip on the order.
      let [load] = await tx
        .select()
        .from(purchaseOrderLoads)
        .where(
          and(
            eq(purchaseOrderLoads.orderId, orderId),
            eq(purchaseOrderLoads.truckId, truckId),
            wantedLoadId === null ? undefined : eq(purchaseOrderLoads.id, wantedLoadId),
          ),
        )
        .orderBy(asc(purchaseOrderLoads.trip))
        .limit(1)
        .for('update');
      if (!load && wantedLoadId !== null) throw notFound('purchase order load', wantedLoadId);
      if (!load) {
        [load] = await tx
          .insert(purchaseOrderLoads)
          .values({ orderId, truckId, note: null, createdBy: actorUserId(ctx) })
          .returning();
        if (!load) throw new Error('load insert returned nothing');
        await this.audit.record(tx, ctx, {
          action: 'LOAD_ADD',
          entity: 'purchase_orders',
          entityId: order.id,
          after: { loadId: load.id, truckId, truckName: truck.name, note: null },
        });
      }
      const loadId = load.id;
      const lines = await tx
        .select()
        .from(purchaseOrderLines)
        .where(eq(purchaseOrderLines.orderSupplierId, supplier.id))
        .for('update');
      const loaded = await this.loadedOf(
        tx,
        lines.map((line) => line.id),
      );
      const previous = singleOtherLoad(loaded, loadId);
      let placed = 0;
      for (const line of lines) {
        const byLoad = loaded.get(line.id) ?? new Map<number, Decimal>();
        const onThis = byLoad.get(loadId) ?? new Decimal(0);
        const total = [...byLoad.values()].reduce((sum, qty) => sum.plus(qty), new Decimal(0));
        const moved = previous === null ? new Decimal(0) : (byLoad.get(previous) ?? new Decimal(0));
        const free = Decimal.max(line.qty.minus(total), 0);
        const target = onThis.plus(moved).plus(free);
        if (target.equals(onThis)) continue;
        if (previous !== null && moved.gt(0)) {
          await tx
            .delete(purchaseOrderLoadLines)
            .where(
              and(
                eq(purchaseOrderLoadLines.loadId, previous),
                eq(purchaseOrderLoadLines.lineId, line.id),
              ),
            );
        }
        await this.upsertLoadLine(tx, ctx, loadId, line.id, target);
        placed += 1;
      }
      if (placed === 0) return;
      await this.audit.record(tx, ctx, {
        action: 'LOAD_ASSIGN',
        entity: 'purchase_order_suppliers',
        entityId: supplier.id,
        before: { supplierId, ...(previous === null ? {} : { loadId: previous }) },
        after: { supplierId, loadId, truckName: truck.name, lines: placed },
      });
    });
  }

  /** What this supplier would carry on `truckId` once chosen: per line, in base units. */
  private async projection(
    executor: Db | Tx,
    orderId: number,
    orderSupplierId: number,
    truckId: number,
    loadId: number | null = null,
  ): Promise<{ lineId: number; productId: number; qty: Decimal; factor: Decimal }[]> {
    const lines = await executor
      .select()
      .from(purchaseOrderLines)
      .where(eq(purchaseOrderLines.orderSupplierId, orderSupplierId));
    if (lines.length === 0) return [];
    const [load] = await executor
      .select({ id: purchaseOrderLoads.id })
      .from(purchaseOrderLoads)
      .where(
        and(
          eq(purchaseOrderLoads.orderId, orderId),
          eq(purchaseOrderLoads.truckId, truckId),
          loadId === null ? undefined : eq(purchaseOrderLoads.id, loadId),
        ),
      )
      .orderBy(asc(purchaseOrderLoads.trip))
      .limit(1);
    const rows = await executor
      .select({
        lineId: purchaseOrderLoadLines.lineId,
        loadId: purchaseOrderLoadLines.loadId,
        qty: purchaseOrderLoadLines.qty,
      })
      .from(purchaseOrderLoadLines)
      .where(
        inArray(
          purchaseOrderLoadLines.lineId,
          lines.map((line) => line.id),
        ),
      );
    const loaded = new Map<number, Map<number, Decimal>>();
    for (const row of rows) {
      const byLoad = loaded.get(row.lineId) ?? new Map<number, Decimal>();
      byLoad.set(row.loadId, row.qty);
      loaded.set(row.lineId, byLoad);
    }
    const target = load?.id ?? -1;
    const previous = singleOtherLoad(loaded, target);
    return lines.map((line) => {
      const byLoad = loaded.get(line.id) ?? new Map<number, Decimal>();
      const total = [...byLoad.values()].reduce((sum, qty) => sum.plus(qty), new Decimal(0));
      const qty = (byLoad.get(target) ?? new Decimal(0))
        .plus(previous === null ? 0 : (byLoad.get(previous) ?? 0))
        .plus(Decimal.max(line.qty.minus(total), 0));
      return { lineId: line.id, productId: line.productId, qty, factor: line.factorSnapshot };
    });
  }

  /**
   * The load lines on `truckId` for one Ulaanbaatar day: of order suppliers expected that day,
   * across all orders; without a day, this order's load of the truck, its suppliers without one.
   */
  private async dayLines(
    executor: Db | Tx,
    truckId: number,
    date: string | null,
    orderId: number,
  ): Promise<
    { lineId: number; orderSupplierId: number; productId: number; qty: Decimal; factor: Decimal }[]
  > {
    const day =
      date === null
        ? and(
            eq(purchaseOrderLoads.orderId, orderId),
            isNull(purchaseOrderSuppliers.expectedDeliveryAt),
          )
        : and(
            gte(purchaseOrderSuppliers.expectedDeliveryAt, businessInstant(`${date} 00:00:00`)),
            lt(
              purchaseOrderSuppliers.expectedDeliveryAt,
              businessInstant(`${addDays(date, 1)} 00:00:00`),
            ),
          );
    return executor
      .select({
        lineId: purchaseOrderLines.id,
        orderSupplierId: purchaseOrderLines.orderSupplierId,
        productId: purchaseOrderLines.productId,
        qty: purchaseOrderLoadLines.qty,
        factor: purchaseOrderLines.factorSnapshot,
      })
      .from(purchaseOrderLoadLines)
      .innerJoin(purchaseOrderLoads, eq(purchaseOrderLoads.id, purchaseOrderLoadLines.loadId))
      .innerJoin(purchaseOrderLines, eq(purchaseOrderLines.id, purchaseOrderLoadLines.lineId))
      .innerJoin(
        purchaseOrderSuppliers,
        eq(purchaseOrderSuppliers.id, purchaseOrderLines.orderSupplierId),
      )
      .where(and(eq(purchaseOrderLoads.truckId, truckId), day));
  }

  /** Σ qty × factor × the product's weight, kg; products without a weight counted apart. */
  private async weigh(
    lines: readonly { productId: number; qty: Decimal; factor: Decimal }[],
    executor: Db | Tx,
  ): Promise<{ kg: Decimal; unweighted: number; unweightedIds: number[] }> {
    const weights = new Map(
      (await this.catalog.getMany([...new Set(lines.map((line) => line.productId))], executor)).map(
        (product) => [product.id, product.weightKg],
      ),
    );
    let kg = new Decimal(0);
    const missing = new Set<number>();
    for (const line of lines) {
      if (line.qty.isZero()) continue;
      const weight = weights.get(line.productId) ?? null;
      if (weight === null || weight.isZero()) missing.add(line.productId);
      else kg = kg.plus(line.qty.times(line.factor).times(weight));
    }
    return { kg: kg.toDecimalPlaces(1), unweighted: missing.size, unweightedIds: [...missing] };
  }

  /**
   * The order's lines for the loading screen (ADR-0122): each with its supplier, product, unit,
   * ordered quantity, what rides on which load and what is still off every truck; searched by
   * product code or name, narrowed to a supplier or to the unassigned, 200 a page.
   */
  async lines(orderId: number, query: LoadLinesQuery): Promise<LoadLinesPage> {
    const [order] = await this.db
      .select({ id: purchaseOrders.id })
      .from(purchaseOrders)
      .where(eq(purchaseOrders.id, orderId));
    if (!order) throw notFound('purchase order', orderId);
    const rows = await this.db
      .select({ line: purchaseOrderLines, supplierId: purchaseOrderSuppliers.supplierId })
      .from(purchaseOrderLines)
      .innerJoin(
        purchaseOrderSuppliers,
        eq(purchaseOrderSuppliers.id, purchaseOrderLines.orderSupplierId),
      )
      .where(
        and(
          eq(purchaseOrderSuppliers.orderId, orderId),
          query.supplierId === undefined
            ? undefined
            : eq(purchaseOrderSuppliers.supplierId, query.supplierId),
        ),
      )
      .orderBy(asc(purchaseOrderLines.id));
    if (rows.length === 0) return { data: [], nextCursor: null, total: 0 };
    const loaded = await this.db
      .select({
        lineId: purchaseOrderLoadLines.lineId,
        loadId: purchaseOrderLoadLines.loadId,
        qty: purchaseOrderLoadLines.qty,
      })
      .from(purchaseOrderLoadLines)
      .innerJoin(purchaseOrderLoads, eq(purchaseOrderLoads.id, purchaseOrderLoadLines.loadId))
      .where(eq(purchaseOrderLoads.orderId, orderId))
      .orderBy(asc(purchaseOrderLoadLines.loadId));
    const products = new Map(
      (await this.catalog.getMany([...new Set(rows.map((row) => row.line.productId))])).map(
        (product) => [product.id, product],
      ),
    );
    const suppliers = new Map(
      (await this.suppliers.getMany([...new Set(rows.map((row) => row.supplierId))])).map(
        (supplier) => [supplier.id, supplier],
      ),
    );
    const units = await this.units.describe([
      ...new Set(rows.map((row) => row.line.productUnitId)),
    ]);
    const urgency = await this.reorder.urgencyOf([
      ...new Set(rows.map((row) => row.line.productId)),
    ]);
    const needle = query.q?.trim().toLowerCase() ?? '';
    const all = rows
      .map(({ line, supplierId }): LoadLineView => {
        const product = products.get(line.productId);
        const unit = units.get(line.productUnitId);
        const onLoads = loaded
          .filter((item) => item.lineId === line.id)
          .map((item) => ({ loadId: item.loadId, qty: item.qty }));
        const sum = onLoads.reduce((total, item) => total.plus(item.qty), new Decimal(0));
        const weight = product?.weightKg ?? null;
        return {
          lineId: line.id,
          supplierId,
          supplierName: suppliers.get(supplierId)?.name ?? '',
          productId: line.productId,
          sku: product?.sku ?? '',
          productName: product?.name ?? '',
          unitName: unit?.uomName ?? '',
          qty: line.qty,
          factor: line.factorSnapshot,
          unitWeightKg: weight ? weight.times(line.factorSnapshot) : null,
          loads: onLoads,
          remaining: Decimal.max(line.qty.minus(sum), 0),
          urgency: urgency.get(line.productId) ?? null,
        };
      })
      .filter((view) => !query.unassigned || !view.remaining.isZero())
      .filter(
        (view) =>
          needle === '' ||
          view.sku.toLowerCase().includes(needle) ||
          view.productName.toLowerCase().includes(needle) ||
          view.supplierName.toLowerCase().includes(needle),
      )
      .sort(
        (a, b) =>
          (query.sort === 'URGENCY' ? byUrgency(a.urgency, b.urgency) : 0) ||
          a.supplierName.localeCompare(b.supplierName) ||
          a.productName.localeCompare(b.productName),
      );
    const limit = Math.min(query.limit ?? LOAD_LINES_PAGE, LOAD_LINES_PAGE);
    const offset = offsetOf(query.cursor);
    const data = all.slice(offset, offset + limit);
    return {
      data,
      nextCursor: offset + limit < all.length ? String(offset + limit) : null,
      total: all.length,
    };
  }

  /**
   * Names a truck on the order; the order must not be archived. A truck already on it gets its next
   * trip (ADR-0308: it unloads and goes back for the rest), up to 20.
   */
  addLoad(ctx: AuthContext, orderId: number, truckId: number, note: string | null): Promise<void> {
    assertManage(ctx);
    return inTransaction(this.db, async (tx) => {
      const order = await this.lockLiveOrder(tx, orderId);
      const [truck] = await tx.select().from(trucks).where(eq(trucks.id, truckId));
      if (!truck || !truck.isActive) throw notFound('truck', truckId);
      const trips = await tx
        .select({ trip: purchaseOrderLoads.trip })
        .from(purchaseOrderLoads)
        .where(
          and(eq(purchaseOrderLoads.orderId, orderId), eq(purchaseOrderLoads.truckId, truckId)),
        );
      const trip = trips.reduce((max, row) => Math.max(max, row.trip), 0) + 1;
      if (trip > MAX_TRIPS) {
        throw invalid('truckId', 'max', `at most ${MAX_TRIPS} trips of one truck per order`);
      }
      const [row] = await tx
        .insert(purchaseOrderLoads)
        .values({ orderId, truckId, trip, note, createdBy: actorUserId(ctx) })
        .returning();
      if (!row) throw new Error('load insert returned nothing');
      await this.audit.record(tx, ctx, {
        action: 'LOAD_ADD',
        entity: 'purchase_orders',
        entityId: order.id,
        after: { loadId: row.id, truckId, truckName: truck.name, trip, note },
      });
    });
  }

  /** Takes a truck off the order; what rode on it becomes unassigned again. */
  removeLoad(ctx: AuthContext, orderId: number, loadId: number): Promise<void> {
    assertManage(ctx);
    return inTransaction(this.db, async (tx) => {
      const order = await this.lockLiveOrder(tx, orderId);
      const load = await this.lockLoad(tx, orderId, loadId);
      const freed = await tx
        .delete(purchaseOrderLoadLines)
        .where(eq(purchaseOrderLoadLines.loadId, loadId))
        .returning({ lineId: purchaseOrderLoadLines.lineId, qty: purchaseOrderLoadLines.qty });
      await tx.delete(purchaseOrderLoads).where(eq(purchaseOrderLoads.id, loadId));
      await this.audit.record(tx, ctx, {
        action: 'LOAD_REMOVE',
        entity: 'purchase_orders',
        entityId: order.id,
        before: {
          loadId,
          truckId: load.truckId,
          truckName: load.truckName,
          lines: freed.map((row) => ({ lineId: row.lineId, qty: row.qty.toString() })),
        },
      });
    });
  }

  /**
   * Puts a whole supplier on a load — every quantity of its lines still off any truck — or takes
   * all of it off every load (null).
   */
  assign(
    ctx: AuthContext,
    orderId: number,
    supplierId: number,
    loadId: number | null,
  ): Promise<void> {
    assertManage(ctx);
    return inTransaction(this.db, async (tx) => {
      const { order, supplier } = await lockOrderSupplier(tx, orderId, supplierId);
      assertLive(order.archivedAt, orderId);
      const lines = await tx
        .select()
        .from(purchaseOrderLines)
        .where(eq(purchaseOrderLines.orderSupplierId, supplier.id));
      if (lines.length === 0) return;
      const lineIds = lines.map((line) => line.id);
      if (loadId === null) {
        const removed = await tx
          .delete(purchaseOrderLoadLines)
          .where(inArray(purchaseOrderLoadLines.lineId, lineIds))
          .returning({ loadId: purchaseOrderLoadLines.loadId });
        if (removed.length === 0) return;
        await this.audit.record(tx, ctx, {
          action: 'LOAD_ASSIGN',
          entity: 'purchase_order_suppliers',
          entityId: supplier.id,
          before: { supplierId, loadIds: [...new Set(removed.map((row) => row.loadId))] },
          after: { supplierId, loadId: null },
        });
        return;
      }
      const load = await this.lockLoad(tx, orderId, loadId);
      const elsewhere = await this.loadedOf(tx, lineIds);
      let placed = 0;
      for (const line of lines) {
        const onThis = elsewhere.get(line.id)?.get(loadId) ?? new Decimal(0);
        const total = [...(elsewhere.get(line.id)?.values() ?? [])].reduce(
          (sum, qty) => sum.plus(qty),
          new Decimal(0),
        );
        const free = line.qty.minus(total);
        if (free.lte(0)) continue;
        await this.upsertLoadLine(tx, ctx, loadId, line.id, onThis.plus(free));
        placed += 1;
      }
      await this.audit.record(tx, ctx, {
        action: 'LOAD_ASSIGN',
        entity: 'purchase_order_suppliers',
        entityId: supplier.id,
        before: { supplierId },
        after: { supplierId, loadId, truckName: load.truckName, lines: placed },
      });
    });
  }

  /**
   * Sets what a load carries of the given lines (ADR-0122): each quantity replaces the one on this
   * load (0 takes the line off it); a quantity may not exceed what the line has off other trucks.
   */
  setLines(
    ctx: AuthContext,
    orderId: number,
    loadId: number,
    inputs: readonly LoadLineInput[],
  ): Promise<void> {
    assertManage(ctx);
    if (inputs.length > MAX_LOAD_CHANGES) {
      throw invalid('lines', 'max', `at most ${MAX_LOAD_CHANGES} lines per save`);
    }
    const keys = inputs.map((input) => `${input.supplierId}:${input.productId}`);
    if (new Set(keys).size !== keys.length) {
      throw invalid('lines', 'unique', 'one quantity per supplier and product');
    }
    return inTransaction(this.db, async (tx) => {
      const order = await this.lockLiveOrder(tx, orderId);
      const load = await this.lockLoad(tx, orderId, loadId);
      if (inputs.length === 0) return;
      const supplierIds = [...new Set(inputs.map((input) => input.supplierId))];
      const supplierRows = await tx
        .select({ id: purchaseOrderSuppliers.id, supplierId: purchaseOrderSuppliers.supplierId })
        .from(purchaseOrderSuppliers)
        .where(
          and(
            eq(purchaseOrderSuppliers.orderId, orderId),
            inArray(purchaseOrderSuppliers.supplierId, supplierIds),
          ),
        );
      const rowOfSupplier = new Map(supplierRows.map((row) => [row.supplierId, row.id]));
      const lines = await tx
        .select()
        .from(purchaseOrderLines)
        .where(
          inArray(
            purchaseOrderLines.orderSupplierId,
            supplierRows.map((row) => row.id),
          ),
        )
        .for('update');
      const lineOf = new Map(
        lines.map((line) => [`${line.orderSupplierId}:${line.productId}`, line]),
      );
      const elsewhere = await this.loadedOf(
        tx,
        lines.map((line) => line.id),
      );
      const changes: { productId: number; supplierId: number; from: string; to: string }[] = [];
      for (const input of inputs) {
        const rowId = rowOfSupplier.get(input.supplierId);
        const line = rowId === undefined ? undefined : lineOf.get(`${rowId}:${input.productId}`);
        if (!line) {
          throw notFound('purchase order line', input.productId);
        }
        if (input.qty.isNegative() || input.qty.decimalPlaces() > 3) {
          throw invalid('lines', 'qty', 'a load quantity is zero or more, 3 decimals at most');
        }
        const onLoads = elsewhere.get(line.id) ?? new Map<number, Decimal>();
        const onThis = onLoads.get(loadId) ?? new Decimal(0);
        const onOthers = [...onLoads.entries()]
          .filter(([id]) => id !== loadId)
          .reduce((sum, [, qty]) => sum.plus(qty), new Decimal(0));
        if (input.qty.plus(onOthers).gt(line.qty)) {
          throw new AppError('PO_LOAD_OVER', `line ${line.id} has less to load`, {
            productId: input.productId,
            supplierId: input.supplierId,
            ordered: line.qty.toString(),
            elsewhere: onOthers.toString(),
          });
        }
        if (onThis.equals(input.qty)) continue;
        if (input.qty.isZero()) {
          await tx
            .delete(purchaseOrderLoadLines)
            .where(
              and(
                eq(purchaseOrderLoadLines.loadId, loadId),
                eq(purchaseOrderLoadLines.lineId, line.id),
              ),
            );
        } else {
          await this.upsertLoadLine(tx, ctx, loadId, line.id, input.qty);
        }
        changes.push({
          productId: input.productId,
          supplierId: input.supplierId,
          from: onThis.toString(),
          to: input.qty.toString(),
        });
      }
      if (changes.length === 0) return;
      await this.audit.recordMany(
        tx,
        ctx,
        changes.map((change) => ({
          action: 'LOAD_LINE',
          entity: 'purchase_order_suppliers',
          entityId: rowOfSupplier.get(change.supplierId) ?? order.id,
          before: { productId: change.productId, loaded: change.from },
          after: {
            productId: change.productId,
            loaded: { loadId, truckName: load.truckName, qty: change.to },
          },
        })),
      );
    });
  }

  /** What rides on which load, per line id: line → (load → qty). */
  private async loadedOf(
    tx: Tx,
    lineIds: readonly number[],
  ): Promise<Map<number, Map<number, Decimal>>> {
    const result = new Map<number, Map<number, Decimal>>();
    if (lineIds.length === 0) return result;
    const rows = await tx
      .select({
        lineId: purchaseOrderLoadLines.lineId,
        loadId: purchaseOrderLoadLines.loadId,
        qty: purchaseOrderLoadLines.qty,
      })
      .from(purchaseOrderLoadLines)
      .where(inArray(purchaseOrderLoadLines.lineId, [...lineIds]));
    for (const row of rows) {
      const byLoad = result.get(row.lineId) ?? new Map<number, Decimal>();
      byLoad.set(row.loadId, row.qty);
      result.set(row.lineId, byLoad);
    }
    return result;
  }

  private async upsertLoadLine(
    tx: Tx,
    ctx: AuthContext,
    loadId: number,
    lineId: number,
    qty: Decimal,
  ): Promise<void> {
    await tx
      .insert(purchaseOrderLoadLines)
      .values({ loadId, lineId, qty, createdBy: actorUserId(ctx) })
      .onConflictDoUpdate({
        target: [purchaseOrderLoadLines.loadId, purchaseOrderLoadLines.lineId],
        set: { qty, updatedAt: sql`now()` },
      });
  }

  private async lockLoad(tx: Tx, orderId: number, loadId: number) {
    const [row] = await tx
      .select({ load: purchaseOrderLoads, truckName: trucks.name })
      .from(purchaseOrderLoads)
      .innerJoin(trucks, eq(trucks.id, purchaseOrderLoads.truckId))
      .where(and(eq(purchaseOrderLoads.id, loadId), eq(purchaseOrderLoads.orderId, orderId)))
      .for('update', { of: purchaseOrderLoads });
    if (!row) throw notFound('purchase order load', loadId);
    return { ...row.load, truckName: row.truckName };
  }

  private async lockLiveOrder(tx: Tx, orderId: number) {
    const [order] = await tx
      .select()
      .from(purchaseOrders)
      .where(eq(purchaseOrders.id, orderId))
      .for('update');
    if (!order) throw notFound('purchase order', orderId);
    assertLive(order.archivedAt, orderId);
    return order;
  }
}

function assertLive(archivedAt: Date | null, orderId: number): void {
  if (archivedAt !== null) {
    throw new AppError('PO_NOT_EDITABLE', `order ${orderId} is archived`, { reason: 'ARCHIVED' });
  }
}

/** The one load other than `loadId` a supplier's lines ride on, or null (none, or several). */
function singleOtherLoad(loaded: Map<number, Map<number, Decimal>>, loadId: number): number | null {
  const others = new Set<number>();
  for (const byLoad of loaded.values()) {
    for (const [id, qty] of byLoad) if (id !== loadId && qty.gt(0)) others.add(id);
  }
  return others.size === 1 ? ([...others][0] ?? null) : null;
}

function planOf(
  date: string | null,
  capacityKg: Decimal | null,
  plannedKg: Decimal,
  unweighted: number,
): TruckDayPlan {
  const leftKg = capacityKg === null ? null : capacityKg.minus(plannedKg);
  return {
    date,
    capacityKg,
    plannedKg,
    leftKg,
    over: leftKg !== null && leftKg.lt(0),
    unweighted,
  };
}

function offsetOf(cursor: string | undefined): number {
  if (cursor === undefined || !/^\d{1,7}$/.test(cursor)) return 0;
  return Number.parseInt(cursor, 10);
}

function truckOf(row: typeof trucks.$inferSelect): Truck {
  return {
    id: row.id,
    name: row.name,
    plate: row.plate,
    capacityKg: row.capacityKg,
    isActive: row.isActive,
  };
}
