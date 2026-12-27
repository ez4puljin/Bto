import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Decimal } from '@tugeel/shared/money';
import { businessDate } from '@tugeel/shared/time';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import type { AuthContext } from '../../identity';
import { PosCashiersService, PosTillsService, type Till } from '../../pos';
import { labelEscPos } from '../label/escpos';
import { type LabelFace, renderLabel } from '../label/label-render';
import { PrintError } from '../printing.errors';
import { PRINT_LIMITS, type PrintWidth } from '../printing.rules';
import { priceLabelPrints } from '../schema';
import { testSlip } from '../slip/pick-slip';
import { renderSlip } from '../slip/slip-render';
import { type PrintJobView, PrintJobsService } from './print-jobs.service';
import { type PrintStation, PrintStationsService } from './print-stations.service';
import { type LabelItem, TillPricesService } from './till-prices.service';

/**
 * Rights whose holder prints labels for every active till: the right over the store's tills (owner
 * 2026-11-20) and the right to print price labels itself, every seller's (owner 2026-12-12).
 */
const EVERY_TILL = ['pos.manage', 'pricing.labels.print'] as const;

/** A till a staff member prints labels for. */
export interface LabelTill {
  id: number;
  code: string;
  name: string;
  storeName: string;
  warehouseId: number;
  categoryIds: number[];
}

export interface LabelOrder {
  tillId: number;
  items: readonly { productId: number; copies: number }[];
}

/**
 * Price labels from the staff app (ADR-0226 #1, #3): who may print (a staff member a till names
 * as its cashier, or the holder of `pos.manage` at any active till), the till's products at the
 * till's prices, and the labels as ESC/POS bytes — returned to the phone for its Bluetooth
 * printer, or queued for a print station.
 */
@Injectable()
export class PriceLabelsService {
  private readonly logger = new Logger(PriceLabelsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly tills: PosTillsService,
    private readonly cashiers: PosCashiersService,
    private readonly prices: TillPricesService,
    private readonly stations: PrintStationsService,
    private readonly jobs: PrintJobsService,
  ) {}

  /**
   * The caller's tills: active tills that name them as a cashier, in the till's own list
   * (ADR-0124) or in theirs (owner 2026-11-17), and that both lists admit; every active till for
   * the holder of `pos.manage`, the right over the store's tills (owner 2026-11-20), or of
   * `pricing.labels.print`, the right to print labels (owner 2026-12-12). None:
   * PRINT_NO_TILL.
   */
  async tillsOf(ctx: AuthContext): Promise<LabelTill[]> {
    const all = await this.tills.list();
    if (EVERY_TILL.some((code) => ctx.permissions.has(code))) {
      const active = all.filter((till) => till.status === 'ACTIVE');
      if (active.length === 0) {
        throw new PrintError('PRINT_NO_TILL', 'no active till');
      }
      return active.map(labelTill);
    }
    const own = (await this.cashiers.tillsByCashier()).get(ctx.userId) ?? [];
    const mine = all.filter((till) => {
      if (till.status !== 'ACTIVE') return false;
      const namedByTill = till.cashierUserIds.includes(ctx.userId);
      const namedByCashier = own.includes(till.id);
      const tillAdmits = till.cashierUserIds.length === 0 || namedByTill;
      const cashierAdmits = own.length === 0 || namedByCashier;
      return (namedByTill || namedByCashier) && tillAdmits && cashierAdmits;
    });
    if (mine.length === 0) {
      throw new PrintError('PRINT_NO_TILL', `user ${ctx.userId} works no till`);
    }
    return mine.map(labelTill);
  }

  async till(ctx: AuthContext, tillId: number): Promise<LabelTill> {
    const till = (await this.tillsOf(ctx)).find((candidate) => candidate.id === tillId);
    if (!till) {
      throw new PrintError('PRINT_TILL_NOT_YOURS', `till ${tillId} is not the caller's`, {
        tillId,
      });
    }
    return till;
  }

  async search(ctx: AuthContext, tillId: number, q: string): Promise<LabelItem[]> {
    const till = await this.till(ctx, tillId);
    return this.prices.search(till, q.trim());
  }

  async byCode(ctx: AuthContext, tillId: number, code: string): Promise<LabelItem> {
    const till = await this.till(ctx, tillId);
    const item = await this.prices.byCode(till, code.trim());
    if (!item) throw notFound(code);
    return item;
  }

  /**
   * The office's label sheet (owner 2026-12-12): these products at the till's prices today, the
   * same the till's «Үнэ шалгах» shows; `missing` are those the till does not sell or price.
   */
  async sheet(
    ctx: AuthContext,
    tillId: number,
    productIds: readonly number[],
  ): Promise<{ till: LabelTill; date: string; labels: LabelItem[]; missing: number[] }> {
    const till = await this.till(ctx, tillId);
    const ids = [...new Set(productIds)];
    const items = await this.prices.items(till, ids);
    const labels: LabelItem[] = [];
    const missing: number[] = [];
    for (const [index, id] of ids.entries()) {
      const item = items[index];
      if (item) labels.push(item);
      else missing.push(id);
    }
    return { till, date: businessDate(), labels, missing };
  }

  /**
   * These products at the supermarket's prices today, for «Маркетингийн зураг» (owner 2026-12-21):
   * the first active till's, as the owner keeps one markup on every till (2026-12-05); a product
   * the till does not sell or price is null. No till: every product null.
   */
  async storeItems(productIds: readonly number[]): Promise<(LabelItem | null)[]> {
    const active = (await this.tills.list())
      .filter((till) => till.status === 'ACTIVE')
      .sort((a, b) => a.id - b.id);
    const first = active[0];
    if (!first) return productIds.map(() => null);
    return this.prices.items(labelTill(first), productIds);
  }

  /** The labels' bytes for the phone's own printer; each label cut after. */
  async escPos(
    ctx: AuthContext,
    order: LabelOrder,
    widthDots: PrintWidth = 576,
  ): Promise<{ data: Buffer; labels: number }> {
    const till = await this.till(ctx, order.tillId);
    const { data, labels, printed } = await this.bytes(till, order, widthDots);
    // The phone prints these itself: handing them over is the print (ADR-0288 #2).
    await this.record(ctx, till, printed, null);
    return { data, labels };
  }

  /** Printers a staff member with a till (or `pos.manage`) may send labels to: every active one. */
  async stationsFor(ctx: AuthContext): Promise<PrintStation[]> {
    await this.tillsOf(ctx);
    return this.stations.list({ activeOnly: true });
  }

  /** Queues the labels on a station. */
  async print(
    ctx: AuthContext,
    order: LabelOrder & { stationId: number },
  ): Promise<{ job: PrintJobView; labels: number }> {
    const till = await this.till(ctx, order.tillId);
    const station = await this.stations.active(order.stationId);
    const { data, labels, printed } = await this.bytes(till, order, station.widthDots);
    const job = await this.jobs.create(ctx, { station, tillId: till.id, payload: data, labels });
    await this.record(ctx, till, printed, job.id);
    return { job, labels };
  }

  /**
   * One sample on a station, asked by the office («Туршиж хэвлэх») or by a bridge just installed: a
   * label, or on a warehouse's printer a slip that names its warehouses (ADR-0410).
   */
  async test(by: { userId: number }, stationId: number): Promise<PrintJobView> {
    const station = await this.stations.active(stationId);
    if (station.warehouses.length > 0) {
      const slip = await renderSlip(testSlip(station, new Date()), station.widthDots);
      return this.jobs.create(by, {
        station,
        tillId: null,
        payload: labelEscPos(slip),
        labels: 1,
      });
    }
    const face: LabelFace = {
      name: 'Туршилтын шошго — Bto',
      code: '000000',
      date: businessDate(),
      price: '12,345',
      bulkQty: '10',
      bulkPrice: '11,900',
    };
    const payload = labelEscPos(await renderLabel(face, station.widthDots));
    return this.jobs.create(by, { station, tillId: null, payload, labels: 1 });
  }

  /**
   * Notes which products' labels went to a printer (ADR-0288 #2); a station's rows count once
   * their job is DONE. A failure here never stops the print: it is logged.
   */
  private async record(
    ctx: AuthContext,
    till: LabelTill,
    printed: readonly PrintedLabel[],
    jobId: number | null,
  ): Promise<void> {
    if (printed.length === 0) return;
    try {
      await this.db.insert(priceLabelPrints).values(
        printed.map((label) => ({
          productId: label.productId,
          tillId: till.id,
          jobId,
          price: label.price,
          copies: label.copies,
          printedBy: ctx.userId,
        })),
      );
    } catch (error) {
      this.logger.error({ err: error, tillId: till.id, jobId }, 'label prints not recorded');
    }
  }

  private async bytes(
    till: LabelTill,
    order: LabelOrder,
    widthDots: PrintWidth,
  ): Promise<{ data: Buffer; labels: number; printed: PrintedLabel[] }> {
    const labels = order.items.reduce((sum, item) => sum + item.copies, 0);
    if (labels > PRINT_LIMITS.maxLabels) {
      throw new PrintError('PRINT_TOO_MANY_LABELS', `${labels} labels asked`, {
        count: labels,
        limit: PRINT_LIMITS.maxLabels,
      });
    }
    const items = await this.prices.items(
      till,
      order.items.map((item) => item.productId),
    );
    const date = businessDate();
    const parts: Buffer[] = [];
    const printed: PrintedLabel[] = [];
    for (const [index, item] of items.entries()) {
      const asked = order.items[index];
      if (!asked) continue;
      if (!item) throw notFound(String(asked.productId), asked.productId);
      const one = labelEscPos(await renderLabel(faceOf(item, date), widthDots));
      for (let copy = 0; copy < asked.copies; copy += 1) parts.push(one);
      printed.push({ productId: item.productId, price: item.price, copies: asked.copies });
    }
    return { data: Buffer.concat(parts), labels, printed };
  }
}

interface PrintedLabel {
  productId: number;
  price: Decimal;
  copies: number;
}

function labelTill(till: Till): LabelTill {
  return {
    id: till.id,
    code: till.code,
    name: till.name,
    storeName: till.warehouseName ?? '',
    warehouseId: till.warehouseId,
    categoryIds: till.categoryIds,
  };
}

function notFound(code: string, productId?: number): PrintError {
  return new PrintError('PRINT_PRODUCT_NOT_FOUND', `product ${code} is not sold at the till`, {
    code,
    productId: productId ?? null,
  });
}

/** 29700 → «29,700»: the old label's thousands, no ₮. */
export function thousands(value: Decimal): string {
  return value.toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function faceOf(item: LabelItem, date: string): LabelFace {
  return {
    name: item.name,
    code: item.code,
    date,
    price: thousands(item.price),
    bulkQty: item.bulkQty ? item.bulkQty.toFixed() : '',
    bulkPrice: item.bulkPrice ? thousands(item.bulkPrice) : '',
    regularPrice: item.regularPrice ? thousands(item.regularPrice) : '',
    percent: item.percent ? item.percent.toFixed(0) : '',
    bonus: item.bonus ? `${item.bonus.n.toString()}+${item.bonus.m.toString()}` : '',
    unit: item.unit,
  };
}
