import { sql } from 'drizzle-orm';

/**
 * The wholesale lines of `reporting.sales_lines` — the same documents and the same author — at the
 * amount on the invoice, taxes included (owner 2026-12-22 «Нийлбэр дүн зөв бодогддог байх»): the
 * papers are held against invoices, where VAT is inside the price; the view only has the net
 * amount. `at` is when the document was written, for a comparison up to the same hour.
 */
export const WHOLESALE_LINES = sql`(
  SELECT 'INVOICE'::text AS doc_kind, i.id AS doc_id, i.number AS doc_number, i.order_id,
         i.invoice_date AS day, i.created_at AS at, o.channel, il.warehouse_id, i.customer_id,
         il.product_id,
         CASE WHEN o.channel = 'CUSTOMER_APP' THEN NULL ELSE coalesce(o.created_by, i.created_by) END
           AS rep_user_id,
         il.qty_base, il.total AS sales
    FROM public.invoices i
    JOIN public.invoice_lines il ON il.invoice_id = i.id
    LEFT JOIN public.sales_orders o ON o.id = i.order_id
   WHERE i.status = 'ISSUED'
     AND NOT EXISTS (SELECT 1 FROM public.pos_sales ps WHERE ps.invoice_id = i.id)
  UNION ALL
  SELECT 'CREDIT_NOTE', cn.id, cn.number, i.order_id, cn.note_date, cn.created_at, o.channel,
         coalesce(cn.warehouse_id, il.warehouse_id), cn.customer_id, cnl.product_id,
         CASE WHEN o.channel = 'CUSTOMER_APP' THEN NULL ELSE coalesce(o.created_by, i.created_by) END,
         -cnl.qty_base, -cnl.total
    FROM public.credit_notes cn
    JOIN public.credit_note_lines cnl ON cnl.credit_note_id = cn.id
    JOIN public.invoices i ON i.id = cn.invoice_id
    LEFT JOIN public.invoice_lines il ON il.id = cnl.invoice_line_id
    LEFT JOIN public.sales_orders o ON o.id = i.order_id
   WHERE NOT EXISTS (SELECT 1 FROM public.pos_sales ps WHERE ps.credit_note_id = cn.id))`;
