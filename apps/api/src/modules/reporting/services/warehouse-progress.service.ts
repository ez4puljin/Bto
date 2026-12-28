import { Inject, Injectable } from '@nestjs/common';
import type { SalesProgressPeriod } from '@tugeel/shared/pos';
import { addDays, businessDate, businessDateTime } from '@tugeel/shared/time';
import { type SQL, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inCategory } from './book-sql';
import { type DateRange, daysIn } from './report-periods';
import {
  allOf,
  dateText,
  dec,
  int,
  intOrNull,
  money,
  rowsOf,
  type SqlRow,
  textOrNull,
} from './report-sql';
import {
  earlierStart,
  progressComparison,
  type ProgressComparison,
  progressDays,
} from './warehouse-progress-periods';
import { WHOLESALE_LINES } from './wholesale-lines';

export interface WarehouseProgressFilter {
  period: SalesProgressPeriod;
  warehouseId?: number;
  /** The products' main supplier (ADR-0098 #4). */
  supplierId?: number;
  /** Who took the order («ХТ»). */
  repUserId?: number;
  customerId?: number;
  /** A category and everything under it. */
  categoryId?: number;
  /** Also the products (the report of one supplier, rep, customer or category). */
  products?: boolean;
}

/** Sales as invoiced, VAT in, returns taken off. */
export interface ProgressFigure {
  sales: string;
  /** Of `sales`: the days that are compared (all of them unless the history is shorter). */
  comparable: string | null;
  /** The same days a week or a month earlier; null when Bto has nothing to compare with. */
  previous: string | null;
}

export interface ProgressCounted extends ProgressFigure {
  /** Sales documents of the period. */
  orders: number;
  /** Customers who bought in the period. */
  customers: number;
}

export interface ProgressName {
  id: number;
  name: string;
}

export interface ProgressCategory extends ProgressFigure {
  id: number | null;
  name: string | null;
  /** The group above it; null for a top-level category. */
  parentId: number | null;
  parentName: string | null;
}

export interface ProgressWarehouse extends ProgressCounted {
  id: number;
  name: string;
  /** By point; the chart's columns. */
  sold: string[];
  /** The earlier period under the same points; null where Bto has no such day. */
  previousSold: (string | null)[];
  categories: ProgressCategory[];
}

export interface ProgressSupplier extends ProgressFigure {
  id: number | null;
  name: string | null;
}

export interface ProgressRep extends ProgressCounted {
  /** Null for the customer app's orders and for an unknown author. */
  userId: number | null;
  app: boolean;
  name: string | null;
  position: string | null;
}

export interface ProgressCustomer extends ProgressFigure {
  id: number;
  name: string;
  orders: number;
}

export interface ProgressProduct extends ProgressFigure {
  id: number;
  sku: string;
  name: string;
  unit: string | null;
  /** Base units, returns taken off. */
  qty: string;
}

export interface WarehouseProgress extends DateRange {
  at: Date;
  period: SalesProgressPeriod;
  /** The first day of Bto's wholesale sales. */
  since: string | null;
  comparison: {
    /** The first day of the period that is compared. */
    currentFrom: string;
    from: string;
    to: string;
    /** `HH:mm`: the last day is compared up to this hour; null for whole days. */
    until: string | null;
  } | null;
  filter: {
    warehouse: ProgressName | null;
    supplier: ProgressName | null;
    rep: ProgressName | null;
    customer: ProgressName | null;
    category: ProgressName | null;
  };
  totals: ProgressCounted;
  /** Hours `00`–`23` for TODAY, else days. */
  points: string[];
  /** Every warehouse that sold, whatever `warehouseId` says: the page chooses among them. */
  warehouses: ProgressWarehouse[];
  categories: ProgressCategory[];
  suppliers: ProgressSupplier[];
  reps: ProgressRep[];
  customers: ProgressCustomer[];
  products: ProgressProduct[];
}

/** A list keeps this many rows, the largest of either period first. */
const MAX_ROWS = 1_000;

const TZ = sql`'Asia/Ulaanbaatar'`;
const within = (column: SQL, range: DateRange) =>
  sql`${column} BETWEEN ${range.from}::date AND ${range.to}::date`;

const SALES = sql`coalesce(sum(m.sales) FILTER (WHERE m.cur), 0)`;
/** The period, its compared days and the earlier ones, over the lines `m`. */
const FIGURES = sql`${SALES} AS sales,
  coalesce(sum(m.sales) FILTER (WHERE m.cmp), 0) AS comparable,
  coalesce(sum(m.sales) FILTER (WHERE m.prev), 0) AS previous`;
const COUNTS = sql`count(DISTINCT m.doc_id) FILTER (WHERE m.cur AND m.doc_kind = 'INVOICE') AS orders,
  count(DISTINCT m.customer_id) FILTER (WHERE m.cur AND m.doc_kind = 'INVOICE') AS customers`;
const LARGEST = sql`greatest(${SALES}, coalesce(sum(m.sales) FILTER (WHERE m.prev), 0)) DESC`;

/**
 * «Агуулахын борлуулалтын биелэлт» (ADR-0427): the wholesale sales by warehouse, category,
 * supplier, order author and customer, each against the same days before, and with a filter the
 * report behind one of them. Amounts are the invoices' (`WHOLESALE_LINES`, VAT in), as
 * «Борлуулалтын биелэлт» counts the tills; the tills are not in it. Read live, no costs.
 */
@Injectable()
export class WarehouseProgressService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async progress(
    filter: WarehouseProgressFilter,
    at: Date = new Date(),
  ): Promise<WarehouseProgress> {
    const today = businessDate(at);
    const time = businessDateTime(at).slice(11, 19);
    const [first] = await rowsOf(
      this.db,
      sql`SELECT i.invoice_date AS day FROM public.invoices i
           WHERE i.status = 'ISSUED'
             AND NOT EXISTS (SELECT 1 FROM public.pos_sales ps WHERE ps.invoice_id = i.id)
           ORDER BY i.invoice_date LIMIT 1`,
    );
    const since = dateText(first?.day);
    const range = progressDays(filter.period, today);
    const comparison = progressComparison(filter.period, today, since);
    const earlier = earlierStart(filter.period, range.from);
    const lines = linesSql(filter, range, comparison, time);
    const chosen = filter.warehouseId ? sql`m.warehouse_id = ${filter.warehouseId}` : sql`TRUE`;
    const point =
      filter.period === 'TODAY'
        ? sql`extract(hour FROM m.at AT TIME ZONE ${TZ})::int`
        : sql`CASE WHEN m.prev THEN m.day - ${earlier}::date
                   ELSE m.day - ${range.from}::date END`;
    const list = <T extends SqlRow>(select: SQL, joins: SQL, group: SQL) =>
      rowsOf<T>(
        this.db,
        sql`WITH m AS (${lines}) SELECT ${select}, ${FIGURES} FROM m ${joins}
             WHERE ${chosen} GROUP BY ${group} ORDER BY ${LARGEST}, 1 LIMIT ${MAX_ROWS}`,
      );
    const [totals, warehouses, cells, trend, categories, suppliers, reps, customers, products] =
      await Promise.all([
        rowsOf(
          this.db,
          sql`WITH m AS (${lines}) SELECT ${FIGURES}, ${COUNTS} FROM m WHERE ${chosen}`,
        ),
        rowsOf(
          this.db,
          sql`WITH m AS (${lines})
              SELECT w.id, w.name, ${FIGURES}, ${COUNTS}
                FROM m JOIN public.warehouses w ON w.id = m.warehouse_id
               GROUP BY w.id, w.name ORDER BY ${LARGEST}, w.id`,
        ),
        rowsOf(
          this.db,
          sql`WITH m AS (${lines})
              SELECT m.warehouse_id, k.id, k.name, k.parent_id, up.name AS parent_name, ${FIGURES}
                FROM m ${CATEGORY_JOIN}
               GROUP BY m.warehouse_id, k.id, k.name, k.parent_id, up.name ORDER BY ${LARGEST}, k.id`,
        ),
        rowsOf(
          this.db,
          sql`WITH m AS (${lines})
              SELECT m.warehouse_id, ${point} AS point, ${FIGURES}
                FROM m GROUP BY 1, 2`,
        ),
        list(
          sql`k.id, k.name, k.parent_id, up.name AS parent_name`,
          CATEGORY_JOIN,
          sql`k.id, k.name, k.parent_id, up.name`,
        ),
        list(
          sql`s.id, s.name`,
          sql`LEFT JOIN public.product_suppliers ps ON ps.product_id = m.product_id AND ps.is_main
              LEFT JOIN public.suppliers s ON s.id = ps.supplier_id`,
          sql`s.id, s.name`,
        ),
        list(
          sql`m.rep_user_id AS id, (m.rep_user_id IS NULL AND m.channel IS NOT DISTINCT FROM 'CUSTOMER_APP') AS app,
              u.full_name AS name, coalesce(p.name, e.position) AS position, ${COUNTS}`,
          sql`LEFT JOIN public.users u ON u.id = m.rep_user_id
              LEFT JOIN public.hr_employees e ON e.user_id = u.id
              LEFT JOIN public.hr_positions p ON p.id = e.position_id`,
          sql`m.rep_user_id, 2, u.full_name, p.name, e.position`,
        ),
        list(
          sql`c.id, c.name,
              count(DISTINCT m.doc_id) FILTER (WHERE m.cur AND m.doc_kind = 'INVOICE') AS orders`,
          sql`JOIN public.customers c ON c.id = m.customer_id`,
          sql`c.id, c.name`,
        ),
        filter.products
          ? list(
              sql`pr.id, pr.sku, pr.name, uom.name AS unit,
                  coalesce(sum(m.qty_base) FILTER (WHERE m.cur), 0) AS qty`,
              sql`JOIN public.products pr ON pr.id = m.product_id
                  LEFT JOIN public.product_units pu
                    ON pu.product_id = pr.id AND pu.is_base AND pu.superseded_by IS NULL
                  LEFT JOIN public.uoms uom ON uom.id = pu.uom_id`,
              sql`pr.id, pr.sku, pr.name, uom.name`,
            )
          : [],
      ]);

    const figure = (row: SqlRow | undefined): ProgressFigure => ({
      sales: money(dec(row?.sales)),
      comparable: comparison ? money(dec(row?.comparable)) : null,
      previous: comparison ? money(dec(row?.previous)) : null,
    });
    const counted = (row: SqlRow | undefined): ProgressCounted => ({
      ...figure(row),
      orders: intOrNull(row?.orders) ?? 0,
      customers: intOrNull(row?.customers) ?? 0,
    });
    const category = (row: SqlRow): ProgressCategory => ({
      id: intOrNull(row.id),
      name: textOrNull(row.name),
      parentId: intOrNull(row.parent_id),
      parentName: textOrNull(row.parent_name),
      ...figure(row),
    });

    const hours = filter.period === 'TODAY';
    const nowHour = Number.parseInt(time.slice(0, 2), 10);
    const sold = trend.map((row) => ({
      warehouseId: intOrNull(row.warehouse_id),
      point: int(row.point),
      sales: money(dec(row.sales)),
      previous: money(dec(row.previous)),
    }));
    // The columns: from 9 (or the first sale) to this hour, or every day of the period.
    const firstPoint = hours ? Math.min(9, nowHour, ...sold.map((cell) => cell.point)) : 0;
    const count = hours
      ? Math.max(nowHour, ...sold.map((cell) => cell.point)) - firstPoint + 1
      : daysIn(range);
    const columns = Array.from({ length: count }, (_, index) => firstPoint + index);
    const known = (index: number): boolean => {
      if (!comparison) return false;
      if (hours) return true;
      const day = addDays(earlier, index);
      return day >= comparison.previous.from && day <= comparison.previous.to;
    };
    const names = await this.names(filter);
    return {
      at,
      period: filter.period,
      ...range,
      since,
      comparison: comparison && {
        currentFrom: comparison.current.from,
        from: comparison.previous.from,
        to: comparison.previous.to,
        until: comparison.sameHour ? time.slice(0, 5) : null,
      },
      filter: names,
      totals: counted(totals[0]),
      points: columns.map((index) =>
        hours ? String(index).padStart(2, '0') : addDays(range.from, index),
      ),
      warehouses: warehouses.map((row): ProgressWarehouse => {
        const id = int(row.id);
        const own = new Map(
          sold.filter((cell) => cell.warehouseId === id).map((cell) => [cell.point, cell]),
        );
        return {
          id,
          name: textOrNull(row.name) ?? '',
          ...counted(row),
          sold: columns.map((index) => own.get(index)?.sales ?? '0.00'),
          previousSold: columns.map((index) =>
            known(index) ? (own.get(index)?.previous ?? '0.00') : null,
          ),
          categories: cells.filter((cell) => intOrNull(cell.warehouse_id) === id).map(category),
        };
      }),
      categories: categories.map(category),
      suppliers: suppliers.map((row) => ({
        id: intOrNull(row.id),
        name: textOrNull(row.name),
        ...figure(row),
      })),
      reps: reps.map((row) => ({
        userId: intOrNull(row.id),
        app: row.app === true,
        name: textOrNull(row.name),
        position: textOrNull(row.position),
        ...counted(row),
      })),
      customers: customers.map((row) => ({
        id: int(row.id),
        name: textOrNull(row.name) ?? '',
        orders: int(row.orders),
        ...figure(row),
      })),
      products: products.map((row) => ({
        id: int(row.id),
        sku: textOrNull(row.sku) ?? '',
        name: textOrNull(row.name) ?? '',
        unit: textOrNull(row.unit),
        qty: dec(row.qty).toFixed(3),
        ...figure(row),
      })),
    };
  }

  /** The names of what the report is narrowed to, whether or not it sold. */
  private async names(filter: WarehouseProgressFilter): Promise<WarehouseProgress['filter']> {
    const [row] = await rowsOf(
      this.db,
      sql`SELECT (SELECT name FROM public.warehouses WHERE id = ${filter.warehouseId ?? null}::bigint) AS warehouse,
                 (SELECT name FROM public.suppliers WHERE id = ${filter.supplierId ?? null}::bigint) AS supplier,
                 (SELECT full_name FROM public.users WHERE id = ${filter.repUserId ?? null}::bigint) AS rep,
                 (SELECT name FROM public.customers WHERE id = ${filter.customerId ?? null}::bigint) AS customer,
                 (SELECT name FROM public.categories WHERE id = ${filter.categoryId ?? null}::bigint) AS category`,
    );
    const named = (id: number | undefined, value: unknown): ProgressName | null => {
      const name = textOrNull(value);
      return id === undefined || name === null ? null : { id, name };
    };
    return {
      warehouse: named(filter.warehouseId, row?.warehouse),
      supplier: named(filter.supplierId, row?.supplier),
      rep: named(filter.repUserId, row?.rep),
      customer: named(filter.customerId, row?.customer),
      category: named(filter.categoryId, row?.category),
    };
  }
}

const CATEGORY_JOIN = sql`JOIN public.products cp ON cp.id = m.product_id
  LEFT JOIN public.categories k ON k.id = cp.category_id
  LEFT JOIN public.categories up ON up.id = k.parent_id`;

/** The wholesale lines of both periods with the marks `cur`, `cmp` and `prev`. */
function linesSql(
  filter: WarehouseProgressFilter,
  range: DateRange,
  comparison: ProgressComparison | null,
  time: string,
): SQL {
  const day = sql`l.day`;
  const current = within(day, range);
  const compared = comparison ? within(day, comparison.current) : sql`FALSE`;
  const earlier = comparison ? within(day, comparison.previous) : sql`FALSE`;
  const upToNow = comparison?.sameHour
    ? sql`(l.day < ${comparison.previous.to}::date OR (l.at AT TIME ZONE ${TZ})::time <= ${time}::time)`
    : null;
  return sql`SELECT l.*, (${current}) AS cur, (${compared}) AS cmp, (${earlier}) AS prev
     FROM ${WHOLESALE_LINES} l
    WHERE ${allOf([
      sql`l.product_id IS NOT NULL`,
      comparison ? sql`(${current} OR (${allOf([earlier, upToNow])}))` : current,
      filter.supplierId
        ? sql`EXISTS (SELECT 1 FROM public.product_suppliers fs
                       WHERE fs.product_id = l.product_id AND fs.is_main
                         AND fs.supplier_id = ${filter.supplierId})`
        : null,
      filter.repUserId ? sql`l.rep_user_id = ${filter.repUserId}` : null,
      filter.customerId ? sql`l.customer_id = ${filter.customerId}` : null,
      inCategory(sql`l.product_id`, filter.categoryId),
    ])}`;
}
