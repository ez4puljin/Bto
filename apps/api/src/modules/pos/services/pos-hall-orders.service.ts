import { Inject, Injectable, Logger } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { ORDER_LIMITS } from '@tugeel/shared/sales';
import { businessDate, businessDateTime } from '@tugeel/shared/time';
import { asc, eq } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError } from '../../../common/errors/app-error';
import { CatalogService } from '../../catalog';
import { systemActor } from '../../identity';
import { ProductLocationsService, StockQueryService } from '../../inventory';
import {
  HALL_MIN_LABEL,
  SalesAccessService,
  SalesOrdersService,
  SalesPipelinesService,
} from '../../sales';
import { posConversionLocations } from '../schema';

/** ADR-0330: the hours (Ulaanbaatar) the hourly check orders in; outside them it does nothing. */
export const HALL_MIN_FIRST_HOUR = 9;
export const HALL_MIN_LAST_HOUR = 21;

/** What one hall's check did. */
export interface HallMinResult {
  warehouseId: number;
  /** Products at or below their minimum here. */
  low: number;
  /** Of them, already asked for by an open order of the hall (left out: never twice). */
  alreadyOrdered: number;
  /** Of them, with nothing free in their home warehouse (procurement's minimum orders them). */
  nothingFree: number;
  /** Of them, not on sale (inactive or not sale-ready). */
  notSellable: number;
  /** The orders made (one per 200 lines), with their numbers. */
  orders: { id: number; number: string | null; lines: number }[];
  /** A refusal of the order (its problem code), e.g. a product without a price. */
  error: string | null;
}

const ZERO = new Decimal(0);

/**
 * A hall's order from its minimums (ADR-0330). For each STORE warehouse whose conversion settings
 * (ADR-0309: the transfer pipeline, its landing stage and the board card's customer) have
 * «Автомат захиалга» on: the products whose minimum is set here and whose available stock here
 * (sellable less reserved) is at or below it, not already asked for by an open order of the hall,
 * on sale and with something free in their home warehouse, go on one automatic order (more than
 * 200: several). Each asks for the maximum set here, else twice the minimum, less what is
 * available, rounded up to a whole base unit, at least 1 and never more than the home has free.
 * Sales' own create path does the rest: the order is marked HALL_MIN, and the hall's other open
 * orders are checked once more inside its transaction (never twice), so a seller's order made
 * meanwhile wins.
 */
@Injectable()
export class PosHallOrdersService {
  private readonly logger = new Logger(PosHallOrdersService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly catalog: CatalogService,
    private readonly locations: ProductLocationsService,
    private readonly stock: StockQueryService,
    private readonly access: SalesAccessService,
    private readonly pipelines: SalesPipelinesService,
    private readonly orders: SalesOrdersService,
  ) {}

  /** The hourly job: every hall switched on, inside the opening hours only. */
  async runScheduled(now: Date = new Date()): Promise<HallMinResult[]> {
    const hour = Number.parseInt(businessDateTime(now).slice(11, 13), 10);
    if (hour < HALL_MIN_FIRST_HOUR || hour > HALL_MIN_LAST_HOUR) return [];
    return this.runAll();
  }

  /** «Одоо шалгах»: every hall switched on, now. */
  async runAll(): Promise<HallMinResult[]> {
    const halls = await this.db
      .select()
      .from(posConversionLocations)
      .where(eq(posConversionLocations.autoMin, true))
      .orderBy(asc(posConversionLocations.warehouseId));
    const results: HallMinResult[] = [];
    for (const hall of halls) {
      try {
        results.push(await this.runHall(hall));
      } catch (error) {
        const code = error instanceof AppError ? error.code : 'INTERNAL';
        this.logger.warn(`hall ${hall.warehouseId}: the automatic order failed (${code})`);
        results.push({
          warehouseId: hall.warehouseId,
          low: 0,
          alreadyOrdered: 0,
          nothingFree: 0,
          notSellable: 0,
          orders: [],
          error: code,
        });
      }
    }
    return results;
  }

  private async runHall(hall: typeof posConversionLocations.$inferSelect): Promise<HallMinResult> {
    const result: HallMinResult = {
      warehouseId: hall.warehouseId,
      low: 0,
      alreadyOrdered: 0,
      nothingFree: 0,
      notSellable: 0,
      orders: [],
      error: null,
    };
    const levels = await this.locations.minLevelsIn(hall.warehouseId);
    if (levels.length === 0) return result;
    const ids = levels.map((level) => level.productId);
    const balances = await this.stock.balancesOf(ids);
    const availableAt = (productId: number, warehouseId: number): Decimal =>
      (balances.get(productId) ?? [])
        .filter((balance) => balance.warehouseId === warehouseId)
        .reduce((sum, balance) => sum.plus(balance.available), ZERO);
    const low = levels.filter((level) =>
      availableAt(level.productId, hall.warehouseId).lte(level.minQty),
    );
    result.low = low.length;
    if (low.length === 0) return result;

    const asked = await this.orders.openHallDemand(
      hall.warehouseId,
      low.map((level) => level.productId),
    );
    const homes = await this.locations.homeOf(low.map((level) => level.productId));
    const products = new Map(
      (await this.catalog.getMany(low.map((level) => level.productId))).map((p) => [p.id, p]),
    );
    const lines: { productUnitId: number; qty: Decimal }[] = [];
    for (const level of low) {
      if (asked.has(level.productId)) {
        result.alreadyOrdered += 1;
        continue;
      }
      const product = products.get(level.productId);
      if (!product || product.status !== 'ACTIVE' || product.saleReadyAt === null) {
        result.notSellable += 1;
        continue;
      }
      const home = homes.get(level.productId);
      const free = home === undefined ? ZERO : availableAt(level.productId, home);
      if (!free.gt(0)) {
        result.nothingFree += 1;
        continue;
      }
      const target =
        level.maxQty !== null && level.maxQty.gt(level.minQty)
          ? level.maxQty
          : level.minQty.times(2);
      const wanted = Decimal.max(
        target.minus(availableAt(level.productId, hall.warehouseId)).ceil(),
        new Decimal(1),
      );
      lines.push({ productUnitId: product.baseUnit.id, qty: Decimal.min(wanted, free) });
    }
    for (let at = 0; at < lines.length; at += ORDER_LIMITS.maxLines) {
      const made = await this.place(hall, lines.slice(at, at + ORDER_LIMITS.maxLines));
      if (made) result.orders.push(made);
    }
    return result;
  }

  /** One automatic order on the hall's pipeline and stage; null when nothing was left to ask. */
  private async place(
    hall: typeof posConversionLocations.$inferSelect,
    lines: readonly { productUnitId: number; qty: Decimal }[],
  ): Promise<{ id: number; number: string | null; lines: number } | null> {
    const actor = systemActor(HALL_MIN_LABEL);
    try {
      const id = await inTransaction(this.db, async (tx) => {
        const pipelineId = await this.pipelines.lockStage(tx, hall.stageId);
        const access = await this.access.load(actor, tx);
        const confirm = access.stage(hall.stageId)?.stage.action === 'CONFIRM';
        const placement = { pipelineId, stageId: hall.stageId };
        const orderId = await this.orders.createInTx(
          tx,
          actor,
          {
            customerId: hall.customerId,
            ...placement,
            fulfilment: 'PICKUP',
            deliveryDate: businessDate(),
            addressId: null,
            contactName: null,
            contactPhone: null,
            paymentMethod: 'CASH',
            note: null,
            lines,
          },
          {
            channel: 'ADMIN',
            placement: () => Promise.resolve(placement),
            numberLater: confirm,
            autoReason: 'HALL_MIN',
          },
        );
        if (confirm) await this.orders.submitDraftInTx(tx, actor, orderId);
        return orderId;
      });
      const number = await this.orders.numberOf(this.db, id);
      return { id, number, lines: lines.length };
    } catch (error) {
      if (error instanceof AppError && error.code === 'HALL_NOTHING_TO_ORDER') return null;
      throw error;
    }
  }
}
