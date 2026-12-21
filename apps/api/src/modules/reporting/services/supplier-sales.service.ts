import { Inject, Injectable } from '@nestjs/common';
import { type SQL, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { checkedRange, type DateRange } from './report-periods';
import { dateText, dec, int, intOrNull, money, rowsOf, textOrNull } from './report-sql';

/**
 * The supplier whose report the menu «Милко нийлүүлэгч» opens when none is chosen (owner
 * 2026-12-21: «Зөвхөн милко нийлүүлэгч тайлан»): the first main supplier whose name starts so.
 */
export const DEFAULT_SUPPLIER_NAME = 'Милко';

export interface SupplierSalesFilter {
  from: string;
  to: string;
  /** The supplier whose products are counted (main supplier, ADR-0098 #4); Милко by default. */
  supplierId?: number;
  /** The supplier's rep («ХТ»); by default the staff whose staff-app setting names the supplier. */
  repUserId?: number;
}

export interface SupplierSalesName {
  id: number;
  name: string;
}

/** One sales document the rep took (an order's invoice, its return). */
export interface SupplierSalesDocument {
  kind: 'INVOICE' | 'CREDIT_NOTE';
  id: number;
  number: string | null;
  date: string;
  orderId: number | null;
  orderNumber: string | null;
  customerId: number | null;
  customerName: string | null;
  /** Product lines on the document. */
  lines: number;
  /** Net of VAT and city tax, a return negative. */
  sales: string;
}

/** One product's figures of a section (quantities in base units, amounts net of VAT). */
export interface SupplierSalesProduct {
  productId: number;
  sku: string;
  name: string;
  unit: string | null;
  qty: string;
  sales: string;
  /** «Бусад борлуулалт»: of the above, the wholesale orders and the tills. */
  wholesaleQty: string;
  wholesaleSales: string;
  posQty: string;
  posSales: string;
  /** «Супермаркет»: what came into the halls by transfer, by receipt, by conversion. */
  transferQty: string;
  receiptQty: string;
  conversionQty: string;
  /** In the halls now. */
  hallStock: string;
}

export interface SupplierSalesTotals {
  qty: string;
  sales: string;
  wholesaleSales: string;
  posSales: string;
}

export interface SupplierSalesReport extends DateRange {
  supplier: SupplierSalesName | null;
  reps: SupplierSalesName[];
  repDocuments: SupplierSalesDocument[];
  repDocumentsTotal: string;
  repProducts: SupplierSalesProduct[];
  repProductsTotals: SupplierSalesTotals;
  otherProducts: SupplierSalesProduct[];
  otherProductsTotals: SupplierSalesTotals;
  storeProducts: SupplierSalesProduct[];
  storeProductsTotals: SupplierSalesTotals;
  truncated: boolean;
}

const MAX_ROWS = 3_000;

/** Who took the order behind a sales line: the order's author, the till's cashier (alias `m`). */
const CREATOR = sql`CASE WHEN m.source = 'POS'
    THEN (SELECT ps.cashier_user_id FROM public.pos_sales ps WHERE ps.id = m.doc_id)
    ELSE m.rep_user_id END`;

const ids = (list: readonly number[]): string => `{${list.join(',')}}`;

const ofSupplier = (product: SQL, supplierId: number): SQL =>
  sql`EXISTS (SELECT 1 FROM public.product_suppliers ps
               WHERE ps.product_id = ${product} AND ps.is_main AND ps.supplier_id = ${supplierId})`;

/** A product's code, name and base unit for the rows of `g` (column `product_id`). */
const PRODUCT_JOIN = sql`JOIN public.products p ON p.id = g.product_id
  LEFT JOIN public.product_units pu
    ON pu.product_id = p.id AND pu.is_base AND pu.superseded_by IS NULL
  LEFT JOIN public.uoms u ON u.id = pu.uom_id`;

/**
 * «Тайлан → Милко нийлүүлэгч» (owner 2026-12-21): one supplier and its rep on one page, for a day
 * or a period — what the rep sold, by document and by product; the supplier's products sold by
 * anyone else (other staff's orders, the customer app, the tills), by product; and the supplier's
 * products that went into the supermarket's halls (warehouses of kind STORE), with the halls'
 * till sales and stock. Sales from `reporting.sales_lines` like «Борлуулалт /Бараагаар/», net of
 * VAT; no costs, so `reports.view` reads it.
 */
@Injectable()
export class SupplierSalesService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async report(filter: SupplierSalesFilter): Promise<SupplierSalesReport> {
    const range = checkedRange(filter.from, filter.to);
    const supplier = await this.supplier(filter.supplierId);
    const reps = supplier ? await this.reps(supplier, filter.repUserId) : [];
    const repIds = reps.map((rep) => rep.id);
    const period = sql`m.day BETWEEN ${range.from}::date AND ${range.to}::date
      AND m.doc_kind <> 'COST_ADJ' AND m.product_id IS NOT NULL`;
    const byRep = repIds.length ? sql`(${CREATOR}) = ANY(${ids(repIds)}::bigint[])` : sql`FALSE`;
    const notByRep = repIds.length
      ? sql`((${CREATOR}) IS NULL OR NOT (${CREATOR}) = ANY(${ids(repIds)}::bigint[]))`
      : sql`TRUE`;
    const [documents, repProducts, otherProducts, storeProducts] = await Promise.all([
      repIds.length ? this.documents(sql`${period} AND ${byRep}`) : [],
      repIds.length ? this.products(sql`${period} AND ${byRep}`) : [],
      supplier
        ? this.products(
            sql`${period} AND ${notByRep} AND ${ofSupplier(sql`m.product_id`, supplier.id)}`,
          )
        : [],
      supplier ? this.store(range, supplier.id) : [],
    ]);
    const truncated = [documents, repProducts, otherProducts, storeProducts].some(
      (rows) => rows.length > MAX_ROWS,
    );
    const repDocuments = documents.slice(0, MAX_ROWS);
    return {
      ...range,
      supplier,
      reps,
      repDocuments,
      repDocumentsTotal: money(repDocuments.reduce((sum, doc) => sum.plus(doc.sales), dec(0))),
      repProducts: repProducts.slice(0, MAX_ROWS),
      repProductsTotals: totalsOf(repProducts),
      otherProducts: otherProducts.slice(0, MAX_ROWS),
      otherProductsTotals: totalsOf(otherProducts),
      storeProducts: storeProducts.slice(0, MAX_ROWS),
      storeProductsTotals: totalsOf(storeProducts),
      truncated,
    };
  }

  /** The chosen supplier, or the first main supplier named like `DEFAULT_SUPPLIER_NAME`. */
  private async supplier(id: number | undefined): Promise<SupplierSalesName | null> {
    const [row] = await rowsOf(
      this.db,
      id
        ? sql`SELECT id, name FROM public.suppliers WHERE id = ${id}`
        : sql`SELECT s.id, s.name FROM public.suppliers s
               WHERE s.name ILIKE ${`${DEFAULT_SUPPLIER_NAME}%`}
                 AND EXISTS (SELECT 1 FROM public.product_suppliers ps
                              WHERE ps.supplier_id = s.id AND ps.is_main)
               ORDER BY s.id LIMIT 1`,
    );
    return row ? { id: int(row.id), name: textOrNull(row.name) ?? '' } : null;
  }

  /**
   * The chosen rep, or the staff of the live staff-app settings (ADR-0164) whose title names the
   * supplier by its first word («ХТ Милко — Милко» for «Милко ХХК»).
   */
  private async reps(
    supplier: SupplierSalesName,
    id: number | undefined,
  ): Promise<SupplierSalesName[]> {
    const word = supplier.name.trim().split(/\s+/)[0] ?? supplier.name;
    const rows = await rowsOf(
      this.db,
      id
        ? sql`SELECT id, full_name AS name FROM public.users WHERE id = ${id}`
        : sql`SELECT DISTINCT u.id, u.full_name AS name
                FROM public.staff_app_assortments a
                JOIN public.staff_app_assortment_users au ON au.assortment_id = a.id
                JOIN public.users u ON u.id = au.user_id
               WHERE a.deleted_at IS NULL AND a.title ILIKE ${`%${word.replace(/[%_\\]/g, '\\$&')}%`}
               ORDER BY u.id`,
    );
    return rows.map((row) => ({ id: int(row.id), name: textOrNull(row.name) ?? '' }));
  }

  private async documents(where: SQL): Promise<SupplierSalesDocument[]> {
    const rows = await rowsOf(
      this.db,
      sql`SELECT m.doc_kind, m.doc_id, m.doc_number, m.day, m.order_id, o.number AS order_number,
                 m.customer_id, c.name AS customer_name, count(*) AS lines,
                 sum(m.net_sales) AS sales
            FROM reporting.sales_lines m
            LEFT JOIN public.sales_orders o ON o.id = m.order_id
            LEFT JOIN public.customers c ON c.id = m.customer_id
           WHERE ${where} AND m.source = 'WHOLESALE'
           GROUP BY m.doc_kind, m.doc_id, m.doc_number, m.day, m.order_id, o.number,
                    m.customer_id, c.name
           ORDER BY m.day, m.doc_number, m.doc_id
           LIMIT ${MAX_ROWS + 1}`,
    );
    return rows.map((row) => ({
      kind: row.doc_kind === 'CREDIT_NOTE' ? 'CREDIT_NOTE' : 'INVOICE',
      id: int(row.doc_id),
      number: textOrNull(row.doc_number),
      date: dateText(row.day) ?? '',
      orderId: intOrNull(row.order_id),
      orderNumber: textOrNull(row.order_number),
      customerId: intOrNull(row.customer_id),
      customerName: textOrNull(row.customer_name),
      lines: int(row.lines),
      sales: money(dec(row.sales)),
    }));
  }

  /** The sales lines of `where` (alias `m`) by product, the tills apart from the orders. */
  private async products(where: SQL): Promise<SupplierSalesProduct[]> {
    const rows = await rowsOf(
      this.db,
      sql`WITH g AS (
            SELECT m.product_id,
                   sum(m.qty_base) AS qty, sum(m.net_sales) AS sales,
                   coalesce(sum(m.qty_base) FILTER (WHERE m.source = 'WHOLESALE'), 0) AS w_qty,
                   coalesce(sum(m.net_sales) FILTER (WHERE m.source = 'WHOLESALE'), 0) AS w_sales,
                   coalesce(sum(m.qty_base) FILTER (WHERE m.source = 'POS'), 0) AS p_qty,
                   coalesce(sum(m.net_sales) FILTER (WHERE m.source = 'POS'), 0) AS p_sales
              FROM reporting.sales_lines m WHERE ${where}
             GROUP BY m.product_id)
          SELECT g.*, p.sku, p.name, u.name AS unit FROM g ${PRODUCT_JOIN}
           ORDER BY g.sales DESC, p.sku
           LIMIT ${MAX_ROWS + 1}`,
    );
    return rows.map((row) =>
      productRow(row, {
        qty: row.qty,
        sales: row.sales,
        wholesaleQty: row.w_qty,
        wholesaleSales: row.w_sales,
        posQty: row.p_qty,
        posSales: row.p_sales,
      }),
    );
  }

  /**
   * The supplier's products that came into the halls in the period (transfers in, receipts at
   * the hall and their reversals, conversions in), with the halls' till sales of the period and
   * their stock now; a product with only sales or only stock is listed too.
   */
  private async store(range: DateRange, supplierId: number): Promise<SupplierSalesProduct[]> {
    const rows = await rowsOf(
      this.db,
      sql`WITH halls AS (SELECT id FROM public.warehouses WHERE kind = 'STORE'),
          i AS (
            SELECT l.product_id,
                   sum(l.qty_base) FILTER (WHERE l.movement_type = 'TRANSFER_IN') AS t_qty,
                   sum(l.qty_base) FILTER (WHERE l.movement_type IN ('RECEIPT', 'RECEIPT_REVERSAL'))
                     AS r_qty,
                   sum(l.qty_base) FILTER (WHERE l.movement_type = 'CONVERSION_IN') AS c_qty
              FROM public.stock_ledger l
             WHERE l.warehouse_id IN (SELECT id FROM halls)
               AND l.effective_date BETWEEN ${range.from}::date AND ${range.to}::date
               AND l.movement_type IN ('TRANSFER_IN', 'RECEIPT', 'RECEIPT_REVERSAL', 'CONVERSION_IN')
               AND ${ofSupplier(sql`l.product_id`, supplierId)}
             GROUP BY l.product_id),
          s AS (
            SELECT m.product_id, sum(m.qty_base) AS qty, sum(m.net_sales) AS sales
              FROM reporting.sales_lines m
             WHERE m.source = 'POS' AND m.warehouse_id IN (SELECT id FROM halls)
               AND m.day BETWEEN ${range.from}::date AND ${range.to}::date
               AND ${ofSupplier(sql`m.product_id`, supplierId)}
             GROUP BY m.product_id),
          k AS (
            SELECT ws.product_id, sum(ws.on_hand) AS on_hand
              FROM public.warehouse_stock ws
             WHERE ws.warehouse_id IN (SELECT id FROM halls)
               AND ${ofSupplier(sql`ws.product_id`, supplierId)}
             GROUP BY ws.product_id HAVING sum(ws.on_hand) <> 0),
          g AS (
            SELECT ids.product_id, i.t_qty, i.r_qty, i.c_qty, s.qty AS p_qty, s.sales AS p_sales,
                   k.on_hand
              FROM (SELECT product_id FROM i UNION SELECT product_id FROM s
                    UNION SELECT product_id FROM k) ids
              LEFT JOIN i ON i.product_id = ids.product_id
              LEFT JOIN s ON s.product_id = ids.product_id
              LEFT JOIN k ON k.product_id = ids.product_id)
          SELECT g.*, p.sku, p.name, u.name AS unit FROM g ${PRODUCT_JOIN}
           ORDER BY coalesce(g.t_qty, 0) + coalesce(g.r_qty, 0) + coalesce(g.c_qty, 0) DESC,
                    coalesce(g.p_sales, 0) DESC, p.sku
           LIMIT ${MAX_ROWS + 1}`,
    );
    return rows.map((row) => {
      const received = dec(row.t_qty).plus(dec(row.r_qty)).plus(dec(row.c_qty));
      return productRow(row, {
        qty: received.toFixed(3),
        sales: row.p_sales,
        posQty: row.p_qty,
        posSales: row.p_sales,
        transferQty: row.t_qty,
        receiptQty: row.r_qty,
        conversionQty: row.c_qty,
        hallStock: row.on_hand,
      });
    });
  }
}

type Figures = Partial<
  Record<
    | 'qty'
    | 'sales'
    | 'wholesaleQty'
    | 'wholesaleSales'
    | 'posQty'
    | 'posSales'
    | 'transferQty'
    | 'receiptQty'
    | 'conversionQty'
    | 'hallStock',
    unknown
  >
>;

const QTY_KEYS = [
  'qty',
  'wholesaleQty',
  'posQty',
  'transferQty',
  'receiptQty',
  'conversionQty',
  'hallStock',
] as const;
const MONEY_KEYS = ['sales', 'wholesaleSales', 'posSales'] as const;

function productRow(row: Record<string, unknown>, figures: Figures): SupplierSalesProduct {
  const out = {
    productId: int(row.product_id),
    sku: textOrNull(row.sku) ?? '',
    name: textOrNull(row.name) ?? '',
    unit: textOrNull(row.unit),
  } as SupplierSalesProduct;
  for (const key of QTY_KEYS) out[key] = dec(figures[key]).toFixed(3);
  for (const key of MONEY_KEYS) out[key] = money(dec(figures[key]));
  return out;
}

function totalsOf(rows: readonly SupplierSalesProduct[]): SupplierSalesTotals {
  const sum = (key: 'qty' | 'sales' | 'wholesaleSales' | 'posSales') =>
    rows.slice(0, MAX_ROWS).reduce((total, row) => total.plus(row[key]), dec(0));
  return {
    qty: sum('qty').toFixed(3),
    sales: money(sum('sales')),
    wholesaleSales: money(sum('wholesaleSales')),
    posSales: money(sum('posSales')),
  };
}
