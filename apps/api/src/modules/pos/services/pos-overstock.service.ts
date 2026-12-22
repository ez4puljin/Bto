import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { STOCK_ORDERING_RULES } from '@tugeel/shared/pos';
import { queryTerms, termPattern } from '@tugeel/shared/text';
import { type SQL, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { escapeLike } from '../../../common/db/like';

export interface OverstockQuery {
  warehouseId?: number;
  q?: string;
  /** Only the products nobody decided on (default), or only those decided. */
  decided?: boolean;
  offset?: number;
  limit?: number;
}

/** A hall's product with more in stock than it sells in the days a hall may hold (ADR-0395). */
export interface OverstockItem {
  warehouseId: number;
  warehouseName: string;
  productId: number;
  sku: string;
  name: string;
  unit: string | null;
  onHand: Decimal;
  /** What a day sells here, over the days looked at. */
  soldPerDay: Decimal;
  /** The days the stock lasts at that pace, rounded up; null when nothing sold. */
  daysLeft: number | null;
  /** What is over, and its amount at the warehouse price (null: no price). */
  excess: Decimal;
  amount: Decimal | null;
  /** The hall's last goods in (0: only its opening stock), and when. */
  arrivalId: number;
  arrivedAt: string | null;
  decisionId: number | null;
  decidedByName: string | null;
  charged: string[];
}

export interface OverstockReport {
  rows: OverstockItem[];
  nextOffset: number | null;
  /** Products and their amount per hall, before the hall filter. */
  halls: { warehouseId: number; warehouseName: string; count: number; amount: Decimal }[];
}

/** What the driver gives for a number: text, or a number where a parser is set. */
type Num = string | number;

/** A row of `overstock` with its amount. */
interface StockRow extends Record<string, unknown> {
  warehouse_id: Num;
  product_id: Num;
  arrival_id: Num;
  on_hand: Num;
  sold_per_day: Num;
  days_left: Num | null;
  excess: Num;
  amount: Num | null;
}

interface ReportRow extends StockRow {
  what: 'row' | 'hall';
  sku: Num;
  name: string;
  warehouse_name: string;
  unit: string | null;
  arrived_at: Date | string | null;
  decision_id: Num | null;
  decided_by_name: string | null;
  charged: string[] | null;
  n: Num;
}

const int = (value: Num): number => Number.parseInt(String(value), 10);
const decimal = (value: Num): Decimal => new Decimal(String(value));

const { salesDays, keepDays, settleDays } = STOCK_ORDERING_RULES;
const MAX_LIMIT = 500;

/** Goods coming into a hall: a receipt or a transfer. A count, a return or a correction is none. */
const ARRIVALS = sql`('GR', 'TR')`;

/**
 * «Илүү нөөц» (ADR-0395): the supermarket halls' products that will not sell out in 60 days at the
 * pace of the last 30. Read from the ledger, nothing is stored. A product is judged once it has
 * been in the hall for two weeks, over the days it was there; one that never sold is over whole.
 */
@Injectable()
export class PosOverstockService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async report(query: OverstockQuery): Promise<OverstockReport> {
    const limit = Math.min(query.limit ?? 200, MAX_LIMIT);
    const offset = query.offset ?? 0;
    const filter = sql.join(
      [
        query.decided ? sql`d.id IS NOT NULL` : sql`d.id IS NULL`,
        ...(query.q ? [searchSql(query.q)] : []),
      ],
      sql` AND `,
    );
    const hall = query.warehouseId ?? null;
    const { rows } = await this.db.execute<ReportRow>(sql`
      WITH ${overstockSql(null)},
        r AS (
          SELECT o.*, p.sku, p.name, w.name AS warehouse_name, d.id AS decision_id,
                 round(o.excess * price.warehouse_price, 2) AS amount,
                 du.full_name AS decided_by_name
            FROM overstock o
            JOIN public.products p ON p.id = o.product_id
            JOIN public.warehouses w ON w.id = o.warehouse_id
            LEFT JOIN public.pos_stock_decisions d
              ON d.kind = 'OVERSTOCK' AND d.cancelled_at IS NULL AND d.warehouse_id = o.warehouse_id
             AND d.product_id = o.product_id AND d.arrival_id = o.arrival_id
            LEFT JOIN public.users du ON du.id = d.decided_by
            ${priceSql(sql`o.product_id`)}
           WHERE ${filter}),
        page AS (
          SELECT * FROM r WHERE ${hall}::bigint IS NULL OR r.warehouse_id = ${hall}::bigint
           ORDER BY r.amount DESC NULLS LAST, r.excess DESC, r.warehouse_id, r.product_id
           LIMIT ${limit + 1} OFFSET ${offset})
      SELECT 'row' AS what, page.*, NULL::bigint AS n,
             (SELECT u.name FROM public.product_units pu JOIN public.uoms u ON u.id = pu.uom_id
               WHERE pu.product_id = page.product_id AND pu.is_base ORDER BY pu.id LIMIT 1) AS unit,
             (SELECT l.posted_at FROM public.stock_ledger l WHERE l.id = page.arrival_id) AS arrived_at,
             (SELECT json_agg(u.full_name ORDER BY u.full_name)
                FROM public.pos_stock_charges c JOIN public.users u ON u.id = c.user_id
               WHERE c.decision_id = page.decision_id) AS charged
        FROM page
      UNION ALL
      SELECT 'hall', warehouse_id, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, warehouse_name, NULL,
             coalesce(sum(amount), 0), NULL, count(*), NULL, NULL, NULL
        FROM r GROUP BY warehouse_id, warehouse_name`);
    const found = rows.filter((row) => row.what === 'row');
    // The UNION keeps no order: the page's own is taken again.
    const items = found.map(itemOf).sort(byAmount);
    return {
      rows: items.slice(0, limit),
      nextOffset: found.length > limit ? offset + limit : null,
      halls: rows
        .filter((row) => row.what === 'hall')
        .map((row) => ({
          warehouseId: int(row.warehouse_id),
          warehouseName: row.warehouse_name,
          count: int(row.n),
          amount: decimal(row.amount ?? 0),
        }))
        .sort((a, b) => a.warehouseName.localeCompare(b.warehouseName, 'mn')),
    };
  }

  /** Those of the given products that are overstocked in their hall now, with what a decision keeps. */
  async current(
    items: readonly { warehouseId: number; productId: number }[],
    executor: Db | Tx = this.db,
  ): Promise<
    Pick<
      OverstockItem,
      'warehouseId' | 'productId' | 'arrivalId' | 'onHand' | 'soldPerDay' | 'excess' | 'amount'
    >[]
  > {
    const { rows } = await executor.execute<StockRow>(sql`
      WITH ${overstockSql(items)}
      SELECT o.*, round(o.excess * price.warehouse_price, 2) AS amount
        FROM overstock o ${priceSql(sql`o.product_id`)}`);
    return rows.map((row) => ({
      warehouseId: int(row.warehouse_id),
      productId: int(row.product_id),
      arrivalId: int(row.arrival_id),
      onHand: decimal(row.on_hand),
      soldPerDay: decimal(row.sold_per_day),
      excess: decimal(row.excess),
      amount: row.amount === null ? null : decimal(row.amount),
    }));
  }
}

/** `overstock (warehouse_id, product_id, on_hand, sold_per_day, days_left, excess, arrival_id)`. */
function overstockSql(only: readonly { warehouseId: number; productId: number }[] | null): SQL {
  const wanted = only
    ? sql`AND (ws.warehouse_id, ws.product_id) IN (
            SELECT * FROM unnest(${sql.param(only.map((item) => item.warehouseId))}::bigint[],
                                 ${sql.param(only.map((item) => item.productId))}::bigint[]))`
    : sql``;
  return sql`stock AS (
      SELECT ws.warehouse_id, ws.product_id, sum(ws.on_hand) AS on_hand
        FROM public.warehouse_stock ws
        JOIN public.warehouses w ON w.id = ws.warehouse_id AND w.kind = 'STORE' AND w.status = 'ACTIVE'
        JOIN public.products p ON p.id = ws.product_id AND p.status = 'ACTIVE'
       WHERE TRUE ${wanted}
       GROUP BY ws.warehouse_id, ws.product_id HAVING sum(ws.on_hand) > 0),
    sold AS (
      SELECT l.warehouse_id, l.product_id, greatest(-sum(l.qty_base), 0) AS qty
        FROM public.stock_ledger l
        JOIN stock s ON s.warehouse_id = l.warehouse_id AND s.product_id = l.product_id
       WHERE l.doc_type = 'POS' AND l.posted_at >= now() - make_interval(days => ${salesDays}::int)
       GROUP BY l.warehouse_id, l.product_id),
    judged AS (
      SELECT s.*, coalesce(sold.qty, 0)
               / least(${salesDays}::numeric, extract(epoch FROM now() - came.first_at)::numeric / 86400) AS sold_per_day,
             coalesce(came.arrival_id, 0) AS arrival_id
        FROM stock s
        LEFT JOIN sold ON sold.warehouse_id = s.warehouse_id AND sold.product_id = s.product_id
       CROSS JOIN LATERAL (
         SELECT min(l.posted_at) AS first_at, max(l.id) FILTER (WHERE l.doc_type IN ${ARRIVALS}) AS arrival_id
           FROM public.stock_ledger l
          WHERE l.warehouse_id = s.warehouse_id AND l.product_id = s.product_id AND l.qty_base > 0) came
       WHERE came.first_at < now() - make_interval(days => ${settleDays}::int)),
    overstock AS (
      SELECT j.warehouse_id, j.product_id, j.on_hand, round(j.sold_per_day, 3) AS sold_per_day,
             CASE WHEN j.sold_per_day > 0 THEN ceil(j.on_hand / j.sold_per_day) END AS days_left,
             round(j.on_hand - j.sold_per_day * ${keepDays}::int, 3) AS excess, j.arrival_id
        FROM judged j
       WHERE j.on_hand > j.sold_per_day * ${keepDays}::int)`;
}

/** The product's warehouse price of today, for one base unit. */
const priceSql = (product: SQL): SQL => sql`LEFT JOIN LATERAL (
    SELECT t.warehouse_price FROM public.product_prices t
     WHERE t.product_id = ${product}
       AND t.valid_from <= (now() AT TIME ZONE 'Asia/Ulaanbaatar')::date
       AND (t.valid_to IS NULL OR t.valid_to > (now() AT TIME ZONE 'Asia/Ulaanbaatar')::date)
     ORDER BY t.valid_from DESC, t.id DESC LIMIT 1) price ON TRUE`;

function searchSql(q: string): SQL {
  const terms = queryTerms(q.trim());
  if (terms.length === 0) return sql`TRUE`;
  const each = terms.map((term) => {
    const strict = sql`p.search_text LIKE ${`%${escapeLike(termPattern(term.strict))}%`}`;
    return term.phonetic
      ? sql`(${strict} OR p.search_phonetic LIKE ${`%${escapeLike(termPattern(term.phonetic))}%`})`
      : strict;
  });
  return sql`((${sql.join(each, sql` AND `)}) OR p.sku::text = ${q.trim()})`;
}

function itemOf(row: ReportRow): OverstockItem {
  return {
    warehouseId: int(row.warehouse_id),
    warehouseName: row.warehouse_name,
    productId: int(row.product_id),
    sku: String(row.sku),
    name: row.name,
    unit: row.unit,
    onHand: decimal(row.on_hand),
    soldPerDay: decimal(row.sold_per_day),
    daysLeft: row.days_left === null ? null : int(row.days_left),
    excess: decimal(row.excess),
    amount: row.amount === null ? null : decimal(row.amount),
    arrivalId: int(row.arrival_id),
    arrivedAt: row.arrived_at === null ? null : new Date(row.arrived_at).toISOString(),
    decisionId: row.decision_id === null ? null : int(row.decision_id),
    decidedByName: row.decided_by_name,
    charged: row.charged ?? [],
  };
}

const byAmount = (a: OverstockItem, b: OverstockItem): number =>
  (b.amount ?? new Decimal(-1)).cmp(a.amount ?? new Decimal(-1)) ||
  b.excess.cmp(a.excess) ||
  a.warehouseId - b.warehouseId ||
  a.productId - b.productId;
