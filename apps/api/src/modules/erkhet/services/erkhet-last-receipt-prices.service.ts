import { Inject, Injectable } from '@nestjs/common';
import type { Decimal } from '@tugeel/shared/money';
import { inArray } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { erkhetLastReceiptPrices } from '../schema';

/** Erkhet's last 2026 receipt price of a product, as loaded by tools/erkhet-last-receipts. */
export interface ErkhetLastReceiptPrice {
  productId: number;
  erkhetCode: string;
  docNumber: string;
  /** The Erkhet receipt's date, `YYYY-MM-DD`. */
  date: string;
  partnerName: string | null;
  locationName: string | null;
  /** Per base unit, as stored (four decimals). */
  basePrice: Decimal;
}

/**
 * Reads `erkhet_last_receipt_prices` (ADR-0353): a reference price only, shown by the receipt
 * window's line panel beside Bto's own last receipt price. It reads nothing else and writes nothing.
 */
@Injectable()
export class ErkhetLastReceiptPricesService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async of(productIds: readonly number[]): Promise<ErkhetLastReceiptPrice[]> {
    const ids = [...new Set(productIds)];
    if (ids.length === 0) return [];
    const rows = await this.db
      .select()
      .from(erkhetLastReceiptPrices)
      .where(inArray(erkhetLastReceiptPrices.productId, ids))
      .orderBy(erkhetLastReceiptPrices.productId);
    return rows.map((row) => ({
      productId: row.productId,
      erkhetCode: row.erkhetCode,
      docNumber: row.docNumber,
      date: row.receiptDate,
      partnerName: row.partnerName,
      locationName: row.locationName,
      basePrice: row.unitPrice,
    }));
  }
}
