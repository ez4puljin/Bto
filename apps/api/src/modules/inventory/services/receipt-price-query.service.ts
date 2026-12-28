import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { type SQL, sql, type SQLWrapper } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';

/** The delivery-note price a supplier's latest posted receipt carried for a product. */
export interface LastReceivedPrice {
  productId: number;
  /** The printed amount and the base quantity it is for (ADR-0246 #3): amount / qtyBase a piece. */
  amount: Decimal;
  qtyBase: Decimal;
  receiptId: number;
  receiptNumber: string | null;
  postedAt: Date;
}

/** What names a receipt beside its prices: its day, its places and the people who took it in. */
export interface ReceiptReviewFacts {
  effectiveDate: string | null;
  warehouses: string[];
  /** The keepers who confirmed it or the sellers who scanned it in, else who posted it. */
  receiverIds: number[];
}

/** A matched delivery note of a receiving day and the receipt it posted. */
export interface ReceivingDayReceipt {
  batchId: number;
  receivingId: number;
  receiptId: number;
  /** The accountant has checked the receipt's prices, so its price review has begun. */
  checked: boolean;
}

/** SQL: the receipt still waits for the accountant's price check, so its prices do not count yet. */
export function awaitsPriceCheck(receiptId: SQLWrapper): SQL {
  return sql`EXISTS (SELECT 1 FROM goods_receipts awaiting
                     WHERE awaiting.id = ${receiptId} AND awaiting.costing_status = 'PENDING')`;
}

/**
 * Reads of posted receipts' printed prices for the supplier price settings (ADR-0286). The basis
 * is the one a posting gives pricing: the printed pair, else the typed unit price for the line's
 * unit, else the line amount for its base quantity; a free line without a printed pair has none.
 */
@Injectable()
export class ReceiptPriceQueryService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Each product's newest priced line among the supplier's price-checked receipts (ADR-0384). */
  async lastOfSupplier(
    supplierId: number,
    executor: Db | Tx = this.db,
  ): Promise<Map<number, LastReceivedPrice>> {
    const { rows } = await executor.execute<{
      product_id: string;
      amount: string;
      qty_base: string;
      receipt_id: string;
      number: string | null;
      posted_at: Date | string;
    }>(sql`
      SELECT DISTINCT ON (b.product_id)
             b.product_id, b.amount, b.qty_base, b.receipt_id, b.number, b.posted_at
      FROM (
        SELECT l.id, l.product_id, r.id AS receipt_id, r.number, r.posted_at,
               CASE WHEN l.printed_unit_price IS NOT NULL THEN l.printed_unit_price
                    WHEN l.free_goods THEN NULL
                    WHEN l.doc_unit_price IS NOT NULL THEN l.doc_unit_price
                    WHEN l.doc_amount IS NOT NULL THEN l.doc_amount END AS amount,
               CASE WHEN l.printed_unit_price IS NOT NULL THEN l.printed_price_factor
                    WHEN l.free_goods THEN NULL
                    WHEN l.doc_unit_price IS NOT NULL THEN l.factor_snapshot
                    WHEN l.doc_amount IS NOT NULL THEN l.qty_base END AS qty_base
        FROM goods_receipt_lines l
        JOIN goods_receipts r ON r.id = l.receipt_id
        WHERE r.supplier_id = ${supplierId} AND r.status = 'POSTED'
          AND r.costing_status = 'COSTED' AND l.qty_base > 0
          AND l.superseded_at IS NULL
      ) b
      WHERE b.amount IS NOT NULL AND b.qty_base > 0
      ORDER BY b.product_id, b.posted_at DESC, b.id DESC
    `);
    return new Map(
      rows.map((row) => {
        const productId = Number.parseInt(row.product_id, 10);
        return [
          productId,
          {
            productId,
            amount: new Decimal(row.amount),
            qtyBase: new Decimal(row.qty_base),
            receiptId: Number.parseInt(row.receipt_id, 10),
            receiptNumber: row.number,
            postedAt: new Date(row.posted_at),
          },
        ];
      }),
    );
  }

  /** Whether the posted receipt still waits for the accountant's price check. */
  async awaitsPriceCheck(receiptId: number, executor: Db | Tx = this.db): Promise<boolean> {
    const { rows } = await executor.execute<{ waits: boolean }>(
      sql`SELECT ${awaitsPriceCheck(sql`${receiptId}::bigint`)} AS waits`,
    );
    return rows[0]?.waits === true;
  }

  /** Every (supplier, product) a posted receipt holds, each once. */
  async receivedPairs(
    supplierId: number | null = null,
    executor: Db | Tx = this.db,
  ): Promise<{ supplierId: number; productId: number }[]> {
    const { rows } = await executor.execute<{ supplier_id: string; product_id: string }>(sql`
      SELECT DISTINCT r.supplier_id, l.product_id
      FROM goods_receipt_lines l
      JOIN goods_receipts r ON r.id = l.receipt_id
      WHERE r.status = 'POSTED' AND l.qty_base > 0 AND l.superseded_at IS NULL
        AND (${supplierId}::bigint IS NULL OR r.supplier_id = ${supplierId}::bigint)
    `);
    return rows.map((row) => ({
      supplierId: Number.parseInt(row.supplier_id, 10),
      productId: Number.parseInt(row.product_id, 10),
    }));
  }

  /**
   * The day, places and receivers of receipts, for the price review by receipt (owner 2026-12-26
   * «хэн орлого авсан нь харагддаг байх»). The receivers are those of «Агуулахад буусан бараа»: the
   * keepers who confirmed the lines, or a supermarket receipt's sellers who scanned the goods in
   * (not the one who matched them), else who posted it.
   */
  async reviewFactsOf(
    receiptIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<Map<number, ReceiptReviewFacts>> {
    if (receiptIds.length === 0) return new Map();
    const { rows } = await executor.execute<{
      id: string;
      effective_date: string | null;
      warehouses: string[] | null;
      receiver_ids: string[] | null;
      posted_by: string | null;
    }>(sql`
      SELECT r.id, r.effective_date::text AS effective_date, r.posted_by::text AS posted_by,
             (SELECT array_agg(DISTINCT w.name ORDER BY w.name)
                FROM goods_receipt_lines l
                JOIN warehouses w ON w.id = coalesce(l.arrival_warehouse_id, l.warehouse_id)
               WHERE l.receipt_id = r.id AND l.superseded_at IS NULL AND l.qty_base > 0) AS warehouses,
             (SELECT array_agg(people.user_id::text ORDER BY people.user_id)
                FROM (
                  SELECT c.confirmed_by AS user_id
                    FROM goods_receipt_confirmations c
                   WHERE c.receipt_id = r.id AND c.confirmed_by IS NOT NULL
                  UNION
                  SELECT line.entered_by
                    FROM store_receivings receiving
                    JOIN store_receiving_lines line ON line.receiving_id = receiving.id
                   WHERE receiving.receipt_id = r.id AND line.entered_by IS NOT NULL
                ) people) AS receiver_ids
        FROM goods_receipts r
       WHERE r.id = ANY(${`{${[...new Set(receiptIds)].join(',')}}`}::bigint[])
    `);
    return new Map(
      rows.map((row) => [
        Number.parseInt(row.id, 10),
        {
          effectiveDate: row.effective_date,
          warehouses: row.warehouses ?? [],
          receiverIds: (row.receiver_ids ?? (row.posted_by === null ? [] : [row.posted_by])).map(
            (id) => Number.parseInt(id, 10),
          ),
        },
      ]),
    );
  }

  /** Each receipt's supplier (ADR-0307: the price review names who delivered). */
  async suppliersOf(
    receiptIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<Map<number, number>> {
    if (receiptIds.length === 0) return new Map();
    const { rows } = await executor.execute<{ id: string; supplier_id: string }>(sql`
      SELECT id, supplier_id FROM goods_receipts
      WHERE id = ANY(${`{${[...new Set(receiptIds)].join(',')}}`}::bigint[])
    `);
    return new Map(
      rows.map((row) => [Number.parseInt(row.id, 10), Number.parseInt(row.supplier_id, 10)]),
    );
  }

  /** The matched delivery notes of the store's receiving days with their receipts (ADR-0403). */
  async receiptsOfDays(
    batchIds: readonly number[],
    executor: Db | Tx = this.db,
  ): Promise<ReceivingDayReceipt[]> {
    if (batchIds.length === 0) return [];
    const { rows } = await executor.execute<{
      batch_id: string;
      receiving_id: string;
      receipt_id: string;
      checked: boolean;
    }>(sql`
      SELECT s.batch_id, s.id AS receiving_id, s.receipt_id,
             NOT ${awaitsPriceCheck(sql`s.receipt_id`)} AS checked
      FROM store_receivings s
      WHERE s.batch_id = ANY(${`{${[...new Set(batchIds)].join(',')}}`}::bigint[])
        AND s.status = 'APPROVED' AND s.receipt_id IS NOT NULL
      ORDER BY s.id
    `);
    return rows.map((row) => ({
      batchId: Number.parseInt(row.batch_id, 10),
      receivingId: Number.parseInt(row.receiving_id, 10),
      receiptId: Number.parseInt(row.receipt_id, 10),
      checked: row.checked,
    }));
  }
}
