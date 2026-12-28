import { Inject, Injectable } from '@nestjs/common';
import { formatDocNumber } from '@tugeel/shared/inventory';
import { Decimal } from '@tugeel/shared/money';
import { businessYear } from '@tugeel/shared/time';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { DEFAULT_PAGE_LIMIT, decodeCursor, toPage } from '../../../common/pagination/page';
import { UnitConversionService } from '../../catalog';
import {
  actorUserId,
  type AuthContext,
  AuditService,
  NumberingService,
  OrgService,
  ScopeService,
} from '../../identity';
import {
  LOCATION_MOVE_SIDES,
  LOCATION_MOVE_STATUSES,
  locationMoveLines,
  locationMoves,
  locationMoveSignoffs,
} from '../schema';
import { ProductLocationsService } from './product-locations.service';
import { optionalText } from './support';
import { TransfersService } from './transfers.service';

export type LocationMoveStatus = (typeof LOCATION_MOVE_STATUSES)[number];
export type LocationMoveSide = (typeof LOCATION_MOVE_SIDES)[number];
/**
 * Where a move stands, as the owner named the steps (2026-12-16): «Ноорог», «Хүсэлт илгээсэн»
 * (sent, nobody confirmed yet), «Хүлээлгэн өгсөн тал баталж байна», «Хүлээн авсан тал баталж
 * байна», «Гүйлгээ хийгдсэн», or cancelled.
 */
export type LocationMoveStage = 'DRAFT' | 'SENT' | 'SOURCES' | 'DESTS' | 'POSTED' | 'CANCELLED';

export const MAX_LOCATION_MOVE_LINES = 500;
const NUMBER_SCOPE = 'MV';
const TRANSFERS = 'inventory.transfers.manage';
const MOVE_KINDS = ['WHOLESALE', 'STORE'] as const;

type MoveRow = typeof locationMoves.$inferSelect;
type LineRow = typeof locationMoveLines.$inferSelect;
type SignoffRow = typeof locationMoveSignoffs.$inferSelect;

export interface LocationMoveLineInput {
  productId: number;
  sourceWarehouseId: number;
  destWarehouseId: number;
  /** In the product's base unit. */
  qty: Decimal;
}

export interface LocationMoveLine {
  id: number;
  productId: number;
  productSku: string;
  productName: string;
  /** The product's base unit, the unit of every quantity here. */
  unitName: string;
  sourceWarehouseId: number;
  sourceWarehouseName: string;
  destWarehouseId: number;
  destWarehouseName: string;
  homeWarehouseName: string | null;
  /** On hand at the source now. */
  sourceOnHand: Decimal;
  qty: Decimal;
  sentQty: Decimal | null;
  receivedQty: Decimal | null;
  /** Both sides gave a quantity and they differ. */
  mismatch: boolean;
  transferId: number | null;
  transferNumber: string | null;
}

export interface LocationMoveSignoff {
  warehouseId: number;
  warehouseName: string;
  side: LocationMoveSide;
  confirmedAt: Date | null;
  confirmedByName: string | null;
  /** The caller may confirm (or withdraw) for this location and side. */
  mine: boolean;
}

export interface LocationMoveDetail {
  id: number;
  number: string | null;
  status: LocationMoveStatus;
  stage: LocationMoveStage;
  note: string | null;
  sources: { confirmed: number; total: number };
  dests: { confirmed: number; total: number };
  createdAt: Date;
  createdByName: string | null;
  sentAt: Date | null;
  sentByName: string | null;
  postedAt: Date | null;
  cancelledAt: Date | null;
  cancelledByName: string | null;
  cancelReason: string | null;
  /** The caller may cancel it now; a posted one needs every location of the move (ADR-0425). */
  canCancel: boolean;
  lines: LocationMoveLine[];
  signoffs: LocationMoveSignoff[];
}

export interface LocationMoveSummary {
  id: number;
  number: string | null;
  status: LocationMoveStatus;
  stage: LocationMoveStage;
  note: string | null;
  cancelReason: string | null;
  sources: { confirmed: number; total: number };
  dests: { confirmed: number; total: number };
  lineCount: number;
  /** Every location the move touches, by name. */
  warehouseNames: string[];
  /** The caller has a location still to confirm on it. */
  waitingForMe: boolean;
  createdAt: Date;
  createdByName: string | null;
}

export interface LocationMoveListQuery {
  status?: LocationMoveStatus;
  /** Only moves where one of the caller's locations has still to confirm. */
  mine?: boolean;
  cursor?: string;
  limit?: number;
}

export interface LocationMoveConfirmInput {
  warehouseId: number;
  side: LocationMoveSide;
  /** Every line of that location and side, in base units; 0 = none went or came. */
  lines: readonly { lineId: number; qty: Decimal }[];
}

/**
 * «Хөдөлгөөн» (ADR-0371): goods that already moved, written down line by line with each line's
 * own source and destination, and confirmed by both sides before the stock moves. Every write
 * locks the header first.
 */
@Injectable()
export class LocationMovesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly org: OrgService,
    private readonly scope: ScopeService,
    private readonly numbering: NumberingService,
    private readonly units: UnitConversionService,
    private readonly locations: ProductLocationsService,
    private readonly transfers: TransfersService,
  ) {}

  create(
    ctx: AuthContext,
    input: { note?: string | null; lines?: readonly LocationMoveLineInput[] },
  ): Promise<LocationMoveDetail> {
    return inTransaction(this.db, async (tx) => {
      if ((input.lines?.length ?? 0) > MAX_LOCATION_MOVE_LINES) {
        throw invalid('lines', 'max', `at most ${MAX_LOCATION_MOVE_LINES} lines`);
      }
      const [header] = await tx
        .insert(locationMoves)
        .values({ note: optionalText(input.note) ?? null, createdBy: actorUserId(ctx) })
        .returning();
      if (!header) throw new Error('location move insert returned no row');
      for (const line of input.lines ?? []) await this.insertLine(tx, header.id, line);
      await this.audit.record(tx, ctx, {
        action: 'CREATE',
        entity: 'location_moves',
        entityId: header.id,
        after: header,
      });
      return this.get(ctx, header.id, tx);
    });
  }

  update(
    ctx: AuthContext,
    id: number,
    patch: { note?: string | null },
  ): Promise<LocationMoveDetail> {
    return inTransaction(this.db, async (tx) => {
      const header = await this.lock(tx, id);
      if (header.status === 'POSTED' || header.status === 'CANCELLED') throw stateError(header);
      if (patch.note !== undefined) {
        await tx
          .update(locationMoves)
          .set({ note: optionalText(patch.note) ?? null, updatedAt: sql`now()` })
          .where(eq(locationMoves.id, id));
        await this.audit.record(tx, ctx, {
          action: 'UPDATE',
          entity: 'location_moves',
          entityId: id,
          before: { note: header.note },
          after: patch,
        });
      }
      return this.get(ctx, id, tx);
    });
  }

  addLine(ctx: AuthContext, id: number, line: LocationMoveLineInput): Promise<LocationMoveDetail> {
    return inTransaction(this.db, async (tx) => {
      const header = await this.lock(tx, id);
      assertDraft(header);
      const [count] = await tx
        .select({ count: sql<string>`count(*)` })
        .from(locationMoveLines)
        .where(eq(locationMoveLines.moveId, id));
      if (Number.parseInt(count?.count ?? '0', 10) >= MAX_LOCATION_MOVE_LINES) {
        throw invalid('lines', 'max', `at most ${MAX_LOCATION_MOVE_LINES} lines`);
      }
      await this.insertLine(tx, id, line);
      await this.touch(tx, id);
      return this.get(ctx, id, tx);
    });
  }

  updateLine(
    ctx: AuthContext,
    lineId: number,
    patch: Partial<Omit<LocationMoveLineInput, 'productId'>>,
  ): Promise<LocationMoveDetail> {
    return inTransaction(this.db, async (tx) => {
      const found = await this.lineById(tx, lineId);
      const header = await this.lock(tx, found.moveId);
      assertDraft(header);
      const line = await this.lineById(tx, lineId);
      const next = {
        productId: line.productId,
        sourceWarehouseId: patch.sourceWarehouseId ?? line.sourceWarehouseId,
        destWarehouseId: patch.destWarehouseId ?? line.destWarehouseId,
        qty: patch.qty ?? line.qtyBase,
      };
      const qtyBase = await this.checkLine(tx, next);
      await tx
        .update(locationMoveLines)
        .set({
          sourceWarehouseId: next.sourceWarehouseId,
          destWarehouseId: next.destWarehouseId,
          qtyBase,
          updatedAt: sql`now()`,
        })
        .where(eq(locationMoveLines.id, lineId))
        .catch(duplicateLine);
      await this.touch(tx, header.id);
      return this.get(ctx, header.id, tx);
    });
  }

  removeLine(ctx: AuthContext, lineId: number): Promise<LocationMoveDetail> {
    return inTransaction(this.db, async (tx) => {
      const found = await this.lineById(tx, lineId);
      const header = await this.lock(tx, found.moveId);
      assertDraft(header);
      await tx.delete(locationMoveLines).where(eq(locationMoveLines.id, lineId));
      await this.touch(tx, header.id);
      return this.get(ctx, header.id, tx);
    });
  }

  /**
   * DRAFT → SENT: the number is drawn (kept when it was sent before) and every location of both
   * sides gets its confirmation to give.
   */
  send(ctx: AuthContext, id: number): Promise<LocationMoveDetail> {
    return inTransaction(this.db, async (tx) => {
      const header = await this.lock(tx, id);
      if (header.status === 'SENT') return this.get(ctx, id, tx);
      assertDraft(header);
      const lines = await this.linesOf(tx, id);
      if (lines.length === 0) throw new AppError('LOCATION_MOVE_EMPTY', `move ${id} has no lines`);
      for (const line of lines) {
        await this.checkLine(tx, {
          productId: line.productId,
          sourceWarehouseId: line.sourceWarehouseId,
          destWarehouseId: line.destWarehouseId,
          qty: line.qtyBase,
        });
      }
      const number =
        header.number ??
        (await (async () => {
          const year = businessYear(new Date());
          return formatDocNumber(
            NUMBER_SCOPE,
            year,
            await this.numbering.next(tx, NUMBER_SCOPE, year),
          );
        })());
      const sides = signoffsOf(lines);
      await tx
        .insert(locationMoveSignoffs)
        .values(sides.map((entry) => ({ moveId: id, ...entry })))
        .onConflictDoNothing();
      await tx
        .update(locationMoveLines)
        .set({ sentQtyBase: null, receivedQtyBase: null, updatedAt: sql`now()` })
        .where(eq(locationMoveLines.moveId, id));
      await tx
        .update(locationMoves)
        .set({
          status: 'SENT',
          number,
          sentAt: sql`now()`,
          sentBy: actorUserId(ctx),
          updatedAt: sql`now()`,
        })
        .where(eq(locationMoves.id, id));
      await this.audit.record(tx, ctx, {
        action: 'REQUEST',
        entity: 'location_moves',
        entityId: id,
        before: { status: header.status },
        after: { status: 'SENT', number, locations: sides },
      });
      return this.get(ctx, id, tx);
    });
  }

  /** SENT → DRAFT to change the lines: every confirmation and confirmed quantity is cleared. */
  reopen(ctx: AuthContext, id: number): Promise<LocationMoveDetail> {
    return inTransaction(this.db, async (tx) => {
      const header = await this.lock(tx, id);
      if (header.status === 'DRAFT') return this.get(ctx, id, tx);
      if (header.status !== 'SENT') throw stateError(header);
      await tx.delete(locationMoveSignoffs).where(eq(locationMoveSignoffs.moveId, id));
      await tx
        .update(locationMoveLines)
        .set({ sentQtyBase: null, receivedQtyBase: null, updatedAt: sql`now()` })
        .where(eq(locationMoveLines.moveId, id));
      await tx
        .update(locationMoves)
        .set({ status: 'DRAFT', sentAt: null, sentBy: null, updatedAt: sql`now()` })
        .where(eq(locationMoves.id, id));
      await this.audit.record(tx, ctx, {
        action: 'RETURN',
        entity: 'location_moves',
        entityId: id,
        before: { status: header.status },
        after: { status: 'DRAFT' },
      });
      return this.get(ctx, id, tx);
    });
  }

  /**
   * Cancels a move, always with a reason (ADR-0425). One already posted sends its goods back, one
   * push per push it made, to the location and shelf they left; as it undoes what both sides
   * confirmed, it takes somebody who may write every location of the move. `posted_at` is emptied
   * (the table's check: only a POSTED move has one); the audit row keeps it.
   */
  cancel(ctx: AuthContext, id: number, reason: string): Promise<LocationMoveDetail> {
    return inTransaction(this.db, async (tx) => {
      const header = await this.lock(tx, id);
      if (header.status === 'CANCELLED') return this.get(ctx, id, tx);
      const why = optionalText(reason) ?? null;
      if (why === null) throw invalid('reason', 'required', 'why the move is cancelled');
      if (why.length > 300) throw invalid('reason', 'max', 'at most 300 letters');
      const returned: { transferId: number; returnTransferId: number }[] = [];
      if (header.status === 'POSTED') {
        const lines = await this.linesOf(tx, id);
        for (const warehouseId of warehousesOf(lines)) {
          this.scope.assertCanWriteWarehouse(ctx, warehouseId);
        }
        const note = [header.number, why].filter(Boolean).join(' · ');
        for (const transferId of new Set(lines.flatMap((line) => line.transferId ?? []))) {
          const back = await this.transfers.reversePushInTx(tx, ctx, transferId, note);
          returned.push({ transferId, returnTransferId: back.id });
        }
      }
      await tx
        .update(locationMoves)
        .set({
          status: 'CANCELLED',
          postedAt: null,
          cancelledAt: sql`now()`,
          cancelledBy: actorUserId(ctx),
          cancelReason: why,
          updatedAt: sql`now()`,
        })
        .where(eq(locationMoves.id, id));
      await this.audit.record(tx, ctx, {
        action: 'CANCEL',
        entity: 'location_moves',
        entityId: id,
        before: { status: header.status, postedAt: header.postedAt },
        after: { status: 'CANCELLED', reason: why, returned },
      });
      return this.get(ctx, id, tx);
    });
  }

  /**
   * One location confirms its side: the quantity of each of its lines. A line where the other side
   * already confirmed another quantity takes the other side's confirmation back, so that the two
   * sides meet on one number (the owner's card, 2026-12-16). When every location of both sides has
   * confirmed, the stock moves at once.
   */
  confirm(
    ctx: AuthContext,
    id: number,
    input: LocationMoveConfirmInput,
  ): Promise<LocationMoveDetail> {
    return inTransaction(this.db, async (tx) => {
      const header = await this.lock(tx, id);
      if (header.status !== 'SENT') throw stateError(header);
      this.assertMayConfirm(ctx, input.warehouseId);
      const signoffs = await this.signoffsOf(tx, id);
      const own = signoffs.find(
        (row) => row.warehouseId === input.warehouseId && row.side === input.side,
      );
      if (!own) throw invalid('warehouseId', 'side', 'a location of that side of the move');
      const lines = (await this.linesOf(tx, id)).filter((line) =>
        input.side === 'SOURCE'
          ? line.sourceWarehouseId === input.warehouseId
          : line.destWarehouseId === input.warehouseId,
      );
      const given = new Map(input.lines.map((entry) => [entry.lineId, entry.qty]));
      const baseUnits = await this.units.baseUnits(
        lines.map((line) => line.productId),
        tx,
      );
      const withdrawn = new Set<number>();
      const changes: { lineId: number; qty: string }[] = [];
      for (const line of lines) {
        const qty = given.get(line.id);
        if (qty === undefined) {
          throw invalid(`lines.${line.id}`, 'required', 'every line of the location is confirmed');
        }
        if (qty.isNegative()) throw invalid(`lines.${line.id}`, 'min', 'zero or more');
        if (qty.gt(0)) {
          const unit = baseUnits.get(line.productId);
          if (!unit) throw new Error(`product ${line.productId} has no base unit`);
          await this.units.toBase(unit.unitId, qty, tx);
        }
        const other = input.side === 'SOURCE' ? line.receivedQtyBase : line.sentQtyBase;
        if (other !== null && !other.eq(qty)) {
          const otherSide: LocationMoveSide = input.side === 'SOURCE' ? 'DEST' : 'SOURCE';
          const otherWarehouse =
            input.side === 'SOURCE' ? line.destWarehouseId : line.sourceWarehouseId;
          const row = signoffs.find(
            (entry) => entry.side === otherSide && entry.warehouseId === otherWarehouse,
          );
          if (row && row.confirmedAt !== null) withdrawn.add(row.id);
        }
        changes.push({ lineId: line.id, qty: qty.toFixed() });
        await tx
          .update(locationMoveLines)
          .set(
            input.side === 'SOURCE'
              ? { sentQtyBase: qty, updatedAt: sql`now()` }
              : { receivedQtyBase: qty, updatedAt: sql`now()` },
          )
          .where(eq(locationMoveLines.id, line.id));
      }
      if (given.size !== lines.length) {
        throw invalid('lines', 'location', 'only the lines of that location and side');
      }
      await tx
        .update(locationMoveSignoffs)
        .set({ confirmedAt: sql`now()`, confirmedBy: actorUserId(ctx), updatedAt: sql`now()` })
        .where(eq(locationMoveSignoffs.id, own.id));
      if (withdrawn.size > 0) {
        await tx
          .update(locationMoveSignoffs)
          .set({ confirmedAt: null, confirmedBy: null, updatedAt: sql`now()` })
          .where(inArray(locationMoveSignoffs.id, [...withdrawn]));
      }
      await this.audit.record(tx, ctx, {
        action: 'SUBMIT',
        entity: 'location_moves',
        entityId: id,
        after: {
          warehouseId: input.warehouseId,
          side: input.side,
          lines: changes,
          withdrew: signoffs
            .filter((row) => withdrawn.has(row.id))
            .map((row) => ({ warehouseId: row.warehouseId, side: row.side })),
        },
      });
      await this.postIfAgreed(tx, ctx, header);
      return this.get(ctx, id, tx);
    });
  }

  /** A location takes its own confirmation back while the move is not posted. */
  withdraw(
    ctx: AuthContext,
    id: number,
    input: { warehouseId: number; side: LocationMoveSide },
  ): Promise<LocationMoveDetail> {
    return inTransaction(this.db, async (tx) => {
      const header = await this.lock(tx, id);
      if (header.status !== 'SENT') throw stateError(header);
      this.assertMayConfirm(ctx, input.warehouseId);
      const own = (await this.signoffsOf(tx, id)).find(
        (row) => row.warehouseId === input.warehouseId && row.side === input.side,
      );
      if (!own) throw invalid('warehouseId', 'side', 'a location of that side of the move');
      if (own.confirmedAt === null) return this.get(ctx, id, tx);
      await tx
        .update(locationMoveSignoffs)
        .set({ confirmedAt: null, confirmedBy: null, updatedAt: sql`now()` })
        .where(eq(locationMoveSignoffs.id, own.id));
      await this.audit.record(tx, ctx, {
        action: 'RETURN',
        entity: 'location_moves',
        entityId: id,
        after: { warehouseId: input.warehouseId, side: input.side },
      });
      return this.get(ctx, id, tx);
    });
  }

  async get(
    ctx: AuthContext,
    id: number,
    executor: Db | Tx = this.db,
  ): Promise<LocationMoveDetail> {
    const [header] = await executor.select().from(locationMoves).where(eq(locationMoves.id, id));
    if (!header) throw notFound('location move', id);
    const names = await this.userNames(executor, [
      header.createdBy,
      header.sentBy,
      header.cancelledBy,
    ]);
    const lineRows = await executor.execute<{
      id: string;
      product_id: string;
      sku: string;
      name: string;
      unit_name: string | null;
      source_warehouse_id: string;
      source_name: string;
      dest_warehouse_id: string;
      dest_name: string;
      home_name: string | null;
      source_on_hand: string | null;
      qty_base: string;
      sent_qty_base: string | null;
      received_qty_base: string | null;
      transfer_id: string | null;
      transfer_number: string | null;
    }>(sql`
      SELECT l.id, l.product_id, p.sku, p.name,
             (SELECT u.name FROM product_units pu JOIN uoms u ON u.id = pu.uom_id
               WHERE pu.product_id = p.id AND pu.is_base LIMIT 1) AS unit_name,
             l.source_warehouse_id, sw.name AS source_name,
             l.dest_warehouse_id, dw.name AS dest_name,
             (SELECT hw.name FROM product_locations pl JOIN warehouses hw ON hw.id = pl.warehouse_id
               WHERE pl.product_id = p.id AND pl.is_home LIMIT 1) AS home_name,
             (SELECT sum(ws.on_hand) FROM warehouse_stock ws
               WHERE ws.warehouse_id = l.source_warehouse_id AND ws.product_id = p.id) AS source_on_hand,
             l.qty_base, l.sent_qty_base, l.received_qty_base, l.transfer_id, t.number AS transfer_number
        FROM location_move_lines l
        JOIN products p ON p.id = l.product_id
        JOIN warehouses sw ON sw.id = l.source_warehouse_id
        JOIN warehouses dw ON dw.id = l.dest_warehouse_id
        LEFT JOIN transfers t ON t.id = l.transfer_id
       WHERE l.move_id = ${id}
       ORDER BY l.id`);
    const signoffRows = await executor.execute<{
      warehouse_id: string;
      warehouse_name: string;
      side: LocationMoveSide;
      confirmed_at: Date | string | null;
      confirmed_by_name: string | null;
    }>(sql`
      SELECT s.warehouse_id, w.name AS warehouse_name, s.side, s.confirmed_at,
             u.full_name AS confirmed_by_name
        FROM location_move_signoffs s
        JOIN warehouses w ON w.id = s.warehouse_id
        LEFT JOIN users u ON u.id = s.confirmed_by
       WHERE s.move_id = ${id}
       ORDER BY s.side DESC, w.name, s.warehouse_id`);
    const signoffs: LocationMoveSignoff[] = signoffRows.rows.map((row) => {
      const warehouseId = Number.parseInt(row.warehouse_id, 10);
      return {
        warehouseId,
        warehouseName: row.warehouse_name,
        side: row.side,
        confirmedAt: row.confirmed_at === null ? null : new Date(row.confirmed_at),
        confirmedByName: row.confirmed_by_name,
        mine: this.mayConfirm(ctx, warehouseId),
      };
    });
    const progress = progressOf(signoffs);
    return {
      id: header.id,
      number: header.number,
      status: header.status,
      stage: stageOf(header.status, progress),
      note: header.note,
      ...progress,
      createdAt: header.createdAt,
      createdByName: header.createdBy === null ? null : (names.get(header.createdBy) ?? null),
      sentAt: header.sentAt,
      sentByName: header.sentBy === null ? null : (names.get(header.sentBy) ?? null),
      postedAt: header.postedAt,
      cancelledAt: header.cancelledAt,
      cancelledByName: header.cancelledBy === null ? null : (names.get(header.cancelledBy) ?? null),
      cancelReason: header.cancelReason,
      canCancel: this.mayCancel(
        ctx,
        header.status,
        signoffs.map((row) => row.warehouseId),
      ),
      lines: lineRows.rows.map((row) => {
        const sent = row.sent_qty_base === null ? null : new Decimal(row.sent_qty_base);
        const received = row.received_qty_base === null ? null : new Decimal(row.received_qty_base);
        return {
          id: Number.parseInt(row.id, 10),
          productId: Number.parseInt(row.product_id, 10),
          productSku: row.sku,
          productName: row.name,
          unitName: row.unit_name ?? '',
          sourceWarehouseId: Number.parseInt(row.source_warehouse_id, 10),
          sourceWarehouseName: row.source_name,
          destWarehouseId: Number.parseInt(row.dest_warehouse_id, 10),
          destWarehouseName: row.dest_name,
          homeWarehouseName: row.home_name,
          sourceOnHand: new Decimal(row.source_on_hand ?? '0'),
          qty: new Decimal(row.qty_base),
          sentQty: sent,
          receivedQty: received,
          mismatch: sent !== null && received !== null && !sent.eq(received),
          transferId: row.transfer_id === null ? null : Number.parseInt(row.transfer_id, 10),
          transferNumber: row.transfer_number,
        };
      }),
      signoffs,
    };
  }

  async list(
    ctx: AuthContext,
    query: LocationMoveListQuery,
  ): Promise<{ data: LocationMoveSummary[]; nextCursor: string | null }> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const cursor = decodeCursor(query.cursor);
    const after = typeof cursor?.['id'] === 'number' ? cursor['id'] : null;
    const writable = ctx.writableWarehouseIds === null ? null : [...ctx.writableWarehouseIds];
    const mine = query.mine === true;
    const result = await this.db.execute<{
      id: string;
      number: string | null;
      status: LocationMoveStatus;
      note: string | null;
      cancel_reason: string | null;
      created_at: Date | string;
      created_by_name: string | null;
      line_count: string;
      warehouse_names: string[] | null;
      signoffs: { warehouseId: number; side: LocationMoveSide; confirmed: boolean }[] | null;
    }>(sql`
      SELECT m.id, m.number, m.status, m.note, m.cancel_reason, m.created_at, u.full_name AS created_by_name,
             (SELECT count(*) FROM location_move_lines l WHERE l.move_id = m.id) AS line_count,
             (SELECT array_agg(DISTINCT w.name ORDER BY w.name) FROM location_move_lines l
                JOIN warehouses w ON w.id IN (l.source_warehouse_id, l.dest_warehouse_id)
               WHERE l.move_id = m.id) AS warehouse_names,
             (SELECT json_agg(json_build_object('warehouseId', s.warehouse_id, 'side', s.side,
                     'confirmed', s.confirmed_at IS NOT NULL))
                FROM location_move_signoffs s WHERE s.move_id = m.id) AS signoffs
        FROM location_moves m
        LEFT JOIN users u ON u.id = m.created_by
       WHERE TRUE
         ${query.status ? sql`AND m.status = ${query.status}` : sql``}
         ${after === null ? sql`` : sql`AND m.id < ${after}`}
         ${
           mine
             ? sql`AND m.status = 'SENT' AND EXISTS (SELECT 1 FROM location_move_signoffs s
                    WHERE s.move_id = m.id AND s.confirmed_at IS NULL
                    ${writable === null ? sql`` : sql`AND s.warehouse_id = ANY(${`{${writable.join(',')}}`}::bigint[])`})`
             : sql``
         }
       ORDER BY m.id DESC
       LIMIT ${limit + 1}`);
    const rows: LocationMoveSummary[] = result.rows.map((row) => {
      const signoffs = (row.signoffs ?? []).map((entry) => ({
        side: entry.side,
        confirmedAt: entry.confirmed ? new Date(0) : null,
      }));
      const progress = progressOf(signoffs);
      return {
        id: Number.parseInt(row.id, 10),
        number: row.number,
        status: row.status,
        stage: stageOf(row.status, progress),
        note: row.note,
        cancelReason: row.cancel_reason,
        ...progress,
        lineCount: Number.parseInt(row.line_count, 10),
        warehouseNames: row.warehouse_names ?? [],
        waitingForMe:
          row.status === 'SENT' &&
          (row.signoffs ?? []).some(
            (entry) =>
              !entry.confirmed &&
              this.mayConfirm(ctx, Number.parseInt(String(entry.warehouseId), 10)),
          ),
        createdAt: new Date(row.created_at),
        createdByName: row.created_by_name,
      };
    });
    return toPage(rows, limit, (row) => ({ id: row.id }));
  }

  /** The locations a move may name: the active wholesale warehouses and stores. */
  async locationsList(): Promise<{ id: number; name: string; kind: string }[]> {
    const result = await this.db.execute<{ id: string; name: string; kind: string }>(sql`
      SELECT id, name, kind FROM warehouses
       WHERE status = 'ACTIVE' AND kind IN ('WHOLESALE', 'STORE')
       ORDER BY kind, name`);
    return result.rows.map((row) => ({
      id: Number.parseInt(row.id, 10),
      name: row.name,
      kind: row.kind,
    }));
  }

  /**
   * Moves the stock once every location of both sides has confirmed: the confirmations agree by
   * construction (a differing one takes the other back), so each line moves its quantity, one
   * received push per source → destination pair, from the shelf `sourceBinsOf` chooses.
   */
  private async postIfAgreed(tx: Tx, ctx: AuthContext, header: MoveRow): Promise<void> {
    const signoffs = await this.signoffsOf(tx, header.id);
    if (signoffs.some((row) => row.confirmedAt === null)) return;
    const lines = await this.linesOf(tx, header.id);
    if (lines.some((line) => line.sentQtyBase === null || line.receivedQtyBase === null)) return;
    if (lines.some((line) => !(line.sentQtyBase as Decimal).eq(line.receivedQtyBase as Decimal))) {
      return;
    }
    const baseUnits = await this.units.baseUnits(
      lines.map((line) => line.productId),
      tx,
    );
    const pairs = new Map<string, LineRow[]>();
    for (const line of lines) {
      if (!(line.receivedQtyBase as Decimal).gt(0)) continue;
      const key = `${line.sourceWarehouseId}>${line.destWarehouseId}`;
      pairs.set(key, [...(pairs.get(key) ?? []), line]);
    }
    const note = [header.number, header.note].filter(Boolean).join(' · ').slice(0, 500);
    const pushed: { transferId: number; lineIds: number[] }[] = [];
    for (const group of pairs.values()) {
      const first = group[0];
      if (!first) continue;
      const source = await this.org.getWarehouse(first.sourceWarehouseId, tx);
      const bins = await this.transfers.sourceBinsOf(
        tx,
        source,
        group.map((line) => line.productId),
      );
      const transfer = await this.transfers.pushInTx(tx, ctx, {
        sourceWarehouseId: first.sourceWarehouseId,
        destWarehouseId: first.destWarehouseId,
        note,
        lines: group.map((line) => {
          const unit = baseUnits.get(line.productId);
          const binId = bins.get(line.productId);
          if (!unit || binId === undefined) {
            throw new Error(`line ${line.id} has no base unit or shelf`);
          }
          return { productUnitId: unit.unitId, qty: line.receivedQtyBase as Decimal, binId };
        }),
      });
      await tx
        .update(locationMoveLines)
        .set({ transferId: transfer.id, updatedAt: sql`now()` })
        .where(
          inArray(
            locationMoveLines.id,
            group.map((line) => line.id),
          ),
        );
      pushed.push({ transferId: transfer.id, lineIds: group.map((line) => line.id) });
    }
    await tx
      .update(locationMoves)
      .set({ status: 'POSTED', postedAt: sql`now()`, updatedAt: sql`now()` })
      .where(eq(locationMoves.id, header.id));
    await this.audit.record(tx, ctx, {
      action: 'POST',
      entity: 'location_moves',
      entityId: header.id,
      before: { status: 'SENT' },
      after: { status: 'POSTED', transfers: pushed },
    });
  }

  private mayConfirm(ctx: AuthContext, warehouseId: number): boolean {
    return ctx.permissions.has(TRANSFERS) && this.scope.canWriteWarehouse(ctx, warehouseId);
  }

  /** A move not posted by any holder of the right, a posted one by who may write all of it. */
  private mayCancel(
    ctx: AuthContext,
    status: LocationMoveStatus,
    warehouseIds: readonly number[],
  ): boolean {
    if (status === 'CANCELLED' || !ctx.permissions.has(TRANSFERS)) return false;
    return status !== 'POSTED' || warehouseIds.every((id) => this.scope.canWriteWarehouse(ctx, id));
  }

  private assertMayConfirm(ctx: AuthContext, warehouseId: number): void {
    this.scope.assertCanWriteWarehouse(ctx, warehouseId);
  }

  /** Checks a line and answers its quantity in base units. */
  private async checkLine(tx: Tx, line: LocationMoveLineInput): Promise<Decimal> {
    if (line.sourceWarehouseId === line.destWarehouseId) {
      throw invalid('destWarehouseId', 'different', 'the destination differs from the source');
    }
    for (const warehouseId of [line.sourceWarehouseId, line.destWarehouseId]) {
      const warehouse = await this.org.getWarehouse(warehouseId, tx);
      if (!MOVE_KINDS.some((kind) => kind === warehouse.kind)) {
        throw new AppError(
          'WAREHOUSE_KIND_NOT_ALLOWED',
          `no moves with a ${warehouse.kind} warehouse`,
          { kind: warehouse.kind },
        );
      }
    }
    const unit = (await this.units.baseUnits([line.productId], tx)).get(line.productId);
    if (!unit) throw notFound('product', line.productId);
    const converted = await this.units.toBase(unit.unitId, line.qty, tx);
    await this.locations.assertMayReceive(tx, line.destWarehouseId, [line.productId]);
    return converted.qtyBase;
  }

  private async insertLine(tx: Tx, moveId: number, line: LocationMoveLineInput): Promise<void> {
    const qtyBase = await this.checkLine(tx, line);
    await tx
      .insert(locationMoveLines)
      .values({
        moveId,
        productId: line.productId,
        sourceWarehouseId: line.sourceWarehouseId,
        destWarehouseId: line.destWarehouseId,
        qtyBase,
      })
      .catch(duplicateLine);
  }

  private async lock(tx: Tx, id: number): Promise<MoveRow> {
    const [header] = await tx
      .select()
      .from(locationMoves)
      .where(eq(locationMoves.id, id))
      .for('update');
    if (!header) throw notFound('location move', id);
    return header;
  }

  private async lineById(tx: Tx, lineId: number): Promise<LineRow> {
    const [line] = await tx
      .select()
      .from(locationMoveLines)
      .where(eq(locationMoveLines.id, lineId));
    if (!line) throw notFound('location move line', lineId);
    return line;
  }

  private linesOf(tx: Tx, id: number): Promise<LineRow[]> {
    return tx
      .select()
      .from(locationMoveLines)
      .where(eq(locationMoveLines.moveId, id))
      .orderBy(locationMoveLines.id);
  }

  private signoffsOf(tx: Tx, id: number): Promise<SignoffRow[]> {
    return tx
      .select()
      .from(locationMoveSignoffs)
      .where(eq(locationMoveSignoffs.moveId, id))
      .orderBy(locationMoveSignoffs.id);
  }

  private async touch(tx: Tx, id: number): Promise<void> {
    await tx
      .update(locationMoves)
      .set({ updatedAt: sql`now()` })
      .where(and(eq(locationMoves.id, id)));
  }

  private async userNames(
    executor: Db | Tx,
    ids: readonly (number | null)[],
  ): Promise<Map<number, string>> {
    const wanted = [...new Set(ids.filter((id): id is number => id !== null))];
    if (wanted.length === 0) return new Map();
    const result = await executor.execute<{ id: string; full_name: string }>(sql`
      SELECT id, full_name FROM users WHERE id = ANY(${`{${wanted.join(',')}}`}::bigint[])`);
    return new Map(result.rows.map((row) => [Number.parseInt(row.id, 10), row.full_name]));
  }
}

/** Every location the lines touch, once. */
function warehousesOf(lines: readonly LineRow[]): number[] {
  return [...new Set(lines.flatMap((line) => [line.sourceWarehouseId, line.destWarehouseId]))];
}

/** The locations that must confirm a move's lines, sources first. */
function signoffsOf(lines: readonly LineRow[]): { warehouseId: number; side: LocationMoveSide }[] {
  const sources = [...new Set(lines.map((line) => line.sourceWarehouseId))];
  const dests = [...new Set(lines.map((line) => line.destWarehouseId))];
  return [
    ...sources.map((warehouseId) => ({ warehouseId, side: 'SOURCE' as const })),
    ...dests.map((warehouseId) => ({ warehouseId, side: 'DEST' as const })),
  ];
}

function progressOf(signoffs: readonly { side: LocationMoveSide; confirmedAt: Date | null }[]): {
  sources: { confirmed: number; total: number };
  dests: { confirmed: number; total: number };
} {
  const count = (side: LocationMoveSide) => {
    const rows = signoffs.filter((row) => row.side === side);
    return {
      confirmed: rows.filter((row) => row.confirmedAt !== null).length,
      total: rows.length,
    };
  };
  return { sources: count('SOURCE'), dests: count('DEST') };
}

function stageOf(
  status: LocationMoveStatus,
  progress: ReturnType<typeof progressOf>,
): LocationMoveStage {
  if (status !== 'SENT') return status;
  const { sources, dests } = progress;
  if (sources.confirmed === 0 && dests.confirmed === 0) return 'SENT';
  return sources.confirmed < sources.total ? 'SOURCES' : 'DESTS';
}

function assertDraft(header: MoveRow): void {
  if (header.status !== 'DRAFT') throw stateError(header);
}

function stateError(header: MoveRow): AppError {
  return new AppError('DOC_STATE_INVALID', `location move ${header.id} is ${header.status}`, {
    status: header.status,
  });
}

/** The same product on the same route twice is one line. */
function duplicateLine(error: unknown): never {
  const code =
    (error as { code?: string; cause?: { code?: string } }).code ??
    (error as { cause?: { code?: string } }).cause?.code;
  if (code === '23505') {
    throw new AppError('DUPLICATE_VALUE', 'the product is already on that route', {
      field: 'productId',
    });
  }
  throw error;
}
