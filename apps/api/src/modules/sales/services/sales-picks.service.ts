import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import type { OrderStatus, PickStatus } from '@tugeel/shared/sales';
import { businessDate } from '@tugeel/shared/time';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import { idIn } from '../../../common/db/days';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { CatalogService } from '../../catalog';
import {
  type Actor,
  actorUserId,
  type AuditActor,
  AuditService,
  type AuthContext,
  OrgService,
  UserNamesService,
} from '../../identity';
import {
  AdjustmentsService,
  BinsService,
  type Movement,
  ProductLocationsService,
  ReservationService,
  StockPostingService,
  StockQueryService,
  TransfersService,
} from '../../inventory';
import { CustomersService } from '../../partners';
import {
  orderStatusEvents,
  salesOrderChanges,
  salesOrderLineParts,
  salesOrderLines,
  salesOrderPicks,
  salesOrders,
  salesPipelines,
} from '../schema';
import { byUrgency } from './board-overview';
import {
  type Access,
  assertMayPickIn,
  isContext,
  PICK_ALL,
  pickWarehousesSql,
  SalesAccessService,
} from './sales-access.service';
import { SalesCardAdvanceService } from './sales-card-advance.service';
import { TransferPapersService } from './transfer-papers.service';

type OrderRow = typeof salesOrders.$inferSelect;
type LineRow = typeof salesOrderLines.$inferSelect;
type PickRow = typeof salesOrderPicks.$inferSelect;

const LEAD = 'sales.orders.pickLead';
const PICK = 'sales.orders.pick';

/** A warehouse's part of an order (ADR-0126 #2), as the order panel and the board's cards show it. */
export interface PickPart {
  orderId: number;
  warehouseId: number;
  warehouseName: string;
  status: PickStatus;
  pickerId: number | null;
  pickerName: string | null;
  startedAt: Date | null;
  doneAt: Date | null;
}

/** The orders whose parts are worked on. */
const OPEN_ORDERS: readonly OrderStatus[] = ['CONFIRMED', 'PICKING', 'PACKED'];

/** A part on the keeper's work list (the staff app, ADR-0132): with its order's facts. */
export interface PickWork extends PickPart {
  orderNumber: string | null;
  orderStatus: OrderStatus;
  customerName: string;
  deliveryDate: string;
  urgent: boolean;
  promisedAt: Date | null;
  /** The order's lines in this warehouse. */
  lines: number;
  /** «Ачилтаар бэлдэх» (ADR-0280): the batch the order is picked with; null alone. */
  batchId: number | null;
}

/** One line of a part's pick: the quantity picked (base units) and the shelf it left. */
export interface PartPickInput {
  lineId: number;
  qty: Decimal;
  binId: number;
}

/**
 * The warehouses' parts of an order (ADR-0126 #2). A part is made for every warehouse the order's
 * lines ship from when the order is confirmed or changed; a keeper takes their warehouse's part,
 * picks its lines into that warehouse's STAGING (the reservations consumed), and the order is
 * PACKED when every part is done. A lead sees every part with its picker, hands one to another
 * picker and opens a done part again (its goods back on their shelves, reserved again). Lock order:
 * the order row FOR UPDATE, then its parts.
 */
@Injectable()
export class SalesPicksService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly access: SalesAccessService,
    private readonly catalog: CatalogService,
    private readonly customers: CustomersService,
    private readonly bins: BinsService,
    private readonly posting: StockPostingService,
    private readonly stock: StockQueryService,
    private readonly reservations: ReservationService,
    private readonly org: OrgService,
    private readonly names: UserNamesService,
    private readonly adjustments: AdjustmentsService,
    private readonly locations: ProductLocationsService,
    private readonly transfers: TransfersService,
    private readonly advance: SalesCardAdvanceService,
    private readonly papers: TransferPapersService,
  ) {}

  /**
   * One part per warehouse the order's lines ship from: new warehouses get an OPEN part, parts of
   * warehouses that left the order go (they are OPEN: a changed warehouse was opened first).
   */
  async syncInTx(tx: Tx, orderId: number): Promise<void> {
    const lines = await this.linesOf(tx, orderId);
    const wanted = new Set(lines.map((line) => line.warehouseId));
    const parts = await this.partsOf(tx, orderId);
    const have = new Set(parts.map((part) => part.warehouseId));
    const gone = parts.filter((part) => !wanted.has(part.warehouseId));
    for (const part of gone) {
      if (part.status === 'DONE') {
        throw new Error(`a done part of order ${orderId} lost its lines`);
      }
    }
    if (gone.length > 0) {
      await tx.delete(salesOrderPicks).where(
        and(
          eq(salesOrderPicks.orderId, orderId),
          inArray(
            salesOrderPicks.warehouseId,
            gone.map((part) => part.warehouseId),
          ),
        ),
      );
    }
    const fresh = [...wanted].filter((warehouseId) => !have.has(warehouseId));
    if (fresh.length > 0) {
      await tx
        .insert(salesOrderPicks)
        .values(fresh.map((warehouseId) => ({ orderId, warehouseId })));
    }
  }

  /**
   * A picking order whose every part is done is PACKED. An edit can take the last unfinished
   * warehouse off the order (its part goes with its lines), which no pick follows, so the edit and
   * the sale's gate settle the status here. True when the order is PACKED afterwards.
   */
  async settleInTx(tx: Tx, actor: AuditActor, order: OrderRow): Promise<boolean> {
    if (order.status === 'PACKED') return true;
    if (order.status !== 'PICKING') return false;
    const parts = await this.partsOf(tx, order.id);
    if (parts.length === 0 || parts.some((part) => part.status !== 'DONE')) return false;
    await tx
      .update(salesOrders)
      .set({
        status: 'PACKED',
        pickedAt: sql`now()`,
        pickedBy: actorUserId(actor),
        updatedAt: sql`now()`,
      })
      .where(eq(salesOrders.id, order.id));
    await this.event(tx, actor, order.id, 'PICKING', 'PACKED');
    order.status = 'PACKED';
    return true;
  }

  /** The warehouses whose part is not done, with their names (the gate of a sale or a transfer). */
  async missingInTx(tx: Tx, orderId: number): Promise<{ id: number; name: string }[]> {
    const parts = (await this.partsOf(tx, orderId)).filter((part) => part.status !== 'DONE');
    if (parts.length === 0) return [];
    const names = await this.org.warehouseNames(
      parts.map((part) => part.warehouseId),
      tx,
    );
    return parts.map((part) => ({
      id: part.warehouseId,
      name: names.get(part.warehouseId) ?? String(part.warehouseId),
    }));
  }

  /** Refuses a sale or a transfer while a part is not done, naming the warehouses (ADR-0126 #2). */
  async assertCompleteInTx(tx: Tx, orderId: number): Promise<void> {
    const missing = await this.missingInTx(tx, orderId);
    if (missing.length === 0) return;
    throw new AppError('PICK_INCOMPLETE', 'a warehouse has not finished picking', {
      warehouses: missing.map((entry) => entry.name).join(', '),
      count: missing.length,
    });
  }

  /** The parts of these orders, for the order panel. */
  async partsOfOrders(
    orderIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<Map<number, PickPart[]>> {
    if (orderIds.length === 0) return new Map();
    const rows = await executor
      .select()
      .from(salesOrderPicks)
      .where(idIn(salesOrderPicks.orderId, orderIds))
      .orderBy(asc(salesOrderPicks.orderId), asc(salesOrderPicks.warehouseId));
    const views = await this.views(rows, executor);
    const byOrder = new Map<number, PickPart[]>();
    for (const view of views)
      byOrder.set(view.orderId, [...(byOrder.get(view.orderId) ?? []), view]);
    return byOrder;
  }

  /** Who may pick in a warehouse: active users with the pick right and it in their write scope. */
  /**
   * The keeper's work (the staff app, ADR-0132): the parts of the open orders in the caller's
   * warehouses (the lead with `pickAll`: every warehouse), not done or done today; in the order of the lead's list
   * (`byUrgency`, ADR-0409), whatever version of the app asks.
   */
  async work(ctx: AuthContext, query: { warehouseId?: number | null }): Promise<PickWork[]> {
    const access = await this.access.load(ctx);
    const today = businessDate();
    const rows = await this.db
      .select({ part: salesOrderPicks, order: salesOrders })
      .from(salesOrderPicks)
      .innerJoin(salesOrders, eq(salesOrders.id, salesOrderPicks.orderId))
      .where(
        and(
          inArray(salesOrders.status, [...OPEN_ORDERS]),
          isNull(salesOrders.archivedAt),
          access.visibleSql(),
          query.warehouseId ? eq(salesOrderPicks.warehouseId, query.warehouseId) : undefined,
          pickWarehousesSql(ctx),
          sql`(${salesOrderPicks.status} <> 'DONE'
               OR (${salesOrderPicks.doneAt} AT TIME ZONE 'Asia/Ulaanbaatar')::date = ${today}::date)`,
        ),
      )
      .orderBy(
        desc(salesOrders.urgent),
        asc(salesOrders.deliveryDate),
        desc(salesOrders.id),
        asc(salesOrderPicks.warehouseId),
      )
      .limit(500);
    if (rows.length === 0) return [];
    rows.sort((a, b) => byUrgency(a.order, b.order) || a.part.warehouseId - b.part.warehouseId);
    const views = await this.views(
      rows.map((row) => row.part),
      this.db,
    );
    const customers = new Map(
      (await this.customers.getMany(rows.map((row) => row.order.customerId))).map((c) => [c.id, c]),
    );
    const counts = await this.db
      .select({
        orderId: salesOrderLines.orderId,
        warehouseId: salesOrderLines.warehouseId,
        count: sql<string>`count(*)`,
      })
      .from(salesOrderLines)
      .where(
        idIn(
          salesOrderLines.orderId,
          rows.map((row) => row.order.id),
        ),
      )
      .groupBy(salesOrderLines.orderId, salesOrderLines.warehouseId);
    const countOf = new Map(
      counts.map((row) => [`${row.orderId}:${row.warehouseId}`, Number.parseInt(row.count, 10)]),
    );
    return rows.map((row, index) => {
      const view = views[index];
      if (!view) throw new Error('pick view missing');
      return {
        ...view,
        orderNumber: row.order.number,
        orderStatus: row.order.status,
        customerName: customers.get(row.order.customerId)?.name ?? '',
        deliveryDate: row.order.deliveryDate,
        urgent: row.order.urgent,
        promisedAt: row.order.promisedAt,
        lines: countOf.get(`${row.order.id}:${row.part.warehouseId}`) ?? 0,
        batchId: row.order.batchId,
      };
    });
  }

  /**
   * «Ачилтаар бэлдэх» (ADR-0280): the caller takes an order's part in a warehouse for a batch.
   * A part already theirs or done, or an order without goods there, is left (false); another
   * picker's part is refused unless the caller is a lead, who takes it over.
   */
  async takeForBatchInTx(
    tx: Tx,
    ctx: AuthContext,
    orderId: number,
    warehouseId: number,
  ): Promise<boolean> {
    const order = await this.lockOrder(ctx, tx, orderId);
    this.assertPicking(order);
    assertMayPickIn(ctx, warehouseId);
    const [part] = await tx
      .select()
      .from(salesOrderPicks)
      .where(
        and(eq(salesOrderPicks.orderId, orderId), eq(salesOrderPicks.warehouseId, warehouseId)),
      )
      .for('update');
    if (!part || part.status === 'DONE') return false;
    if (part.status === 'PICKING' && part.pickerId === ctx.userId) return false;
    if (part.status === 'PICKING' && !ctx.permissions.has(LEAD)) throw takenOrState(part);
    await this.takeInTx(tx, ctx, order, part, ctx.userId);
    return true;
  }

  /**
   * A batch's part of an order picked (ADR-0280): taken by the caller first when nobody holds it,
   * then picked as a part is (`pickInTx`).
   */
  async pickForBatchInTx(
    tx: Tx,
    ctx: AuthContext,
    orderId: number,
    warehouseId: number,
    input: readonly PartPickInput[],
  ): Promise<boolean> {
    const order = await this.lockOrder(ctx, tx, orderId);
    this.assertPicking(order);
    assertMayPickIn(ctx, warehouseId);
    const part = await this.lockPart(tx, orderId, warehouseId);
    if (part.status === 'OPEN') {
      await this.takeInTx(tx, ctx, order, part, ctx.userId);
      part.status = 'PICKING';
      part.pickerId = ctx.userId;
    }
    return this.pickInTx(tx, ctx, order, warehouseId, input, { inBatch: true });
  }

  /** The lines of these orders' parts in a warehouse that are not picked yet, by order. */
  async openLinesOfInTx(
    tx: Tx,
    orderIds: readonly number[],
    warehouseId: number,
  ): Promise<Map<number, number[]>> {
    if (orderIds.length === 0) return new Map();
    const rows = await tx
      .select({ orderId: salesOrderLines.orderId, lineId: salesOrderLines.id })
      .from(salesOrderLines)
      .innerJoin(
        salesOrderPicks,
        and(
          eq(salesOrderPicks.orderId, salesOrderLines.orderId),
          eq(salesOrderPicks.warehouseId, salesOrderLines.warehouseId),
        ),
      )
      .innerJoin(salesOrders, eq(salesOrders.id, salesOrderLines.orderId))
      .where(
        and(
          idIn(salesOrderLines.orderId, orderIds),
          eq(salesOrderLines.warehouseId, warehouseId),
          sql`${salesOrderPicks.status} <> 'DONE'`,
          inArray(salesOrders.status, [...OPEN_ORDERS]),
        ),
      )
      .orderBy(asc(salesOrderLines.orderId), asc(salesOrderLines.lineNo));
    const byOrder = new Map<number, number[]>();
    for (const row of rows)
      byOrder.set(row.orderId, [...(byOrder.get(row.orderId) ?? []), row.lineId]);
    return byOrder;
  }

  pickersOf(warehouseId: number): Promise<{ id: number; fullName: string }[]> {
    return this.names.holdersInWarehouse(PICK, warehouseId, PICK_ALL);
  }

  /**
   * A keeper takes their warehouse's part (OPEN → PICKING); the order starts picking. Taking a part
   * the caller already holds answers it as it is; another picker's part is refused (PICK_TAKEN).
   */
  async claim(ctx: AuthContext, orderId: number, warehouseId: number): Promise<void> {
    await inTransaction(this.db, async (tx) => {
      const order = await this.lockOrder(ctx, tx, orderId);
      this.assertPicking(order);
      assertMayPickIn(ctx, warehouseId);
      const part = await this.lockPart(tx, orderId, warehouseId);
      if (part.status === 'PICKING' && part.pickerId === ctx.userId) return;
      if (part.status !== 'OPEN') throw takenOrState(part);
      await this.takeInTx(tx, ctx, order, part, ctx.userId);
    });
  }

  /** A lead hands a part to another picker (OPEN or PICKING; a done part is opened first). */
  async assign(
    ctx: AuthContext,
    orderId: number,
    warehouseId: number,
    pickerId: number,
  ): Promise<void> {
    await inTransaction(this.db, async (tx) => {
      const order = await this.lockOrder(ctx, tx, orderId);
      this.assertPicking(order);
      assertMayPickIn(ctx, warehouseId);
      const part = await this.lockPart(tx, orderId, warehouseId);
      if (part.status === 'DONE') {
        throw new AppError('PICK_STATE_INVALID', 'the part is picked; open it first', {
          status: part.status,
        });
      }
      const allowed = await this.pickersOf(warehouseId);
      if (!allowed.some((user) => user.id === pickerId)) {
        throw new AppError('PICKER_INVALID', `user ${pickerId} cannot pick in this warehouse`, {
          userId: pickerId,
        });
      }
      await this.takeInTx(tx, ctx, order, part, pickerId);
    });
  }

  /**
   * A lead opens a done part again (ADR-0126 #2): its goods go back from STAGING to the shelves
   * they left and are reserved again; a PACKED order is picking again.
   */
  async reopen(ctx: AuthContext, orderId: number, warehouseId: number): Promise<void> {
    await inTransaction(this.db, async (tx) => {
      const order = await this.lockOrder(ctx, tx, orderId);
      this.assertPicking(order);
      assertMayPickIn(ctx, warehouseId);
      const part = await this.lockPart(tx, orderId, warehouseId);
      if (part.status !== 'DONE') {
        throw new AppError('PICK_STATE_INVALID', 'only a picked part is opened again', {
          status: part.status,
        });
      }
      await this.reopenInTx(tx, ctx, order, [warehouseId]);
    });
  }

  /**
   * These warehouses' done parts opened again: their goods back from STAGING onto the shelves,
   * the lines written again under new ids and reserved again; a PACKED order is picking again.
   * The reopen (a lead's, or a card moved back to a picking stage, owner 2026-12-08) and the
   * counts it took back are in the order's history.
   */
  async reopenInTx(
    tx: Tx,
    ctx: AuthContext,
    order: OrderRow,
    warehouseIds: readonly number[],
  ): Promise<void> {
    if (warehouseIds.length === 0) return;
    await this.unpickInTx(tx, ctx, order, warehouseIds);
    const lines = await this.renewLinesInTx(tx, order.id, warehouseIds);
    await this.reservations.reserveInTx(tx, {
      docType: 'SO',
      docId: order.id,
      lines: lines.map((line) => ({
        lineId: line.id,
        warehouseId: line.warehouseId,
        productId: line.productId,
        qtyBase: line.qtyBase,
      })),
    });
    for (const warehouseId of warehouseIds) {
      await this.audit.record(tx, ctx, {
        action: 'PICK_REOPEN',
        entity: 'sales_orders',
        entityId: order.id,
        after: { warehouseId },
      });
    }
  }

  /**
   * The picked counts of one warehouse's part (ADR-0126 #2): every line of that warehouse named
   * once, each moved from its shelf into the warehouse's STAGING under the order's own document,
   * its reservation consumed. The part's picker, a lead or `implicit` (the whole-order pick of a
   * keeper who writes every warehouse) may confirm it. Returns whether the order is now packed.
   */
  async pickInTx(
    tx: Tx,
    ctx: AuthContext,
    order: OrderRow,
    warehouseId: number,
    given: readonly PartPickInput[],
    /** `inBatch`: the batch asks for one movement document of all its orders (ADR-0413). */
    options: { implicit?: boolean; inBatch?: boolean } = {},
  ): Promise<boolean> {
    this.assertPicking(order);
    assertMayPickIn(ctx, warehouseId);
    const part = await this.lockPart(tx, order.id, warehouseId);
    if (part.status === 'DONE') {
      throw new AppError('PICK_STATE_INVALID', 'the part is picked already', {
        status: part.status,
      });
    }
    const lead = ctx.permissions.has(LEAD);
    if (part.status === 'PICKING' && part.pickerId !== ctx.userId && !lead) {
      throw takenOrState(part);
    }
    if (part.status === 'OPEN' && !options.implicit && !lead) {
      throw new AppError('PICK_STATE_INVALID', 'take the part before picking it', {
        status: part.status,
      });
    }
    let lines = (await this.linesOf(tx, order.id)).filter(
      (line) => line.warehouseId === warehouseId,
    );
    let byLine = new Map(lines.map((line) => [line.id, line]));
    let input = given;
    const seen = new Set<number>();
    for (const [index, entry] of input.entries()) {
      const line = byLine.get(entry.lineId);
      if (!line) throw invalid(`lines.${index}.lineId`, 'ofPart', "a line of the warehouse's part");
      if (seen.has(entry.lineId)) throw invalid(`lines.${index}.lineId`, 'unique', 'once');
      seen.add(entry.lineId);
      // More than ordered is allowed (owner 2026-12-07: a box of 20 sent as 24 pieces); the sale
      // bills the excess in base units at the line's own price (invoicePartsFor).
      if (entry.qty.isNegative()) {
        throw invalid(`lines.${index}.qty`, 'range', 'not negative');
      }
    }
    if (seen.size !== lines.length) throw invalid('lines', 'complete', 'every line once');
    // A line picked once and put back keeps its id (a lead's «Засвар» of a confirmed part), and its
    // pick legs are in the ledger already: picking it again under that id was refused as
    // ALREADY_POSTED (owner 2026-12-08, order 20261207_0098). The part's lines are written again
    // under new ids first, as a reopen does, their reservations following them. Only a line whose
    // goods went back (BIN_MOVE_OUT under the order) is renewed: a pick never put back stays
    // ALREADY_POSTED, so a line is never picked twice.
    const doc = { docType: 'SO' as const, docId: order.id };
    const lineIds = lines.map((line) => line.id);
    const used = await this.posting.linesWithMovementInTx(tx, doc, lineIds, 'PICK_OUT');
    const back =
      used.size === 0
        ? new Set<number>()
        : await this.posting.linesWithMovementInTx(tx, doc, [...used], 'BIN_MOVE_OUT');
    if (used.size > 0 && [...used].every((lineId) => back.has(lineId))) {
      const fresh = await this.renewLinesInTx(tx, order.id, [warehouseId]);
      const byNo = new Map(fresh.map((line) => [line.lineNo, line]));
      const moved = new Map<number, number>();
      for (const line of lines) {
        const next = byNo.get(line.lineNo);
        if (next) moved.set(line.id, next.id);
      }
      await this.reservations.relineInTx(
        tx,
        doc,
        [...moved].map(([from, to]) => ({ from, to })),
      );
      lines = fresh;
      byLine = new Map(lines.map((line) => [line.id, line]));
      input = input.map((entry) => ({ ...entry, lineId: moved.get(entry.lineId) ?? entry.lineId }));
    }
    const products = new Map(
      (
        await this.catalog.getMany(
          lines.map((line) => line.productId),
          tx,
        )
      ).map((p) => [p.id, p]),
    );
    // A count with no shelf (a product nobody stocked here) is picked from its fixed shelf, else
    // the warehouse's receiving area (owner 2026-12-08: picking goes through without stock).
    if (input.some((entry) => entry.binId <= 0 && entry.qty.gt(0))) {
      const homeless = input.flatMap((entry) => {
        const line = byLine.get(entry.lineId);
        return line && entry.binId <= 0 && entry.qty.gt(0) ? [line.productId] : [];
      });
      const fixed = await this.locations.defaultBinOf(warehouseId, homeless, tx);
      const receiving = (await this.bins.systemBin(warehouseId, 'RECEIVING', tx)).id;
      input = input.map((entry) => {
        const line = byLine.get(entry.lineId);
        if (!line || entry.binId > 0 || !entry.qty.gt(0)) return entry;
        return { ...entry, binId: fixed.get(line.productId) ?? receiving };
      });
    }
    const binIds = new Set(input.flatMap((entry) => (entry.binId > 0 ? [entry.binId] : [])));
    const bins = new Map((await this.bins.getMany([...binIds], tx)).map((bin) => [bin.id, bin]));
    const staging = (await this.bins.systemBin(warehouseId, 'STAGING', tx)).id;
    const movements: Movement[] = [];
    for (const [index, entry] of input.entries()) {
      const line = byLine.get(entry.lineId);
      if (!line) continue;
      // A line nothing was picked of needs no shelf: a product with no stock has none to offer
      // (owner 2026-12-07, the confirm failed on an out-of-stock line).
      if (entry.qty.isZero()) continue;
      const bin = bins.get(entry.binId);
      if (!bin || bin.warehouseId !== warehouseId) {
        throw invalid(`lines.${index}.binId`, 'ofWarehouse', "a shelf of the line's warehouse");
      }
      const base = products.get(line.productId)?.baseUnit;
      if (!base) throw notFound('product', line.productId);
      movements.push(...pickLegs(order.id, line, base.id, entry.qty, bin.id, staging));
    }
    // Owner 2026-12-08 («Ингэж болдог байх ёстой»): a keeper's count goes through even when the
    // shelf shows less. Since ADR-0341 (owner 2026-12-11) nothing is adjusted in for it: the shelf
    // and the warehouse go below zero, and the goods that arrive later fill the hole.
    await this.posting.post(tx, ctx, {
      docs: [{ docType: 'SO', docId: order.id, external: true }],
      movements,
      reservationConsume: { docType: 'SO', docLineIds: lines.map((line) => line.id) },
    });
    // Picked above the ordered quantity: the extra comes from free stock, never from another
    // order's reservation (owner 2026-12-07); free stock may fall below zero (ADR-0341).
    await tx.execute(sql`
      UPDATE sales_order_lines l SET qty_picked = v.qty, pick_bin_id = v.bin_id
        FROM unnest(${sql.param(input.map((entry) => entry.lineId))}::bigint[],
                    ${sql.param(input.map((entry) => salesOrderLines.qtyPicked.mapToDriverValue(entry.qty)))}::numeric[],
                    ${sql.param(input.map((entry) => (entry.qty.isZero() ? null : entry.binId)))}::bigint[])
             AS v (id, qty, bin_id)
       WHERE l.id = v.id`);
    // The confirmed counts against the ordered ones, in the order's history (owner 2026-12-08).
    await this.recordPicks(
      tx,
      ctx,
      order,
      'PICKED',
      input.flatMap((entry) => {
        const line = byLine.get(entry.lineId);
        return line ? [{ line, before: line.qtyBase, after: entry.qty }] : [];
      }),
      products,
    );
    await tx
      .update(salesOrderPicks)
      .set({
        status: 'DONE',
        pickerId: part.pickerId ?? ctx.userId,
        startedAt: part.startedAt ?? sql`now()`,
        doneAt: sql`now()`,
        updatedAt: sql`now()`,
      })
      .where(
        and(eq(salesOrderPicks.orderId, order.id), eq(salesOrderPicks.warehouseId, warehouseId)),
      );
    await this.audit.record(tx, ctx, {
      action: 'PICK',
      entity: 'sales_orders',
      entityId: order.id,
      after: {
        warehouseId,
        lines: input.map((entry) => ({
          lineId: entry.lineId,
          qty: entry.qty.toFixed(),
          binId: entry.binId,
        })),
        short: input.filter((entry) => entry.qty.lt(byLine.get(entry.lineId)?.qtyBase ?? 0)).length,
      },
    });
    const sent = await this.pushPartInTx(tx, ctx, order, warehouseId);
    // ADR-0411: its movement document prints by itself, the goods leave with it.
    if (sent && !options.inBatch) {
      await this.papers.requestInTx(tx, ctx.userId, [
        {
          orderId: order.id,
          batchId: null,
          warehouseId,
          kind: 'MOVEMENT',
          target: order.urgent ? 'WAREHOUSE' : null,
        },
      ]);
    }
    await this.touchOrder(tx, order.id);
    const packed = (await this.missingInTx(tx, order.id)).length === 0;
    const status: OrderStatus = packed ? 'PACKED' : 'PICKING';
    if (status !== order.status) {
      await tx
        .update(salesOrders)
        .set({
          status,
          ...(packed ? { pickedAt: sql`now()`, pickedBy: actorUserId(ctx) } : {}),
          updatedAt: sql`now()`,
        })
        .where(eq(salesOrders.id, order.id));
      await this.event(tx, ctx, order.id, order.status, status);
      order.status = status;
    }
    await this.advance.advanceInTx(tx, ctx, order, packed ? 'PREPARED' : 'PICKING');
    return packed;
  }

  /**
   * A version of the order's history (ADR-0147's changes) holding picked counts: PICKED is a
   * confirmed count against the ordered quantity, UNPICKED a count taken back by a reopen, an edit
   * or a cancel. Base units; the total does not move.
   */
  private async recordPicks(
    tx: Tx,
    actor: Actor | AuthContext,
    order: OrderRow,
    kind: 'PICKED' | 'UNPICKED',
    entries: readonly { line: LineRow; before: Decimal; after: Decimal | null }[],
    products: ReadonlyMap<number, { name: string; baseUnit: { uomName: string } | null }>,
  ): Promise<void> {
    if (entries.length === 0) return;
    const [last] = await tx
      .select({ version: sql<number>`coalesce(max(${salesOrderChanges.version}), 0)::int` })
      .from(salesOrderChanges)
      .where(eq(salesOrderChanges.orderId, order.id));
    await tx.insert(salesOrderChanges).values({
      orderId: order.id,
      version: (last?.version ?? 0) + 1,
      status: order.status,
      fields: [],
      lines: entries.map(({ line, before, after }) => {
        const product = products.get(line.productId);
        return {
          kind,
          productName: product?.name ?? '',
          unitName: product?.baseUnit?.uomName ?? '',
          warehouseId: line.warehouseId,
          qtyBefore: before.toString(),
          qtyAfter: after === null ? null : after.toString(),
          totalBefore: null,
          totalAfter: null,
        };
      }),
      totalBefore: order.total,
      totalAfter: order.total,
      actorId: actorUserId(actor),
    });
  }

  /**
   * The picked goods of these warehouses' parts back from STAGING onto the shelves they left; the
   * lines lose their counts, the parts are OPEN again and a PACKED order is picking again. The
   * caller re-reserves the lines (a reopen) or prices and reserves the changed order (an edit).
   */
  async unpickInTx(
    tx: Tx,
    actor: Actor | AuthContext,
    order: OrderRow,
    warehouseIds: readonly number[],
  ): Promise<void> {
    if (warehouseIds.length === 0) return;
    const wanted = new Set(warehouseIds);
    // ADR-0376: a part already in the hall is not taken back here; the hall's check or
    // «Хөдөлгөөний засвар» corrects it.
    const moved = (await this.partsOf(tx, order.id)).filter(
      (part) => wanted.has(part.warehouseId) && part.transferId !== null,
    );
    if (moved.length > 0) {
      const names = await this.org.warehouseNames(
        moved.map((part) => part.warehouseId),
        tx,
      );
      throw new AppError('PICK_PART_TRANSFERRED', 'the part is already in the hall', {
        number: order.number ?? String(order.id),
        warehouses: moved.map((part) => names.get(part.warehouseId) ?? '').join(', '),
      });
    }
    const lines = (await this.linesOf(tx, order.id)).filter((line) => wanted.has(line.warehouseId));
    const products = new Map(
      (
        await this.catalog.getMany(
          lines.map((line) => line.productId),
          tx,
        )
      ).map((p) => [p.id, p]),
    );
    const movements: Movement[] = [];
    for (const warehouseId of wanted) {
      const picked = lines.filter(
        (line) => line.warehouseId === warehouseId && line.qtyPicked?.gt(0) && line.pickBinId,
      );
      if (picked.length === 0) continue;
      const staging = (await this.bins.systemBin(warehouseId, 'STAGING', tx)).id;
      for (const line of picked) {
        const base = products.get(line.productId)?.baseUnit;
        if (!base || !line.qtyPicked || line.pickBinId === null) continue;
        // Back the way they came, as a shelf move: out of STAGING, onto the shelf they left.
        movements.push(
          ...pickLegs(order.id, line, base.id, line.qtyPicked, staging, line.pickBinId, 'BACK'),
        );
      }
    }
    if (movements.length > 0) {
      await this.posting.post(tx, actor, {
        docs: [{ docType: 'SO', docId: order.id, external: true }],
        movements,
      });
    }
    // The counts taken back, in the order's history (owner 2026-12-08).
    await this.recordPicks(
      tx,
      actor,
      order,
      'UNPICKED',
      lines.flatMap((line) =>
        line.qtyPicked === null ? [] : [{ line, before: line.qtyPicked, after: null }],
      ),
      products,
    );
    if (lines.length > 0) {
      await tx
        .update(salesOrderLines)
        .set({
          // The count taken back stays as the next pick's first figure (owner 2026-12-10).
          qtyPickedBefore: sql`coalesce(${salesOrderLines.qtyPicked}, ${salesOrderLines.qtyPickedBefore})`,
          qtyPicked: null,
          pickBinId: null,
        })
        .where(
          idIn(
            salesOrderLines.id,
            lines.map((line) => line.id),
          ),
        );
    }
    await tx
      .update(salesOrderPicks)
      .set({ status: 'OPEN', pickerId: null, startedAt: null, doneAt: null, updatedAt: sql`now()` })
      .where(
        and(
          eq(salesOrderPicks.orderId, order.id),
          inArray(salesOrderPicks.warehouseId, [...wanted]),
        ),
      );
    await this.touchOrder(tx, order.id);
    if (order.status === 'PACKED') {
      await tx
        .update(salesOrders)
        .set({ status: 'PICKING', pickedAt: null, pickedBy: null, updatedAt: sql`now()` })
        .where(eq(salesOrders.id, order.id));
      await this.event(tx, actor, order.id, 'PACKED', 'PICKING');
      order.status = 'PICKING';
    }
  }

  /** ADR-0376: the warehouses whose part of the order is already in the hall. */
  async transferredWarehousesInTx(tx: Tx, orderId: number): Promise<Set<number>> {
    return new Set(
      (await this.partsOf(tx, orderId))
        .filter((part) => part.transferId !== null)
        .map((part) => part.warehouseId),
    );
  }

  /**
   * ADR-0376 (owner 2026-12-17): a transfer order's warehouse part goes into the hall as soon as it
   * is done, without waiting for the other warehouses: its picked goods leave the warehouse's
   * STAGING in one received push noted with the order's number (as the TRANSFER stage does), its
   * lines count as delivered, and the part remembers the push. A part that sent nothing moves no
   * goods and stays without a push (false).
   */
  private async pushPartInTx(
    tx: Tx,
    ctx: AuthContext,
    order: OrderRow,
    warehouseId: number,
  ): Promise<boolean> {
    if (order.pipelineId === null) return false;
    const [pipeline] = await tx
      .select({ kind: salesPipelines.kind, hallId: salesPipelines.transferWarehouseId })
      .from(salesPipelines)
      .where(eq(salesPipelines.id, order.pipelineId));
    if (!pipeline || pipeline.kind !== 'TRANSFER' || pipeline.hallId === null) return false;
    const lines = (await this.linesOf(tx, order.id)).filter(
      (line) => line.warehouseId === warehouseId && (line.qtyPicked?.gt(0) ?? false),
    );
    if (lines.length === 0) return false;
    const perProduct = new Map<number, Decimal>();
    for (const line of lines) {
      perProduct.set(
        line.productId,
        (perProduct.get(line.productId) ?? new Decimal(0)).plus(line.qtyPicked ?? 0),
      );
    }
    const products = new Map(
      (await this.catalog.getMany([...perProduct.keys()], tx)).map((p) => [p.id, p]),
    );
    const staging = await this.bins.systemBin(warehouseId, 'STAGING', tx);
    const transfer = await this.transfers.pushInTx(tx, ctx, {
      sourceWarehouseId: warehouseId,
      destWarehouseId: pipeline.hallId,
      note: order.number,
      lines: [...perProduct].map(([productId, qty]) => {
        const base = products.get(productId)?.baseUnit;
        if (!base) throw new Error(`product ${productId} has no base unit`);
        return { productUnitId: base.id, qty, binId: staging.id };
      }),
    });
    await tx
      .update(salesOrderLines)
      .set({ qtyDelivered: sql`coalesce(qty_picked, 0)` })
      .where(
        and(eq(salesOrderLines.orderId, order.id), eq(salesOrderLines.warehouseId, warehouseId)),
      );
    await tx
      .update(salesOrderPicks)
      .set({ transferId: transfer.id, transferredAt: sql`now()`, updatedAt: sql`now()` })
      .where(
        and(eq(salesOrderPicks.orderId, order.id), eq(salesOrderPicks.warehouseId, warehouseId)),
      );
    await this.audit.record(tx, ctx, {
      action: 'TRANSFER_PART',
      entity: 'sales_orders',
      entityId: order.id,
      after: { number: order.number, warehouseId, transfer: transfer.number },
    });
    return true;
  }

  /**
   * The lines of these warehouses written again under new ids (their parts with them), unpicked:
   * a line's pick and its way back are each posted once in the ledger (keyed per line), so a line
   * picked again after a reopen is a new line. Returns the new lines.
   */
  async renewLinesInTx(
    tx: Tx,
    orderId: number,
    warehouseIds: readonly number[],
  ): Promise<LineRow[]> {
    const wanted = new Set(warehouseIds);
    const old = (await this.linesOf(tx, orderId)).filter((line) => wanted.has(line.warehouseId));
    if (old.length === 0) return [];
    const parts = await tx
      .select()
      .from(salesOrderLineParts)
      .where(
        idIn(
          salesOrderLineParts.lineId,
          old.map((line) => line.id),
        ),
      );
    await tx.delete(salesOrderLineParts).where(
      idIn(
        salesOrderLineParts.lineId,
        old.map((line) => line.id),
      ),
    );
    await tx.delete(salesOrderLines).where(
      idIn(
        salesOrderLines.id,
        old.map((line) => line.id),
      ),
    );
    const fresh: LineRow[] = [];
    for (const line of old) {
      const { id: oldId, ...values } = line;
      const [row] = await tx
        .insert(salesOrderLines)
        .values({ ...values, qtyPicked: null, pickBinId: null, qtyDelivered: null })
        .returning();
      if (!row) throw new Error('order line insert returned no row');
      fresh.push(row);
      const own = parts.filter((part) => part.lineId === oldId);
      if (own.length > 0) {
        await tx
          .insert(salesOrderLineParts)
          .values(own.map(({ id: _id, ...part }) => ({ ...part, lineId: row.id })));
      }
    }
    return fresh;
  }

  /** The warehouses whose part holds picked goods (DONE). */
  async doneWarehousesInTx(tx: Tx, orderId: number): Promise<Set<number>> {
    return new Set(
      (await this.partsOf(tx, orderId))
        .filter((part) => part.status === 'DONE')
        .map((part) => part.warehouseId),
    );
  }

  private async takeInTx(
    tx: Tx,
    ctx: AuthContext,
    order: OrderRow,
    part: PickRow,
    pickerId: number,
  ): Promise<void> {
    await tx
      .update(salesOrderPicks)
      .set({
        status: 'PICKING',
        pickerId,
        startedAt: part.startedAt ?? sql`now()`,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(salesOrderPicks.orderId, order.id),
          eq(salesOrderPicks.warehouseId, part.warehouseId),
        ),
      );
    if (order.status === 'CONFIRMED') {
      await tx
        .update(salesOrders)
        .set({ status: 'PICKING', updatedAt: sql`now()` })
        .where(eq(salesOrders.id, order.id));
      await this.event(tx, ctx, order.id, 'CONFIRMED', 'PICKING');
      order.status = 'PICKING';
    }
    await this.touchOrder(tx, order.id);
    await this.audit.record(tx, ctx, {
      action: pickerId === ctx.userId ? 'PICK_TAKE' : 'PICK_ASSIGN',
      entity: 'sales_orders',
      entityId: order.id,
      before: { warehouseId: part.warehouseId, pickerId: part.pickerId },
      after: { warehouseId: part.warehouseId, pickerId },
    });
    await this.advance.advanceInTx(tx, ctx, order, 'PICKING');
  }

  /**
   * Every change of a part moves the order's updatedAt, so an office save from before it is
   * refused as stale (ADR-0130): nobody's change is overwritten by another's.
   */
  private async touchOrder(tx: Tx, orderId: number): Promise<void> {
    await tx
      .update(salesOrders)
      .set({ updatedAt: sql`now()` })
      .where(eq(salesOrders.id, orderId));
  }

  private assertPicking(order: OrderRow): void {
    if (order.status === 'CONFIRMED' || order.status === 'PICKING' || order.status === 'PACKED') {
      return;
    }
    throw new AppError('ORDER_STATE_INVALID', `the order is ${order.status}`, {
      status: order.status,
      expected: 'CONFIRMED',
    });
  }

  /** The order FOR UPDATE, if the caller sees it. */
  private async lockOrder(ctx: AuthContext, tx: Tx, orderId: number): Promise<OrderRow> {
    const [order] = await tx
      .select()
      .from(salesOrders)
      .where(eq(salesOrders.id, orderId))
      .for('update');
    if (!order) throw notFound('sales order', orderId);
    const access: Access = await this.access.load(ctx, tx);
    if (isContext(ctx) && !access.canSee(order)) throw notFound('sales order', orderId);
    return order;
  }

  private async lockPart(tx: Tx, orderId: number, warehouseId: number): Promise<PickRow> {
    const [part] = await tx
      .select()
      .from(salesOrderPicks)
      .where(
        and(eq(salesOrderPicks.orderId, orderId), eq(salesOrderPicks.warehouseId, warehouseId)),
      )
      .for('update');
    if (!part) throw notFound('pick part', warehouseId);
    return part;
  }

  private partsOf(executor: Db | Tx, orderId: number): Promise<PickRow[]> {
    return executor
      .select()
      .from(salesOrderPicks)
      .where(eq(salesOrderPicks.orderId, orderId))
      .orderBy(asc(salesOrderPicks.warehouseId));
  }

  private linesOf(executor: Db | Tx, orderId: number): Promise<LineRow[]> {
    return executor
      .select()
      .from(salesOrderLines)
      .where(eq(salesOrderLines.orderId, orderId))
      .orderBy(asc(salesOrderLines.lineNo));
  }

  private async views(rows: readonly PickRow[], executor: Db | Tx): Promise<PickPart[]> {
    const warehouses = await this.org.warehouseNames(
      rows.map((row) => row.warehouseId),
      executor,
    );
    const pickers = await this.names.namesOf(
      rows.flatMap((row) => (row.pickerId === null ? [] : [row.pickerId])),
      executor,
    );
    return rows.map((row) => ({
      orderId: row.orderId,
      warehouseId: row.warehouseId,
      warehouseName: warehouses.get(row.warehouseId) ?? String(row.warehouseId),
      status: row.status,
      pickerId: row.pickerId,
      pickerName: row.pickerId === null ? null : (pickers.get(row.pickerId) ?? null),
      startedAt: row.startedAt,
      doneAt: row.doneAt,
    }));
  }

  private async event(
    tx: Tx,
    actor: AuditActor,
    orderId: number,
    fromStatus: OrderStatus,
    toStatus: OrderStatus,
  ): Promise<void> {
    await tx.insert(orderStatusEvents).values({
      orderId,
      fromStatus,
      toStatus,
      reason: null,
      actorId: actorUserId(actor),
      actorLabel: actor.kind === 'SYSTEM' ? actor.label : null,
    });
  }
}

/** The two legs of moving a line's goods from one shelf to another under the order's document. */
function pickLegs(
  orderId: number,
  line: LineRow,
  baseUnitId: number,
  qty: Decimal,
  fromBinId: number,
  toBinId: number,
  way: 'PICK' | 'BACK' = 'PICK',
): Movement[] {
  const common = {
    docType: 'SO' as const,
    docId: orderId,
    docLineId: line.id,
    warehouseId: line.warehouseId,
    productId: line.productId,
    enteredQty: qty,
    productUnitId: baseUnitId,
    factorSnapshot: new Decimal(1),
  };
  const [out, into] =
    way === 'PICK'
      ? (['PICK_OUT', 'PICK_IN'] as const)
      : (['BIN_MOVE_OUT', 'BIN_MOVE_IN'] as const);
  return [
    { ...common, movementType: out, leg: 1, binId: fromBinId, qtyBase: qty.negated() },
    { ...common, movementType: into, leg: 2, binId: toBinId, qtyBase: qty },
  ];
}

function takenOrState(part: PickRow): AppError {
  if (part.status === 'PICKING') {
    return new AppError('PICK_TAKEN', 'another picker holds the part', {
      pickerId: part.pickerId,
    });
  }
  return new AppError('PICK_STATE_INVALID', `the part is ${part.status}`, { status: part.status });
}
