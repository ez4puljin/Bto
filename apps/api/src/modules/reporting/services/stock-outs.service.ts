import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { type SQL, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { allOf, dec, int, intOrNull, rowsOf, scalar, searchSql, textOrNull } from './report-sql';

/**
 * «Тасарсан бараа» (owner 2026-12-11, ADR-0334): products that had stock at a location and ran out
 * there. A location is the product's home warehouse or a supermarket hall (STORE): a wholesale
 * warehouse that is not the product's home is left out (its stock only mirrors Erkhet's places).
 *
 * Nothing is recorded for it: the ledger already holds the exact moment. A location holds no stock
 * now exactly when its last outgoing movement took it to zero (stock never goes below zero, so a
 * later incoming one would leave it above zero), so «out since» is the time of that movement. A
 * product that never had stock at the location has no outgoing movement there and never shows.
 * The history (periods that started in the last days, and when the goods came back) walks back
 * from today's balance over the window's movements, so it costs no more than the window.
 */
export const STOCK_OUT_VIEWS = ['current', 'history'] as const;
export type StockOutView = (typeof STOCK_OUT_VIEWS)[number];
export const STOCK_OUT_DAY_OPTIONS = [7, 30, 90] as const;
const DEFAULT_DAYS = 30;
const MAX_LIMIT = 500;

export interface StockOutQuery {
  view?: StockOutView;
  warehouseId?: number;
  q?: string;
  /** The history's window (7, 30 or 90 days). */
  days?: number;
  offset?: number;
  limit?: number;
}

export interface StockOutRow {
  warehouseId: number;
  warehouseName: string;
  warehouseKind: string;
  productId: number;
  sku: string;
  name: string;
  unit: string | null;
  /** When the location's stock reached zero (ISO). */
  outAt: string;
  /** When it came back (history only; null while it is still out). */
  backAt: string | null;
  /** The ledger document type of the movement that emptied it (POS, SO, TR, ST, GI, …). */
  outDocType: string;
  /** Whole hours out: until it came back, or until now. */
  hoursOut: number;
  /** The location's minimum, where one is set. */
  minQty: string | null;
  /**
   * Already asked for, in base units: a home warehouse's open purchase orders, a hall's open orders
   * on its transfer pipelines; null when nothing is asked for.
   */
  orderedQty: string | null;
  /** For a hall: the free stock at the product's home warehouse; null at a home warehouse. */
  homeOnHand: string | null;
}

export interface StockOutLocationTotal {
  warehouseId: number;
  warehouseName: string;
  warehouseKind: string;
  count: number;
}

export interface StockOutReport {
  view: StockOutView;
  days: number;
  /** When the report was read (ISO): the hours run to here. */
  at: string;
  rows: StockOutRow[];
  nextOffset: number | null;
  /** Rows per location, before the location filter. */
  locations: StockOutLocationTotal[];
}

const HALL_OPEN = sql`('DRAFT', 'SUBMITTED', 'APPROVAL_PENDING', 'CONFIRMED', 'PICKING', 'PACKED')`;
const PO_ON_THE_WAY = sql`('PREPARING', 'SENT', 'SHIPPING', 'IN_TRANSIT')`;

@Injectable()
export class StockOutsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async report(query: StockOutQuery): Promise<StockOutReport> {
    const view = query.view ?? 'current';
    const days = query.days ?? DEFAULT_DAYS;
    const limit = Math.min(query.limit ?? 200, MAX_LIMIT);
    const offset = query.offset ?? 0;
    const warehouse = query.warehouseId ?? null;
    const search = query.q ? (searchSql('p', query.q, 'sku') ?? sql`TRUE`) : null;
    const periods = view === 'current' ? currentSql() : historySql(days);
    const rows = await rowsOf(
      this.db,
      sql`WITH places AS (
            -- A product's home warehouse and every hall: the locations the report watches.
            SELECT w.id AS warehouse_id, w.name AS warehouse_name, w.kind AS warehouse_kind
              FROM public.warehouses w
             WHERE w.status = 'ACTIVE' AND w.kind IN ('WHOLESALE', 'STORE')),
          stock AS (
            SELECT ws.warehouse_id, ws.product_id, sum(ws.on_hand) AS on_hand
              FROM public.warehouse_stock ws
              JOIN places pl ON pl.warehouse_id = ws.warehouse_id
             GROUP BY ws.warehouse_id, ws.product_id),
          watched AS (
            SELECT s.warehouse_id, s.product_id, s.on_hand
              FROM stock s
              JOIN places pl ON pl.warehouse_id = s.warehouse_id
              JOIN public.products p ON p.id = s.product_id AND p.status = 'ACTIVE'
             WHERE pl.warehouse_kind = 'STORE'
                OR EXISTS (SELECT 1 FROM public.product_locations h
                            WHERE h.product_id = s.product_id AND h.warehouse_id = s.warehouse_id
                              AND h.is_home)),
          ${periods},
          r AS (
            SELECT o.*, pl.warehouse_name, pl.warehouse_kind, p.sku, p.name,
                   (SELECT u.name FROM public.product_units pu JOIN public.uoms u ON u.id = pu.uom_id
                     WHERE pu.product_id = p.id AND pu.is_base ORDER BY pu.id LIMIT 1) AS unit
              FROM periods o
              JOIN places pl ON pl.warehouse_id = o.warehouse_id
              JOIN public.products p ON p.id = o.product_id
             WHERE ${allOf([search])}),
          totals AS (
            SELECT warehouse_id, warehouse_name, warehouse_kind, count(*) AS n
              FROM r GROUP BY warehouse_id, warehouse_name, warehouse_kind),
          page AS (
            SELECT r.* FROM r
             WHERE ${warehouse}::bigint IS NULL OR r.warehouse_id = ${warehouse}::bigint
             ORDER BY ${view === 'current' ? sql`r.out_at, r.warehouse_id, r.product_id` : sql`r.out_at DESC, r.warehouse_id, r.product_id`}
             LIMIT ${limit + 1} OFFSET ${offset})
          SELECT 'row' AS kind, page.warehouse_id, page.warehouse_name, page.warehouse_kind,
                 page.product_id, page.sku, page.name, page.unit, page.out_at, page.back_at,
                 page.out_doc_type, NULL::bigint AS n,
                 floor(extract(epoch FROM coalesce(page.back_at, now()) - page.out_at) / 3600)::bigint AS hours_out,
                 (SELECT h.min_qty FROM public.product_locations h
                   WHERE h.product_id = page.product_id AND h.warehouse_id = page.warehouse_id) AS min_qty,
                 CASE WHEN page.warehouse_kind = 'STORE' THEN
                   (SELECT sum(l.qty_base) FROM public.sales_order_lines l
                      JOIN public.sales_orders so ON so.id = l.order_id
                      JOIN public.sales_pipelines sp ON sp.id = so.pipeline_id
                     WHERE l.product_id = page.product_id AND sp.kind = 'TRANSFER'
                       AND sp.transfer_warehouse_id = page.warehouse_id
                       AND so.status IN ${HALL_OPEN} AND so.archived_at IS NULL)
                 ELSE
                   (SELECT sum(CASE WHEN s.status IN ('SHIPPING', 'IN_TRANSIT') AND l.shipped_qty IS NOT NULL
                                    THEN round(l.shipped_qty * l.factor_snapshot, 3) ELSE l.qty_base END)
                      FROM public.purchase_order_lines l
                      JOIN public.purchase_order_suppliers s ON s.id = l.order_supplier_id
                      JOIN public.purchase_orders po ON po.id = s.order_id
                     WHERE l.product_id = page.product_id AND s.status IN ${PO_ON_THE_WAY}
                       AND po.archived_at IS NULL)
                 END AS ordered_qty,
                 CASE WHEN page.warehouse_kind = 'STORE' THEN
                   (SELECT coalesce(sum(ws.on_hand - ws.reserved), 0) FROM public.warehouse_stock ws
                      JOIN public.product_locations h
                        ON h.product_id = ws.product_id AND h.warehouse_id = ws.warehouse_id AND h.is_home
                     WHERE ws.product_id = page.product_id)
                 END AS home_on_hand
            FROM page
          UNION ALL
          SELECT 'total', warehouse_id, warehouse_name, warehouse_kind, NULL, NULL, NULL, NULL, NULL,
                 NULL, NULL, n, NULL, NULL, NULL, NULL
            FROM totals`,
    );
    const at = new Date().toISOString();
    const found = rows.filter((row) => row.kind === 'row');
    found.sort((a, b) => {
      const order = scalar(a.out_at).localeCompare(scalar(b.out_at));
      return view === 'current' ? order : -order;
    });
    return {
      view,
      days,
      at,
      nextOffset: found.length > limit ? offset + limit : null,
      rows: found.slice(0, limit).map((row) => {
        const ordered = row.ordered_qty === null ? null : dec(row.ordered_qty);
        return {
          warehouseId: int(row.warehouse_id),
          warehouseName: scalar(row.warehouse_name),
          warehouseKind: scalar(row.warehouse_kind),
          productId: int(row.product_id),
          sku: scalar(row.sku),
          name: scalar(row.name),
          unit: textOrNull(row.unit),
          outAt: timeText(row.out_at),
          backAt: row.back_at === null ? null : timeText(row.back_at),
          outDocType: scalar(row.out_doc_type),
          hoursOut: Math.max(intOrNull(row.hours_out) ?? 0, 0),
          minQty: row.min_qty === null ? null : dec(row.min_qty).toFixed(),
          orderedQty: ordered !== null && ordered.gt(0) ? ordered.toFixed() : null,
          homeOnHand:
            row.home_on_hand === null
              ? null
              : Decimal.max(dec(row.home_on_hand), new Decimal(0)).toFixed(),
        };
      }),
      locations: rows
        .filter((row) => row.kind === 'total')
        .map((row) => ({
          warehouseId: int(row.warehouse_id),
          warehouseName: scalar(row.warehouse_name),
          warehouseKind: scalar(row.warehouse_kind),
          count: int(row.n),
        }))
        .sort(
          (a, b) =>
            a.warehouseKind.localeCompare(b.warehouseKind) ||
            a.warehouseName.localeCompare(b.warehouseName),
        ),
    };
  }
}

/** A timestamptz column as ISO text (node-postgres may give a Date). */
function timeText(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(scalar(value)).toISOString();
}

/**
 * The locations out of stock now: zero today and an outgoing movement there, the last of which
 * took it to zero. `back_at` is always null.
 */
function currentSql(): SQL {
  return sql`periods AS (
      SELECT w.warehouse_id, w.product_id, last.posted_at AS out_at,
             NULL::timestamptz AS back_at, last.doc_type AS out_doc_type
        FROM watched w
        CROSS JOIN LATERAL (
          SELECT l.posted_at, l.doc_type FROM public.stock_ledger l
           WHERE l.product_id = w.product_id AND l.warehouse_id = w.warehouse_id
             AND l.qty_base < 0
           ORDER BY l.id DESC LIMIT 1) last
       WHERE w.on_hand = 0)`;
}

/**
 * Every period out of stock that began in the last `days` days, and when it ended. The window's
 * movements are netted per document (a move between two shelves of one warehouse nets to zero and
 * is dropped); the balance after each is today's less everything after it.
 */
function historySql(days: number): SQL {
  return sql`moves AS (
      SELECT l.warehouse_id, l.product_id, l.doc_type, l.doc_id, l.posted_at,
             max(l.id) AS last_id, sum(l.qty_base) AS net
        FROM public.stock_ledger l
        JOIN watched w ON w.warehouse_id = l.warehouse_id AND w.product_id = l.product_id
       WHERE l.posted_at >= now() - make_interval(days => ${days}::int)
       GROUP BY l.warehouse_id, l.product_id, l.doc_type, l.doc_id, l.posted_at
      HAVING sum(l.qty_base) <> 0),
    balances AS (
      SELECT m.*,
             w.on_hand - coalesce(sum(m.net) OVER (
               PARTITION BY m.warehouse_id, m.product_id ORDER BY m.posted_at DESC, m.last_id DESC
               ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS after
        FROM moves m
        JOIN watched w ON w.warehouse_id = m.warehouse_id AND w.product_id = m.product_id),
    events AS (
      SELECT b.*, b.after - b.net AS before FROM balances b
       WHERE (b.after <= 0 AND b.after - b.net > 0) OR (b.after > 0 AND b.after - b.net <= 0)),
    ordered AS (
      SELECT e.*, lead(e.posted_at) OVER (
               PARTITION BY e.warehouse_id, e.product_id ORDER BY e.posted_at, e.last_id) AS next_at
        FROM events e),
    periods AS (
      SELECT o.warehouse_id, o.product_id, o.posted_at AS out_at, o.next_at AS back_at,
             o.doc_type AS out_doc_type
        FROM ordered o
       WHERE o.after <= 0)`;
}
