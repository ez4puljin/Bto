import { Inject, Injectable } from '@nestjs/common';
import { type SQL, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import {
  type AuthContext,
  AuditQueryService,
  AuditService,
  UserNamesService,
} from '../../identity';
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
  /** Base units, a return negative. */
  qty: string;
  /** As invoiced, taxes included; a return negative. */
  sales: string;
}

/** One product's sales (base units, as invoiced with VAT); under «ХТ бишээр» per order author too. */
export interface SupplierSalesProduct {
  productId: number;
  sku: string;
  name: string;
  unit: string | null;
  /** «ХТ бишээр»: who wrote the order; null with `app` false when unknown. */
  creatorId: number | null;
  creatorName: string | null;
  /** «ХТ бишээр»: an order of the customer app. */
  app: boolean;
  qty: string;
  sales: string;
}

/** One product of one transfer into a hall: the received count at its unit price. */
export interface SupplierSalesMove {
  transferId: number;
  number: string | null;
  date: string;
  sourceWarehouse: string | null;
  destWarehouse: string | null;
  productId: number;
  sku: string;
  name: string;
  unit: string | null;
  /** Received (confirmed) in base units. */
  qty: string;
  /** Per base unit: the cost it moved at, else the last receipt price (Bto, then Erkhet). */
  unitPrice: string | null;
  /** Null without `reports.margins.view`. */
  amount: string | null;
}

export interface SupplierSalesTotals {
  qty: string;
  sales: string;
}

export interface SupplierSalesReport extends DateRange {
  supplier: SupplierSalesName | null;
  reps: SupplierSalesName[];
  repDocuments: SupplierSalesDocument[];
  repDocumentsTotal: string;
  repDocumentsQty: string;
  repProducts: SupplierSalesProduct[];
  repProductsTotals: SupplierSalesTotals;
  otherProducts: SupplierSalesProduct[];
  otherProductsTotals: SupplierSalesTotals;
  moves: SupplierSalesMove[];
  movesTotals: SupplierSalesTotals;
  truncated: boolean;
}

/** The page's tabs, each its own PDF. */
export const SUPPLIER_SALES_TABS = [
  'repDocuments',
  'repProducts',
  'otherProducts',
  'moves',
] as const;
export type SupplierSalesTab = (typeof SUPPLIER_SALES_TABS)[number];

/** What a PDF was made of: the tab, whether summed by product, and the page's filters. */
export interface SupplierSalesPdfInput extends SupplierSalesFilter {
  tab: SupplierSalesTab;
  byProduct: boolean;
}

/** One downloaded PDF: who, when, with which conditions (names as they were then). */
export interface SupplierSalesPdf {
  id: number;
  downloadedAt: Date;
  userId: number | null;
  userName: string;
  from: string;
  to: string;
  tab: SupplierSalesTab;
  byProduct: boolean;
  supplierId: number | null;
  supplierName: string | null;
  /** The rep chosen by hand; null when the staff-app settings gave the reps. */
  repUserId: number | null;
  repNames: string[];
}

/**
 * The downloads live in the append-only audit log, not in a table of their own: nobody can change
 * or remove one, and `audit_log_entity_idx` reads them newest first.
 */
const PDF_ENTITY = 'report_pdf';
const PDF_ENTITY_ID = 'supplier-sales';

type PdfSnapshot = Omit<SupplierSalesPdf, 'id' | 'downloadedAt' | 'userId' | 'userName'>;

const MAX_ROWS = 3_000;

const ids = (list: readonly number[]): string => `{${list.join(',')}}`;

const ofSupplier = (product: SQL, supplierId: number): SQL =>
  sql`EXISTS (SELECT 1 FROM public.product_suppliers ps
               WHERE ps.product_id = ${product} AND ps.is_main AND ps.supplier_id = ${supplierId})`;

/**
 * The wholesale lines of `reporting.sales_lines` — the same documents and the same author — at the
 * amount on the invoice, taxes included (owner 2026-12-22 «Нийлбэр дүн зөв бодогддог байх»): these
 * papers are held against invoices and Milko's own ERP, where VAT is inside the price; the view
 * only has the net amount.
 */
const WHOLESALE_LINES = sql`(
  SELECT 'INVOICE'::text AS doc_kind, i.id AS doc_id, i.number AS doc_number, i.order_id,
         i.invoice_date AS day, o.channel, i.customer_id, il.product_id,
         CASE WHEN o.channel = 'CUSTOMER_APP' THEN NULL ELSE coalesce(o.created_by, i.created_by) END
           AS rep_user_id,
         il.qty_base, il.total AS sales
    FROM public.invoices i
    JOIN public.invoice_lines il ON il.invoice_id = i.id
    LEFT JOIN public.sales_orders o ON o.id = i.order_id
   WHERE i.status = 'ISSUED'
     AND NOT EXISTS (SELECT 1 FROM public.pos_sales ps WHERE ps.invoice_id = i.id)
  UNION ALL
  SELECT 'CREDIT_NOTE', cn.id, cn.number, i.order_id, cn.note_date, o.channel, cn.customer_id,
         cnl.product_id,
         CASE WHEN o.channel = 'CUSTOMER_APP' THEN NULL ELSE coalesce(o.created_by, i.created_by) END,
         -cnl.qty_base, -cnl.total
    FROM public.credit_notes cn
    JOIN public.credit_note_lines cnl ON cnl.credit_note_id = cn.id
    JOIN public.invoices i ON i.id = cn.invoice_id
    LEFT JOIN public.sales_orders o ON o.id = i.order_id
   WHERE NOT EXISTS (SELECT 1 FROM public.pos_sales ps WHERE ps.credit_note_id = cn.id))`;

/** A product's code, name and base unit for the rows of `g` (column `product_id`). */
const PRODUCT_JOIN = sql`JOIN public.products p ON p.id = g.product_id
  LEFT JOIN public.product_units pu
    ON pu.product_id = p.id AND pu.is_base AND pu.superseded_by IS NULL
  LEFT JOIN public.uoms u ON u.id = pu.uom_id`;

/**
 * «Тайлан → Милко нийлүүлэгч» (owner 2026-12-21): one supplier and its rep on one page, for a day
 * or a period — what the rep sold, by document and by product; the supplier's products sold by
 * anyone else, by product and order author; and the supplier's products moved into the
 * supermarket's halls (warehouses of kind STORE) by transfer, at their unit price. Wholesale only:
 * the tills are left out altogether (owner «Касс борлуулалтын холбоотой бүх мэдээллийг хасна»),
 * and so are receipts. The same lines as «Борлуулалт /Бараагаар/», but with VAT (`WHOLESALE_LINES`);
 * `reports.view` reads it.
 */
@Injectable()
export class SupplierSalesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly history: AuditQueryService,
    private readonly names: UserNamesService,
  ) {}

  /** Records one downloaded PDF (owner 2026-12-22 «Хэн хэзээ ямар нөхцөлтэй pdf татсан»). */
  async recordPdf(actor: AuthContext, input: SupplierSalesPdfInput): Promise<void> {
    const range = checkedRange(input.from, input.to);
    const supplier = await this.supplier(input.supplierId);
    const reps = supplier ? await this.reps(supplier, input.repUserId) : [];
    const after: PdfSnapshot = {
      from: range.from,
      to: range.to,
      tab: input.tab,
      byProduct: input.byProduct,
      supplierId: supplier?.id ?? null,
      supplierName: supplier?.name ?? null,
      repUserId: input.repUserId ?? null,
      repNames: reps.map((rep) => rep.name),
    };
    await inTransaction(this.db, (tx) =>
      this.audit.record(tx, actor, {
        action: 'PDF_DOWNLOADED',
        entity: PDF_ENTITY,
        entityId: PDF_ENTITY_ID,
        after,
      }),
    );
  }

  /** The downloaded PDFs, newest first. */
  async pdfs(
    cursor?: string,
    limit?: number,
  ): Promise<{ data: SupplierSalesPdf[]; nextCursor: string | null }> {
    const page = await this.history.entriesOf({
      targets: [{ entity: PDF_ENTITY, ids: [PDF_ENTITY_ID] }],
      ...(cursor ? { cursor } : {}),
      ...(limit ? { limit } : {}),
    });
    const names = await this.names.namesOf(
      page.data.flatMap((row) => (row.actorId === null ? [] : [row.actorId])),
    );
    return {
      data: page.data.map((row) => ({
        ...(row.after as PdfSnapshot),
        id: row.id,
        downloadedAt: row.occurredAt,
        userId: row.actorId,
        userName: (row.actorId === null ? null : names.get(row.actorId)) ?? row.actorUsername ?? '',
      })),
      nextCursor: page.nextCursor,
    };
  }

  async report(filter: SupplierSalesFilter, margins: boolean): Promise<SupplierSalesReport> {
    const range = checkedRange(filter.from, filter.to);
    const supplier = await this.supplier(filter.supplierId);
    const reps = supplier ? await this.reps(supplier, filter.repUserId) : [];
    const repIds = reps.map((rep) => rep.id);
    const period = sql`m.day BETWEEN ${range.from}::date AND ${range.to}::date AND m.product_id IS NOT NULL`;
    const byRep = sql`m.rep_user_id = ANY(${ids(repIds)}::bigint[])`;
    const notByRep = repIds.length
      ? sql`(m.rep_user_id IS NULL OR NOT m.rep_user_id = ANY(${ids(repIds)}::bigint[]))`
      : sql`TRUE`;
    const [documents, repProducts, otherProducts, moves] = await Promise.all([
      repIds.length ? this.documents(sql`${period} AND ${byRep}`) : [],
      repIds.length ? this.products(sql`${period} AND ${byRep}`, false) : [],
      supplier
        ? this.products(
            sql`${period} AND ${notByRep} AND ${ofSupplier(sql`m.product_id`, supplier.id)}`,
            true,
          )
        : [],
      supplier ? this.moves(range, supplier.id, margins) : [],
    ]);
    const truncated = [documents, repProducts, otherProducts, moves].some(
      (rows) => rows.length > MAX_ROWS,
    );
    const repDocuments = documents.slice(0, MAX_ROWS);
    const keptMoves = moves.slice(0, MAX_ROWS);
    return {
      ...range,
      supplier,
      reps,
      repDocuments,
      repDocumentsTotal: money(repDocuments.reduce((sum, doc) => sum.plus(doc.sales), dec(0))),
      repDocumentsQty: repDocuments.reduce((sum, doc) => sum.plus(doc.qty), dec(0)).toFixed(3),
      repProducts: repProducts.slice(0, MAX_ROWS),
      repProductsTotals: totalsOf(repProducts.slice(0, MAX_ROWS)),
      otherProducts: otherProducts.slice(0, MAX_ROWS),
      otherProductsTotals: totalsOf(otherProducts.slice(0, MAX_ROWS)),
      moves: keptMoves,
      movesTotals: {
        qty: keptMoves.reduce((sum, move) => sum.plus(move.qty), dec(0)).toFixed(3),
        sales: money(keptMoves.reduce((sum, move) => sum.plus(move.amount ?? 0), dec(0))),
      },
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
               WHERE a.deleted_at IS NULL
                 AND a.title ILIKE ${`%${word.replace(/[%_\\]/g, '\\$&')}%`}
               ORDER BY u.id`,
    );
    return rows.map((row) => ({ id: int(row.id), name: textOrNull(row.name) ?? '' }));
  }

  private async documents(where: SQL): Promise<SupplierSalesDocument[]> {
    const rows = await rowsOf(
      this.db,
      sql`SELECT m.doc_kind, m.doc_id, m.doc_number, m.day, m.order_id, o.number AS order_number,
                 m.customer_id, c.name AS customer_name, count(*) AS lines,
                 sum(m.qty_base) AS qty, sum(m.sales) AS sales
            FROM ${WHOLESALE_LINES} m
            LEFT JOIN public.sales_orders o ON o.id = m.order_id
            LEFT JOIN public.customers c ON c.id = m.customer_id
           WHERE ${where}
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
      qty: dec(row.qty).toFixed(3),
      sales: money(dec(row.sales)),
    }));
  }

  /** The sales lines of `where` (alias `m`) by product, and by the order's author with `byCreator`. */
  private async products(where: SQL, byCreator: boolean): Promise<SupplierSalesProduct[]> {
    const creator = byCreator ? sql`m.rep_user_id` : sql`NULL::bigint`;
    const app = byCreator ? sql`(m.channel = 'CUSTOMER_APP')` : sql`FALSE`;
    const rows = await rowsOf(
      this.db,
      sql`WITH g AS (
            SELECT m.product_id, ${creator} AS creator_id, ${app} AS app,
                   sum(m.qty_base) AS qty, sum(m.sales) AS sales
              FROM ${WHOLESALE_LINES} m WHERE ${where}
             GROUP BY 1, 2, 3)
          SELECT g.*, p.sku, p.name, u.name AS unit, cu.full_name AS creator_name
            FROM g ${PRODUCT_JOIN}
            LEFT JOIN public.users cu ON cu.id = g.creator_id
           ORDER BY ${byCreator ? sql`g.app, cu.full_name NULLS LAST, ` : sql``}g.sales DESC, p.sku
           LIMIT ${MAX_ROWS + 1}`,
    );
    return rows.map((row) => ({
      productId: int(row.product_id),
      sku: textOrNull(row.sku) ?? '',
      name: textOrNull(row.name) ?? '',
      unit: textOrNull(row.unit),
      creatorId: intOrNull(row.creator_id),
      creatorName: textOrNull(row.creator_name),
      app: row.app === true,
      qty: dec(row.qty).toFixed(3),
      sales: money(dec(row.sales)),
    }));
  }

  /**
   * The supplier's products received into the halls by transfer in the period, one row per
   * transfer and product: the received count (`TRANSFER_IN`) at the cost it moved at, or — when
   * that cost is zero — the product's last Bto receipt price, then Erkhet's (ADR-0365's sources).
   */
  private async moves(
    range: DateRange,
    supplierId: number,
    margins: boolean,
  ): Promise<SupplierSalesMove[]> {
    const rows = await rowsOf(
      this.db,
      sql`WITH g AS (
            SELECT l.doc_id, l.product_id, min(l.effective_date) AS day, min(l.warehouse_id) AS dest,
                   sum(l.qty_base) AS qty, sum(l.qty_base * l.unit_cost) AS cost
              FROM public.stock_ledger l
             WHERE l.movement_type = 'TRANSFER_IN' AND l.doc_type = 'TR'
               AND l.warehouse_id IN (SELECT id FROM public.warehouses WHERE kind = 'STORE')
               AND l.effective_date BETWEEN ${range.from}::date AND ${range.to}::date
               AND ${ofSupplier(sql`l.product_id`, supplierId)}
             GROUP BY l.doc_id, l.product_id)
          SELECT g.*, t.number, sw.name AS source_name, dw.name AS dest_name,
                 p.sku, p.name, u.name AS unit,
                 CASE WHEN g.cost > 0 THEN round(g.cost / nullif(g.qty, 0), 4)
                      ELSE coalesce(r.unit_cost, e.unit_price) END AS unit_price
            FROM g ${PRODUCT_JOIN}
            LEFT JOIN public.transfers t ON t.id = g.doc_id
            LEFT JOIN public.warehouses sw ON sw.id = t.source_warehouse_id
            LEFT JOIN public.warehouses dw ON dw.id = g.dest
            LEFT JOIN LATERAL (
              SELECT r.unit_cost FROM public.stock_ledger r
               WHERE r.product_id = g.product_id AND r.movement_type = 'RECEIPT' AND r.unit_cost > 0
               ORDER BY r.effective_date DESC, r.id DESC LIMIT 1) r ON true
            LEFT JOIN public.erkhet_last_receipt_prices e ON e.product_id = g.product_id
           ORDER BY g.day, t.number, p.sku
           LIMIT ${MAX_ROWS + 1}`,
    );
    return rows.map((row) => {
      const qty = dec(row.qty);
      // The unit price is a cost: none without `reports.margins.view`.
      const price =
        !margins || row.unit_price === null || row.unit_price === undefined
          ? null
          : // Whole möngö, as shown: the count times the printed price is the printed amount.
            dec(money(dec(row.unit_price)));
      return {
        transferId: int(row.doc_id),
        number: textOrNull(row.number),
        date: dateText(row.day) ?? '',
        sourceWarehouse: textOrNull(row.source_name),
        destWarehouse: textOrNull(row.dest_name),
        productId: int(row.product_id),
        sku: textOrNull(row.sku) ?? '',
        name: textOrNull(row.name) ?? '',
        unit: textOrNull(row.unit),
        qty: qty.toFixed(3),
        unitPrice: price ? money(price) : null,
        amount: price ? money(qty.times(price)) : null,
      };
    });
  }
}

function totalsOf(rows: readonly SupplierSalesProduct[]): SupplierSalesTotals {
  return {
    qty: rows.reduce((total, row) => total.plus(row.qty), dec(0)).toFixed(3),
    sales: money(rows.reduce((total, row) => total.plus(row.sales), dec(0))),
  };
}
