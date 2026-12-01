import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { type SQL, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import type { AuthContext } from '../../identity';
import { docNumberSql, WAREHOUSE_MOVEMENTS } from './book-sql';
import { ReportContext } from './report-context';
import { checkedRange, type DateRange } from './report-periods';
import { allOf, dateText, dec, int, money, rowsOf, searchSql, textOrNull } from './report-sql';

/**
 * «Хуучин үнийн ашиг» (ADR-0267): what the company earned because goods bought earlier at another
 * price were sold after a newer receipt changed the price. The books cost every sale at the
 * warehouse's weighted average (ADR-0007) and stay so; this report alone follows each unit back to
 * the receipt it came from, first in first out, across the company's warehouses (a transfer moves
 * no unit out of the company), and sets the cost of that receipt against the newest receipt's
 * cost of the product at the time of the sale:
 *
 *   gain = sold quantity × (newest receipt's unit cost − the cost of the receipt the unit came from)
 *
 * A receipt's cost is its latest costing version (ADR-0033), without VAT. A unit that came at no
 * cost (free goods, a till's shortfall) and a sale with no earlier receipt add nothing.
 */

export interface PriceGainRow {
  productId: number;
  sku: string | null;
  name: string | null;
  /** Sold in the period out of earlier receipts at another price than the newest. */
  qty: string;
  /** Their cost: the earlier receipts' unit costs, weighted by what was sold of each. */
  oldCost: string;
  /** The newest receipt's unit cost at each sale, weighted the same way. */
  newCost: string;
  /** qty × (newCost − oldCost): + the earlier receipts were cheaper, − dearer. */
  gain: string;
  /** All the product sold in the period (base units). */
  soldQty: string;
}

export interface PriceGainTotals {
  qty: string;
  /** The sales out of earlier stock that was cheaper than the newest receipt. */
  gain: string;
  /** Out of earlier stock that was dearer, as a negative amount. */
  loss: string;
  net: string;
}

export interface PriceGainReport extends DateRange {
  rows: PriceGainRow[];
  totals: PriceGainTotals;
  /** More products than returned (the largest gains and losses are shown). */
  more: boolean;
}

export interface PriceGainSale {
  /** The sale's day and document. */
  date: string;
  docType: string;
  docId: number;
  docNumber: string | null;
  /** The receipt the units came from and its day; null for stock that came another way. */
  sourceType: string;
  sourceId: number;
  sourceNumber: string | null;
  sourceDate: string;
  /** The newest receipt at the sale. */
  newReceiptId: number;
  newReceiptNumber: string | null;
  newReceiptDate: string;
  qty: string;
  oldCost: string;
  newCost: string;
  gain: string;
}

export interface PriceGainQuery {
  from: string;
  to: string;
  q?: string;
}

const MAX_ROWS = 1_000;
const MAX_SALES = 500;

/** The movements that bring units into or take them out of the company: no transfers. */
const COMPANY_MOVEMENTS = WAREHOUSE_MOVEMENTS.filter(
  (type) => type !== 'TRANSFER_OUT' && type !== 'TRANSFER_IN',
);

/**
 * Each sale of the period matched to the earlier stock it took (FIFO over the company's
 * movements up to the period's end), with the newest priced receipt at the sale: the columns
 * product_id, sale_*, src_*, new_*, qty, old_cost, new_cost. `products` narrows the products.
 */
function matchesSql(range: DateRange, products: SQL): SQL {
  const movements = sql.join(
    COMPANY_MOVEMENTS.map((type) => sql`${type}`),
    sql`, `,
  );
  return sql`
    WITH mv AS (
      SELECT l.id, l.posted_at, l.effective_date, l.product_id, l.qty_base, l.movement_type,
             l.doc_type, l.doc_id,
             CASE WHEN l.movement_type = 'RECEIPT' AND l.doc_type = 'GR'
                  THEN coalesce(v.unit_cost, l.unit_cost) ELSE l.unit_cost END AS unit_cost,
             coalesce(v.free_goods, false) AS free_goods
        FROM public.stock_ledger l
        LEFT JOIN LATERAL (
          SELECT a.amount / nullif(a.qty_base, 0) AS unit_cost, a.free_goods
            FROM public.stock_valuation_adjustments a
           WHERE l.movement_type = 'RECEIPT' AND l.doc_type = 'GR'
             AND a.doc_type = 'GR' AND a.doc_line_id = l.doc_line_id
           ORDER BY a.version DESC LIMIT 1) v ON true
       WHERE l.movement_type IN (${movements})
         AND l.effective_date <= ${range.to}::date
         AND l.qty_base <> 0
         AND l.product_id IN (${products})),
    ins AS (
      SELECT mv.*, sum(qty_base) OVER w AS hi
        FROM mv WHERE qty_base > 0
      WINDOW w AS (PARTITION BY product_id ORDER BY posted_at, id)),
    outs AS (
      SELECT mv.*, sum(-qty_base) OVER w AS hi
        FROM mv WHERE qty_base < 0
      WINDOW w AS (PARTITION BY product_id ORDER BY posted_at, id)),
    sales AS (
      SELECT o.* FROM outs o
       WHERE o.movement_type IN ('DELIVERY_ISSUE', 'POS_SALE')
         AND o.effective_date BETWEEN ${range.from}::date AND ${range.to}::date)
    SELECT s.product_id, s.id AS sale_id, s.effective_date AS sale_date, s.doc_type AS sale_doc_type,
           s.doc_id AS sale_doc_id, i.id AS src_id, i.doc_type AS src_doc_type, i.doc_id AS src_doc_id,
           i.effective_date AS src_date, n.id AS new_id, n.doc_id AS new_doc_id,
           n.effective_date AS new_date,
           least(i.hi, s.hi) - greatest(i.hi - i.qty_base, s.hi + s.qty_base) AS qty,
           i.unit_cost AS old_cost, n.unit_cost AS new_cost
      FROM sales s
      JOIN ins i ON i.product_id = s.product_id
                AND i.hi - i.qty_base < s.hi AND i.hi > s.hi + s.qty_base
      LEFT JOIN LATERAL (
        SELECT r.id, r.doc_id, r.effective_date, r.unit_cost
          FROM ins r
         WHERE r.product_id = s.product_id AND r.movement_type = 'RECEIPT' AND r.doc_type = 'GR'
           AND NOT r.free_goods AND r.unit_cost > 0
           AND (r.posted_at, r.id) <= (s.posted_at, s.id)
         ORDER BY r.posted_at DESC, r.id DESC LIMIT 1) n ON true
     WHERE NOT i.free_goods AND i.unit_cost > 0`;
}

/** The part of a match that counts: an earlier receipt at another price than the newest. */
const COUNTED = sql`m.new_id IS NOT NULL AND m.src_id <> m.new_id AND m.old_cost <> m.new_cost`;

@Injectable()
export class PriceGainService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly context: ReportContext,
  ) {}

  async report(ctx: AuthContext, query: PriceGainQuery): Promise<PriceGainReport> {
    await this.context.scope(ctx);
    const range = checkedRange(query.from, query.to);
    const products = sql`
      SELECT DISTINCT x.product_id FROM public.stock_ledger x
        JOIN public.products p ON p.id = x.product_id
       WHERE x.movement_type IN ('DELIVERY_ISSUE', 'POS_SALE')
         AND x.effective_date BETWEEN ${range.from}::date AND ${range.to}::date
         AND ${allOf([searchSql('p', query.q, 'sku')])}`;
    const rows = await rowsOf(
      this.db,
      sql`WITH m AS (${matchesSql(range, products)}),
          sold AS (SELECT x.product_id, sum(-x.qty_base) AS qty FROM public.stock_ledger x
                    WHERE x.movement_type IN ('DELIVERY_ISSUE', 'POS_SALE')
                      AND x.effective_date BETWEEN ${range.from}::date AND ${range.to}::date
                      AND x.product_id IN (SELECT product_id FROM m)
                    GROUP BY x.product_id),
          g AS (
            SELECT m.product_id, sum(m.qty) AS qty, sum(m.qty * m.old_cost) AS old_value,
                   sum(m.qty * m.new_cost) AS new_value,
                   round(sum(m.qty * (m.new_cost - m.old_cost)), 2) AS gain,
                   round(coalesce(sum(m.qty * (m.new_cost - m.old_cost))
                     FILTER (WHERE m.new_cost > m.old_cost), 0), 2) AS gains,
                   round(coalesce(sum(m.qty * (m.new_cost - m.old_cost))
                     FILTER (WHERE m.new_cost < m.old_cost), 0), 2) AS losses
              FROM m WHERE ${COUNTED} GROUP BY m.product_id)
          SELECT g.*, p.sku::text AS sku, p.name, sold.qty AS sold_qty
            FROM g JOIN public.products p ON p.id = g.product_id
            LEFT JOIN sold ON sold.product_id = g.product_id
           WHERE g.gains <> 0 OR g.losses <> 0
           ORDER BY abs(g.gain) DESC, g.product_id`,
    );
    const totals = { qty: zero(), gain: zero(), loss: zero() };
    const out: PriceGainRow[] = rows.map((row) => {
      const qty = dec(row.qty);
      const gain = dec(row.gain);
      totals.qty = totals.qty.plus(qty);
      totals.gain = totals.gain.plus(dec(row.gains));
      totals.loss = totals.loss.plus(dec(row.losses));
      return {
        productId: int(row.product_id),
        sku: textOrNull(row.sku),
        name: textOrNull(row.name),
        qty: qty.toFixed(3),
        oldCost: unitCost(dec(row.old_value), qty),
        newCost: unitCost(dec(row.new_value), qty),
        gain: money(gain),
        soldQty: dec(row.sold_qty).toFixed(3),
      };
    });
    return {
      from: range.from,
      to: range.to,
      rows: out.slice(0, MAX_ROWS),
      more: out.length > MAX_ROWS,
      totals: {
        qty: totals.qty.toFixed(3),
        gain: money(totals.gain),
        loss: money(totals.loss),
        net: money(totals.gain.plus(totals.loss)),
      },
    };
  }

  /** One product's sales behind its row: which receipt each sold unit came from, newest first. */
  async sales(
    ctx: AuthContext,
    productId: number,
    query: Omit<PriceGainQuery, 'q'>,
  ): Promise<PriceGainSale[]> {
    await this.context.scope(ctx);
    const range = checkedRange(query.from, query.to);
    const rows = await rowsOf(
      this.db,
      sql`WITH m AS (${matchesSql(range, sql`${productId}`)})
          SELECT m.*, ${docNumberSql(sql`m.sale_doc_type`, sql`m.sale_doc_id`)} AS sale_number,
                 ${docNumberSql(sql`m.src_doc_type`, sql`m.src_doc_id`)} AS src_number,
                 (SELECT d.number FROM public.goods_receipts d WHERE d.id = m.new_doc_id) AS new_number,
                 round(m.qty * (m.new_cost - m.old_cost), 2) AS gain
            FROM m WHERE ${COUNTED}
           ORDER BY m.sale_date DESC, m.sale_id DESC, m.src_id
           LIMIT ${MAX_SALES}`,
    );
    return rows.map((row) => {
      const qty = dec(row.qty);
      return {
        date: dateText(row.sale_date) ?? '',
        docType: String(row.sale_doc_type),
        docId: int(row.sale_doc_id),
        docNumber: textOrNull(row.sale_number),
        sourceType: String(row.src_doc_type),
        sourceId: int(row.src_doc_id),
        sourceNumber: textOrNull(row.src_number),
        sourceDate: dateText(row.src_date) ?? '',
        newReceiptId: int(row.new_doc_id),
        newReceiptNumber: textOrNull(row.new_number),
        newReceiptDate: dateText(row.new_date) ?? '',
        qty: qty.toFixed(3),
        oldCost: dec(row.old_cost).toFixed(2),
        newCost: dec(row.new_cost).toFixed(2),
        gain: money(dec(row.gain)),
      };
    });
  }
}

function zero(): Decimal {
  return new Decimal(0);
}

/** A unit cost from a value and a quantity, whole tugriks and two decimals. */
function unitCost(value: Decimal, qty: Decimal): string {
  return qty.isZero() ? '0.00' : value.dividedBy(qty).toFixed(2);
}
