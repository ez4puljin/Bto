import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { allOf, dec, int, intOrNull, rowsOf, scalar, searchSql, textOrNull } from './report-sql';

const MAX_LIMIT = 500;

export interface HallUnsentQuery {
  /** Only the products whose home is this warehouse. */
  warehouseId?: number;
  q?: string;
  /** Also what no goods receipt brought (the opening stock). */
  opening?: boolean;
  /** The products taken off the list instead of the list. */
  hidden?: boolean;
  offset?: number;
  limit?: number;
}

export interface HallUnsentRow {
  productId: number;
  sku: string;
  name: string;
  unit: string | null;
  warehouseId: number;
  warehouseName: string;
  /** The first and the last goods receipt that brought it (ISO); null: opening stock only. */
  firstReceivedAt: string | null;
  lastReceivedAt: string | null;
  /** Whole days since the first receipt. */
  daysWaiting: number | null;
  /** Free (not reserved) at the home warehouse, never below zero. */
  homeFree: string;
  /** False while the product waits for its price: it cannot be ordered yet (ADR-0044). */
  saleReady: boolean;
  /** Base units on the halls' open orders; null when no hall asked for it. */
  orderedQty: string | null;
  orders: { id: number; number: string | null }[];
  /** What an order starts from: a hall's own level, else a box, else 1; null with nothing free. */
  suggestQty: string | null;
}

export interface HallUnsentReport {
  at: string;
  rows: HallUnsentRow[];
  nextOffset: number | null;
  /** Rows per home warehouse, before the warehouse filter. */
  locations: { warehouseId: number; warehouseName: string; count: number }[];
  /** The halls an order can go to (their order settings exist, ADR-0309). */
  halls: { warehouseId: number; warehouseName: string }[];
  /** Home warehouses left out as a whole: their goods already lie at the hall. */
  skippedWarehouses: string[];
}

const HALL_OPEN = sql`('DRAFT', 'SUBMITTED', 'APPROVAL_PENDING', 'CONFIRMED', 'PICKING', 'PACKED')`;

/**
 * «Заалд гараагүй» (ADR-0390, owner 2026-12-23): products in stock at their home warehouse that no
 * supermarket hall ever held — not one ledger movement at a STORE warehouse. «Тасарсан бараа»
 * cannot show them (nothing ran out there) and no automatic order asks for them (nothing sold
 * there), so new goods could lie unseen. The days run from the first goods receipt still standing
 * (a cancelled receipt nets to zero and does not count).
 */
@Injectable()
export class HallUnsentService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async report(query: HallUnsentQuery): Promise<HallUnsentReport> {
    const limit = Math.min(query.limit ?? 200, MAX_LIMIT);
    const offset = query.offset ?? 0;
    const warehouse = query.warehouseId ?? null;
    const skipped = sql`EXISTS (SELECT 1 FROM public.pos_hall_skips s WHERE s.product_id = p.id)`;
    const filters = allOf([
      sql`p.status = 'ACTIVE'`,
      query.hidden ? skipped : sql`NOT ${skipped}`,
      query.q ? (searchSql('p', query.q, 'sku') ?? sql`TRUE`) : null,
    ]);
    const rows = await rowsOf(
      this.db,
      sql`WITH unsent AS (
            SELECT p.id AS product_id, p.sku, p.name, p.sale_ready_at IS NOT NULL AS sale_ready,
                   w.id AS warehouse_id, w.name AS warehouse_name, st.free
              FROM public.products p
              JOIN public.product_locations h ON h.product_id = p.id AND h.is_home
              JOIN public.warehouses w ON w.id = h.warehouse_id AND w.kind = 'WHOLESALE'
              JOIN LATERAL (
                SELECT sum(ws.on_hand) AS on_hand, sum(ws.on_hand - ws.reserved) AS free
                  FROM public.warehouse_stock ws
                 WHERE ws.product_id = p.id AND ws.warehouse_id = w.id) st ON st.on_hand > 0
             WHERE ${filters}
               AND NOT EXISTS (SELECT 1 FROM public.pos_hall_skips s WHERE s.warehouse_id = w.id)
               AND NOT EXISTS (
                 SELECT 1 FROM public.stock_ledger l
                   JOIN public.warehouses hall ON hall.id = l.warehouse_id AND hall.kind = 'STORE'
                  WHERE l.product_id = p.id)),
          r AS (
            SELECT u.*, gr.first_at, gr.last_at
              FROM unsent u
              CROSS JOIN LATERAL (
                SELECT min(d.at) AS first_at, max(d.at) AS last_at
                  FROM (SELECT min(l.posted_at) AS at FROM public.stock_ledger l
                         WHERE l.product_id = u.product_id AND l.doc_type = 'GR'
                         GROUP BY l.doc_id HAVING sum(l.qty_base) > 0) d) gr
             WHERE ${query.opening ? sql`TRUE` : sql`gr.first_at IS NOT NULL`}),
          totals AS (
            SELECT warehouse_id, warehouse_name, count(*) AS n
              FROM r GROUP BY warehouse_id, warehouse_name),
          page AS (
            SELECT r.*, row_number() OVER (ORDER BY r.first_at NULLS LAST, r.product_id) AS place
              FROM r
             WHERE ${warehouse}::bigint IS NULL OR r.warehouse_id = ${warehouse}::bigint
             ORDER BY place
             LIMIT ${limit + 1} OFFSET ${offset})
          SELECT 'row' AS kind, page.warehouse_id, page.warehouse_name, page.product_id, page.sku,
                 page.name, page.sale_ready, page.free, page.first_at, page.last_at, page.place,
                 floor(extract(epoch FROM now() - page.first_at) / 86400)::bigint AS days_waiting,
                 (SELECT u.name FROM public.product_units pu JOIN public.uoms u ON u.id = pu.uom_id
                   WHERE pu.product_id = page.product_id AND pu.is_base ORDER BY pu.id LIMIT 1) AS unit,
                 asked.qty AS ordered_qty, asked.orders,
                 coalesce(
                   (SELECT max(CASE WHEN h.max_qty > 0 THEN h.max_qty
                                    WHEN h.min_qty > 0 THEN h.min_qty * 2 END)
                      FROM public.product_locations h
                      JOIN public.warehouses hall ON hall.id = h.warehouse_id AND hall.kind = 'STORE'
                     WHERE h.product_id = page.product_id),
                   (SELECT min(pu.factor_to_base) FROM public.product_units pu
                      JOIN public.uoms u ON u.id = pu.uom_id AND u.code = 'BOX'
                     WHERE pu.product_id = page.product_id)) AS suggest_qty,
                 NULL::bigint AS n
            FROM page
            CROSS JOIN LATERAL (
              SELECT sum(x.qty) AS qty,
                     json_agg(json_build_object('id', x.id, 'number', x.number) ORDER BY x.id) AS orders
                FROM (SELECT so.id, so.number, sum(l.qty_base) AS qty
                        FROM public.sales_order_lines l
                        JOIN public.sales_orders so ON so.id = l.order_id
                        JOIN public.sales_pipelines sp ON sp.id = so.pipeline_id
                       WHERE l.product_id = page.product_id AND sp.kind = 'TRANSFER'
                         AND so.status IN ${HALL_OPEN} AND so.archived_at IS NULL
                       GROUP BY so.id, so.number) x) asked
          UNION ALL
          SELECT 'total', warehouse_id, warehouse_name, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
                 NULL, NULL, NULL, NULL, NULL, NULL, n
            FROM totals`,
    );
    const halls = await rowsOf(
      this.db,
      sql`SELECT w.id, w.name FROM public.pos_conversion_locations c
            JOIN public.warehouses w ON w.id = c.warehouse_id AND w.status = 'ACTIVE'
           ORDER BY w.id`,
    );
    const skippedWarehouses = await rowsOf(
      this.db,
      sql`SELECT w.name FROM public.pos_hall_skips s
            JOIN public.warehouses w ON w.id = s.warehouse_id ORDER BY w.name`,
    );
    const found = rows
      .filter((row) => row.kind === 'row')
      .sort((a, b) => int(a.place) - int(b.place));
    return {
      at: new Date().toISOString(),
      nextOffset: found.length > limit ? offset + limit : null,
      rows: found.slice(0, limit).map((row) => {
        const free = Decimal.max(dec(row.free), new Decimal(0));
        const wanted =
          row.suggest_qty === null
            ? new Decimal(1)
            : Decimal.max(dec(row.suggest_qty).ceil(), new Decimal(1));
        return {
          productId: int(row.product_id),
          sku: scalar(row.sku),
          name: scalar(row.name),
          unit: textOrNull(row.unit),
          warehouseId: int(row.warehouse_id),
          warehouseName: scalar(row.warehouse_name),
          firstReceivedAt: timeOrNull(row.first_at),
          lastReceivedAt: timeOrNull(row.last_at),
          daysWaiting: intOrNull(row.days_waiting),
          homeFree: free.toFixed(),
          saleReady: row.sale_ready === true,
          orderedQty: row.ordered_qty === null ? null : dec(row.ordered_qty).toFixed(),
          orders: ordersOf(row.orders),
          suggestQty: free.gt(0) ? Decimal.min(wanted, free).toFixed() : null,
        };
      }),
      locations: rows
        .filter((row) => row.kind === 'total')
        .map((row) => ({
          warehouseId: int(row.warehouse_id),
          warehouseName: scalar(row.warehouse_name),
          count: int(row.n),
        }))
        .sort((a, b) => a.warehouseName.localeCompare(b.warehouseName)),
      halls: halls.map((row) => ({ warehouseId: int(row.id), warehouseName: scalar(row.name) })),
      skippedWarehouses: skippedWarehouses.map((row) => scalar(row.name)),
    };
  }
}

function ordersOf(value: unknown): HallUnsentRow['orders'] {
  if (!Array.isArray(value)) return [];
  return value.map((item: { id: unknown; number: unknown }) => ({
    id: int(item.id),
    number: textOrNull(item.number),
  }));
}

/** A timestamptz column as ISO text (node-postgres may give a Date). */
function timeOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.toISOString() : new Date(scalar(value)).toISOString();
}
