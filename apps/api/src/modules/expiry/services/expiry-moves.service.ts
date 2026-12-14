import { Inject, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Decimal } from '@tugeel/shared/money';
import { asc, eq, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { CatalogService } from '../../catalog';
import { AuditService, type AuthContext } from '../../identity';
import { EXPIRY_HALL_MOVES, type ExpiryHallMoves, type ExpiryHallOrderState } from '../ports';
import { expiryItemMoves, expiryItems, expiryMarkdownBalances, expiryMarkdowns } from '../schema';

const ZERO = new Decimal(0);

export interface ExpiryMoveView {
  id: number;
  hallWarehouseId: number;
  hallName: string;
  qty: Decimal;
  state: ExpiryHallOrderState['state'];
  movedQty: Decimal | null;
  orderId: number;
  orderNumber: string | null;
  transfers: { id: number; number: string }[];
  createdAt: Date;
  createdByName: string;
}

/** Where a record's goods are (ADR-0358 #3), read from its counts, its moves and its sales. */
export interface ExpiryPlacesView {
  /** Entered for the warehouse, less moved to the hall and sold wholesale. */
  warehouseLeft: Decimal;
  /** Entered for the hall, plus moved in, less sold at the till. */
  hallLeft: Decimal;
  moved: Decimal;
  /** Asked for by moves not yet transferred. */
  waiting: Decimal;
  soldRetail: Decimal;
  soldWholesale: Decimal;
  /** What a new move may ask for: the warehouse's remainder less what is already on its way. */
  movable: Decimal;
  /** «Заал дууссан. Агуулахаас шилжүүлэх үү?»: the hall has none, the warehouse has, nothing on the way. */
  hallEmpty: boolean;
  halls: { warehouseId: number; name: string }[];
  moves: ExpiryMoveView[];
}

/**
 * Warehouse-to-hall moves of an expiry record (ADR-0358 #3). A move places one order on the hall's
 * transfer pipeline (through the sales port) and keeps a row naming it; the move is done when the
 * order's transfer is made, at the picked quantity, and gone when the order is cancelled. A move
 * never changes the record's counts, its markdowns, their loss or their people.
 */
@Injectable()
export class ExpiryMovesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly moduleRef: ModuleRef,
    private readonly catalog: CatalogService,
    private readonly audit: AuditService,
  ) {}

  private port(): ExpiryHallMoves {
    return this.moduleRef.get<ExpiryHallMoves>(EXPIRY_HALL_MOVES, { strict: false });
  }

  /** The record's places and moves. */
  async places(id: number, executor: Db | Tx = this.db): Promise<ExpiryPlacesView> {
    const [item] = await executor.select().from(expiryItems).where(eq(expiryItems.id, id));
    if (!item) throw notFound('expiry item', id);
    const rows = await executor
      .select()
      .from(expiryItemMoves)
      .where(eq(expiryItemMoves.itemId, id))
      .orderBy(asc(expiryItemMoves.id));
    const port = this.port();
    const halls = await port.halls(executor);
    const states = await port.states(
      executor,
      rows.map((row) => ({ orderId: row.orderId, productId: item.productId })),
    );
    const sold = await executor
      .select({
        channel: expiryMarkdowns.channel,
        qty: sql<string>`coalesce(sum(${expiryMarkdownBalances.qtySold}), 0)`,
      })
      .from(expiryMarkdownBalances)
      .innerJoin(expiryMarkdowns, eq(expiryMarkdowns.id, expiryMarkdownBalances.markdownId))
      .where(eq(expiryMarkdowns.itemId, id))
      .groupBy(expiryMarkdowns.channel);
    const soldOf = (channel: 'RETAIL' | 'WHOLESALE'): Decimal =>
      new Decimal(sold.find((row) => row.channel === channel)?.qty ?? 0);
    const hallNames = new Map(halls.map((hall) => [hall.warehouseId, hall.name]));
    const moves: ExpiryMoveView[] = rows.map((row) => {
      const state = states.get(row.orderId);
      return {
        id: row.id,
        hallWarehouseId: row.hallWarehouseId,
        hallName: hallNames.get(row.hallWarehouseId) ?? String(row.hallWarehouseId),
        qty: row.qtyBase,
        state: state?.state ?? 'WAITING',
        movedQty: state?.movedQty ?? null,
        orderId: row.orderId,
        orderNumber: state?.number ?? row.orderNumber,
        transfers: state?.transfers ?? [],
        createdAt: row.createdAt,
        createdByName: row.createdByName,
      };
    });
    const moved = moves.reduce(
      (sum, move) => (move.state === 'MOVED' ? sum.plus(move.movedQty ?? ZERO) : sum),
      ZERO,
    );
    const waiting = moves.reduce(
      (sum, move) => (move.state === 'WAITING' ? sum.plus(move.qty) : sum),
      ZERO,
    );
    const soldRetail = soldOf('RETAIL');
    const soldWholesale = soldOf('WHOLESALE');
    const warehouseLeft = item.qtyWarehouse.minus(moved).minus(soldWholesale);
    const hallLeft = item.qtyFloor.plus(moved).minus(soldRetail);
    const movable = Decimal.max(warehouseLeft.minus(waiting), ZERO);
    return {
      warehouseLeft,
      hallLeft,
      moved,
      waiting,
      soldRetail,
      soldWholesale,
      movable,
      hallEmpty: item.status !== 'ARCHIVED' && !hallLeft.gt(0) && movable.gt(0) && waiting.isZero(),
      halls,
      moves,
    };
  }

  /**
   * «Заал руу шилжүүлэх»: `qty` base units, at most what the warehouse still has of the record and
   * is not already on its way, to the hall named (or the only hall). The order and the row are
   * written in one transaction; a refusal of the order (a hall order being picked, too little free
   * at home) leaves nothing behind.
   */
  async move(
    ctx: AuthContext,
    id: number,
    input: { qty: string; hallWarehouseId?: number | null },
  ): Promise<ExpiryPlacesView> {
    const qty = new Decimal(input.qty);
    if (!qty.gt(0)) throw invalid('qty', 'positive', 'a move asks for a positive quantity');
    await inTransaction(this.db, async (tx) => {
      const [item] = await tx
        .select()
        .from(expiryItems)
        .where(eq(expiryItems.id, id))
        .for('update');
      if (!item) throw notFound('expiry item', id);
      if (item.status === 'ARCHIVED') {
        throw new AppError('EXPIRY_ITEM_ARCHIVED', `record ${id} is archived`);
      }
      const product = await this.catalog.get(item.productId, tx);
      if (!product.units.find((unit) => unit.isBase)?.fractional && !qty.isInteger()) {
        throw invalid('qty', 'whole', 'qty must be whole: the base unit is not fractional');
      }
      const places = await this.places(id, tx);
      if (qty.gt(places.movable)) {
        throw new AppError('EXPIRY_MOVE_TOO_MUCH', 'more than the warehouse still has', {
          available: places.movable.toFixed(),
        });
      }
      const hallId =
        input.hallWarehouseId ??
        (places.halls.length === 1 ? (places.halls[0]?.warehouseId ?? null) : null);
      if (hallId === null || !places.halls.some((hall) => hall.warehouseId === hallId)) {
        throw new AppError('EXPIRY_MOVE_HALL', 'choose the hall to move to', {
          halls: places.halls.length,
        });
      }
      const order = await this.port().orderInTx(tx, ctx, {
        hallWarehouseId: hallId,
        productId: item.productId,
        qtyBase: qty,
        note: `Хугацааны хяналт #${id}`,
      });
      const [row] = await tx
        .insert(expiryItemMoves)
        .values({
          itemId: id,
          hallWarehouseId: hallId,
          qtyBase: qty,
          orderId: order.orderId,
          orderNumber: order.number,
          createdBy: ctx.userId,
          createdByName: ctx.fullName,
        })
        .returning();
      if (!row) throw new Error('expiry move insert returned nothing');
      await this.audit.record(tx, ctx, {
        action: 'MOVE',
        entity: 'expiry_items',
        entityId: id,
        after: { moveId: row.id, qty: qty.toFixed(), hallWarehouseId: hallId, order: order.number },
      });
    });
    return this.places(id);
  }
}
