import { Injectable } from '@nestjs/common';
import type { Decimal } from '@tugeel/shared/money';
import type { Db, Tx } from '../../../common/db/db.types';
import { ErkhetLastReceiptPricesService } from '../../erkhet';
import { ReceiptsService } from '../../inventory';

/** Where a purchase order line's last price came from (ADR-0365). */
export type LastPriceSource = 'BTO' | 'ERKHET';

/** A product's last receipt price as the purchase order window shows it. */
export interface OrderLastPrice {
  productId: number;
  /** Per base unit. */
  basePrice: Decimal;
  /** The receipt's date, `YYYY-MM-DD`. */
  date: string;
  source: LastPriceSource;
}

/**
 * The purchase order window's «Сүүлийн үнэ» (ADR-0365): the newer by calendar date of Bto's last
 * receipt price (ADR-0099 #3) and Erkhet's last 2026 receipt price (ADR-0353); on the same day
 * Bto's wins, and when only one exists it is the one — the rule of the receipt window's line
 * panel. It only reads; what a receipt made from the order is prefilled with stays Bto's own.
 */
@Injectable()
export class OrderLastPricesService {
  constructor(
    private readonly receipts: ReceiptsService,
    private readonly erkhet: ErkhetLastReceiptPricesService,
  ) {}

  async of(
    productIds: readonly number[],
    executor?: Db | Tx,
  ): Promise<Map<number, OrderLastPrice>> {
    const result = new Map<number, OrderLastPrice>();
    const ids = [...new Set(productIds)];
    if (ids.length === 0) return result;
    for (const price of await this.receipts.lastPrices(ids, {}, executor)) {
      result.set(price.productId, {
        productId: price.productId,
        basePrice: price.basePrice,
        date: price.date.slice(0, 10),
        source: 'BTO',
      });
    }
    for (const price of await this.erkhet.of(ids)) {
      const bto = result.get(price.productId);
      const date = price.date.slice(0, 10);
      if (bto && bto.date >= date) continue;
      result.set(price.productId, {
        productId: price.productId,
        basePrice: price.basePrice.toDecimalPlaces(2),
        date,
        source: 'ERKHET',
      });
    }
    return result;
  }
}
