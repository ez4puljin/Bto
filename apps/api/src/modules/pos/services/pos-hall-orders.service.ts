import { Inject, Injectable, Logger } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import type { AutoOrderReason } from '@tugeel/shared/sales';
import { businessDate, businessDateTime } from '@tugeel/shared/time';
import { asc, eq, or } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError } from '../../../common/errors/app-error';
import { CatalogService } from '../../catalog';
import { type Actor, systemActor } from '../../identity';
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

/** Lines of one order the system makes by itself: a size a picker finishes; more goes in the next. */
const ORDER_LINES = 300;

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
  /**
   * ADR-0361 (when the hall's «Тасарсан бараа» switch is on): products without a minimum here that
   * the hall's tills sold within its window and that have nothing available here now.
   */
  soldOut: number;
  /** Of them, already asked for by an open order of the hall (left out: never twice). */
  soldOutAlreadyOrdered: number;
  /** Of them, with nothing free in their home warehouse. */
  soldOutNothingFree: number;
  /** Of them, not on sale (inactive or not sale-ready). */
  soldOutNotSellable: number;
  /** The orders made (one per 200 lines), with their numbers and why they were made. */
  orders: HallAutoOrder[];
  /** A refusal of the order (its problem code), e.g. a product without a price. */
  error: string | null;
}

/** One automatic order a hall's check made. */
export interface HallAutoOrder {
  id: number;
  number: string | null;
  lines: number;
  reason: AutoOrderReason;
}

type Hall = typeof posConversionLocations.$inferSelect;
type Line = { productUnitId: number; qty: Decimal };

const ZERO = new Decimal(0);
const ONE = new Decimal(1);

const emptyResult = (warehouseId: number): HallMinResult => ({
  warehouseId,
  low: 0,
  alreadyOrdered: 0,
  nothingFree: 0,
  notSellable: 0,
  soldOut: 0,
  soldOutAlreadyOrdered: 0,
  soldOutNothingFree: 0,
  soldOutNotSellable: 0,
  orders: [],
  error: null,
});

/** What «Захиалга үүсгэх» on «Тасарсан бараа» did (owner 2026-12-11). */
export interface StockOutOrderResult {
  /** The orders made (one per 200 lines), with their numbers. */
  orders: { id: number; number: string | null; lines: number }[];
  /** Products an open order of the hall already asks for (left out: never twice). */
  alreadyOrdered: number;
  /** Products with nothing free in their home warehouse (procurement orders them). */
  nothingFree: number;
  /** Products not on sale (inactive or not sale-ready). */
  notSellable: number;
}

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
 *
 * ADR-0361: a hall with «Тасарсан бараа» on also orders what ran out without a minimum: the products
 * with no minimum here that the hall's tills sold within its window (30 days unless set) and that
 * have nothing available here now. Each asks for the maximum set here less what is available, else
 * what the hall last received of it, else 1, rounded up, never more than the home has free; the
 * order is marked HALL_STOCK_OUT. The minimums go first, so nothing is asked for twice.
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
      .where(
        or(eq(posConversionLocations.autoMin, true), eq(posConversionLocations.autoStockOut, true)),
      )
      .orderBy(asc(posConversionLocations.warehouseId));
    const results: HallMinResult[] = [];
    for (const hall of halls) {
      const result = emptyResult(hall.warehouseId);
      // Each step on its own: a refusal of the minimums' order still lets the stock-outs order.
      if (hall.autoMin) await this.guarded(hall, result, () => this.runMinimums(hall, result));
      if (hall.autoStockOut) {
        await this.guarded(hall, result, () => this.runStockOuts(hall, result));
      }
      results.push(result);
    }
    return results;
  }

  private async guarded(hall: Hall, result: HallMinResult, step: () => Promise<void>) {
    try {
      await step();
    } catch (error) {
      const code = error instanceof AppError ? error.code : 'INTERNAL';
      this.logger.warn(`hall ${hall.warehouseId}: the automatic order failed (${code})`);
      result.error ??= code;
    }
  }

  /**
   * «Захиалга үүсгэх» on «Тасарсан бараа» (owner 2026-12-11: «Захиалга хийгээгүйг шууд check хийгээд
   * автоматаар захиалга хийдэг болгох»): the ticked products of one hall go on one order on the
   * hall's transfer pipeline and stage (its «Хөрвүүлэлт → Тохиргоо»), made by the person, each at
   * most what the home warehouse has free. A product an open order of the hall already asks for, not
   * on sale or with nothing free at home is left out and counted. As a person's order it takes the
   * product off an automatic order not yet picked (ADR-0330), so nothing is asked for twice.
   */
  async orderStockOuts(
    actor: Actor,
    warehouseId: number,
    wanted: readonly { productId: number; qty: Decimal }[],
  ): Promise<StockOutOrderResult> {
    const [hall] = await this.db
      .select()
      .from(posConversionLocations)
      .where(eq(posConversionLocations.warehouseId, warehouseId));
    if (!hall) {
      throw new AppError('CONVERSION_LOCATION_MISSING', 'the hall has no conversion settings', {
        warehouseId,
      });
    }
    const result: StockOutOrderResult = {
      orders: [],
      alreadyOrdered: 0,
      nothingFree: 0,
      notSellable: 0,
    };
    const ids = [...new Set(wanted.map((line) => line.productId))];
    if (ids.length === 0) return result;
    const asked = await this.orders.openHallDemand(warehouseId, ids);
    const homes = await this.homesElsewhere(warehouseId, ids);
    const balances = await this.stock.balancesOf(ids);
    const products = new Map((await this.catalog.getMany(ids)).map((p) => [p.id, p]));
    const seen = new Set<number>();
    const lines: { productUnitId: number; qty: Decimal }[] = [];
    for (const line of wanted) {
      if (seen.has(line.productId)) continue;
      seen.add(line.productId);
      if (asked.has(line.productId)) {
        result.alreadyOrdered += 1;
        continue;
      }
      const product = products.get(line.productId);
      if (!product || product.status !== 'ACTIVE' || product.saleReadyAt === null) {
        result.notSellable += 1;
        continue;
      }
      const home = homes.get(line.productId);
      const free =
        home === undefined
          ? ZERO
          : (balances.get(line.productId) ?? [])
              .filter((balance) => balance.warehouseId === home)
              .reduce((sum, balance) => sum.plus(balance.available), ZERO);
      if (!free.gt(0)) {
        result.nothingFree += 1;
        continue;
      }
      lines.push({ productUnitId: product.baseUnit.id, qty: Decimal.min(line.qty, free) });
    }
    for (let at = 0; at < lines.length; at += ORDER_LINES) {
      const made = await this.place(hall, lines.slice(at, at + ORDER_LINES), actor);
      if (made) result.orders.push({ id: made.id, number: made.number, lines: made.lines });
    }
    return result;
  }

  /**
   * The home each product can be ordered from: one that lives in this very hall (ADR-0401) has no
   * warehouse to send it, so it is left out as if it had none.
   */
  private async homesElsewhere(
    hallId: number,
    productIds: readonly number[],
    executor?: Db | Tx,
  ): Promise<Map<number, number>> {
    const homes = await this.locations.homeOf(productIds, executor);
    return new Map([...homes].filter(([, home]) => home !== hallId));
  }

  /** ADR-0330: the products at or below their minimum here. */
  private async runMinimums(hall: Hall, result: HallMinResult): Promise<void> {
    const levels = await this.locations.minLevelsIn(hall.warehouseId);
    if (levels.length === 0) return;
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
    if (low.length === 0) return;

    const asked = await this.orders.openHallDemand(
      hall.warehouseId,
      low.map((level) => level.productId),
    );
    const homes = await this.homesElsewhere(
      hall.warehouseId,
      low.map((level) => level.productId),
    );
    const products = new Map(
      (await this.catalog.getMany(low.map((level) => level.productId))).map((p) => [p.id, p]),
    );
    const lines: Line[] = [];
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
        ONE,
      );
      lines.push({ productUnitId: product.baseUnit.id, qty: Decimal.min(wanted, free) });
    }
    await this.placeAll(hall, lines, 'HALL_MIN', result);
  }

  /**
   * ADR-0361: the products without a minimum here that the hall's tills sold within its window and
   * that have nothing available here now.
   */
  private async runStockOuts(hall: Hall, result: HallMinResult): Promise<void> {
    const sold = await this.stock.productIdsSoldIn(hall.warehouseId, hall.stockOutDays);
    if (sold.length === 0) return;
    // A product with a minimum here is the minimums' own (ADR-0330), switched on or not.
    const levels = await this.locations.levelsOf(hall.warehouseId, sold);
    const unset = sold.filter((id) => !(levels.get(id)?.minQty?.gt(0) ?? false));
    if (unset.length === 0) return;
    const balances = await this.stock.balancesOf(unset);
    const availableAt = (productId: number, warehouseId: number): Decimal =>
      (balances.get(productId) ?? [])
        .filter((balance) => balance.warehouseId === warehouseId)
        .reduce((sum, balance) => sum.plus(balance.available), ZERO);
    const out = unset.filter((id) => !availableAt(id, hall.warehouseId).gt(0));
    result.soldOut = out.length;
    if (out.length === 0) return;

    const asked = await this.orders.openHallDemand(hall.warehouseId, out);
    const homes = await this.homesElsewhere(hall.warehouseId, out);
    const products = new Map((await this.catalog.getMany(out)).map((p) => [p.id, p]));
    const lastIn = await this.stock.lastInQtyIn(hall.warehouseId, out);
    const lines: Line[] = [];
    for (const productId of out) {
      if (asked.has(productId)) {
        result.soldOutAlreadyOrdered += 1;
        continue;
      }
      const product = products.get(productId);
      if (!product || product.status !== 'ACTIVE' || product.saleReadyAt === null) {
        result.soldOutNotSellable += 1;
        continue;
      }
      const home = homes.get(productId);
      const free = home === undefined ? ZERO : availableAt(productId, home);
      if (!free.gt(0)) {
        result.soldOutNothingFree += 1;
        continue;
      }
      const maxQty = levels.get(productId)?.maxQty ?? null;
      const target =
        maxQty !== null && maxQty.gt(0)
          ? maxQty.minus(availableAt(productId, hall.warehouseId))
          : (lastIn.get(productId) ?? ONE);
      const wanted = Decimal.max(target.ceil(), ONE);
      lines.push({ productUnitId: product.baseUnit.id, qty: Decimal.min(wanted, free) });
    }
    await this.placeAll(hall, lines, 'HALL_STOCK_OUT', result);
  }

  /** The hourly check's orders of one step, `ORDER_LINES` each. */
  private async placeAll(
    hall: Hall,
    lines: readonly Line[],
    reason: AutoOrderReason,
    result: HallMinResult,
  ): Promise<void> {
    for (let at = 0; at < lines.length; at += ORDER_LINES) {
      const made = await this.place(hall, lines.slice(at, at + ORDER_LINES), reason);
      if (made) result.orders.push({ ...made, reason });
    }
  }

  /** ADR-0358 #3: the halls an order can go to, each with its transfer pipeline set (ADR-0309). */
  async hallIds(executor: Db | Tx = this.db): Promise<number[]> {
    const rows = await executor
      .select({ warehouseId: posConversionLocations.warehouseId })
      .from(posConversionLocations)
      .orderBy(asc(posConversionLocations.warehouseId));
    return rows.map((row) => row.warehouseId);
  }

  /**
   * ADR-0358 #3, «Заал руу шилжүүлэх» on an expiry record: one order of `qty` base units of the
   * product on the hall's transfer pipeline and stage, made by the person inside the caller's
   * transaction (the record's move is written in the same one). As a person's order it takes the
   * product off an automatic order not yet picked and is refused (409 `HALL_ALREADY_ORDERED`, with
   * that order's number) while one is being picked (ADR-0330). Another person's open order of the
   * product stays as it is: each move keeps its own order, so what it delivered is its own.
   */
  async orderExpiryMoveInTx(
    tx: Tx,
    actor: Actor,
    warehouseId: number,
    productId: number,
    qty: Decimal,
    note: string,
  ): Promise<{ id: number; number: string | null }> {
    const [hall] = await tx
      .select()
      .from(posConversionLocations)
      .where(eq(posConversionLocations.warehouseId, warehouseId));
    if (!hall) {
      throw new AppError('CONVERSION_LOCATION_MISSING', 'the hall has no conversion settings', {
        warehouseId,
      });
    }
    const [product] = await this.catalog.getMany([productId], tx);
    if (!product || product.status !== 'ACTIVE' || product.saleReadyAt === null) {
      throw new AppError('EXPIRY_MOVE_NOT_SELLABLE', 'the product is not on sale', { productId });
    }
    const home = (await this.homesElsewhere(warehouseId, [productId], tx)).get(productId);
    const free =
      home === undefined
        ? ZERO
        : ((await this.stock.balancesOf([productId])).get(productId) ?? [])
            .filter((balance) => balance.warehouseId === home)
            .reduce((sum, balance) => sum.plus(balance.available), ZERO);
    if (free.lt(qty)) {
      throw new AppError('EXPIRY_MOVE_NOT_FREE', 'the home warehouse has less free', {
        free: free.toFixed(),
      });
    }
    const id = await this.placeInTx(
      tx,
      hall,
      [{ productUnitId: product.baseUnit.id, qty }],
      actor,
      note,
    );
    return { id, number: await this.orders.numberOf(tx, id) };
  }

  /** One automatic order on the hall's pipeline and stage; null when nothing was left to ask. */
  private async place(
    hall: Hall,
    lines: readonly Line[],
    /** A person's order (no automatic reason), or the hourly check's own with its reason. */
    by: Actor | AutoOrderReason,
  ): Promise<{ id: number; number: string | null; lines: number } | null> {
    try {
      const id = await inTransaction(this.db, (tx) => this.placeInTx(tx, hall, lines, by, null));
      const number = await this.orders.numberOf(this.db, id);
      return { id, number, lines: lines.length };
    } catch (error) {
      if (error instanceof AppError && error.code === 'HALL_NOTHING_TO_ORDER') return null;
      throw error;
    }
  }

  /** The order itself, inside the caller's transaction; answers its id. */
  private async placeInTx(
    tx: Tx,
    hall: Hall,
    lines: readonly Line[],
    by: Actor | AutoOrderReason,
    note: string | null,
  ): Promise<number> {
    const system = systemActor(HALL_MIN_LABEL);
    const reason = typeof by === 'string' ? by : null;
    const actor = typeof by === 'string' ? system : by;
    const pipelineId = await this.pipelines.lockStage(tx, hall.stageId);
    // The stage's action decides the submit, whoever orders (as the hourly check sees it).
    const access = await this.access.load(system, tx);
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
        note,
        lines,
      },
      {
        channel: 'ADMIN',
        placement: () => Promise.resolve(placement),
        numberLater: confirm,
        ...(reason ? { autoReason: reason } : {}),
      },
    );
    if (confirm) await this.orders.submitDraftInTx(tx, actor, orderId);
    return orderId;
  }
}
