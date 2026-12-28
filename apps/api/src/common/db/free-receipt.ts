import { type SQL, sql } from 'drizzle-orm';

/**
 * The same receipt flag for movement history and stock reports. A later costing can change the
 * original flag in either direction. Read one version per posted line so re-costing never
 * multiplies quantities, and fall back to the receipt until its first costing. Only the
 * document's signed product lines net the original receipt against all its reversed bin legs.
 * The line's id decides, not its warehouse: awaited goods come in at TRANSIT and are costed where
 * they lie by then (ADR-0421).
 */
export function freeReceipt(
  alias: 'l' | 'stock_ledger',
  mode: 'incoming' | 'net' = 'incoming',
): SQL<boolean> {
  const l = sql.identifier(alias);
  const incoming = sql`${l}.movement_type = 'RECEIPT' AND ${l}.qty_base > 0`;
  const movement =
    mode === 'net'
      ? sql`(${incoming}) OR (${l}.movement_type = 'RECEIPT_REVERSAL' AND ${l}.qty_base < 0)`
      : incoming;
  return sql<boolean>`CASE WHEN ${l}.doc_type = 'GR' AND (${movement}) THEN coalesce(
    (SELECT v.free_goods FROM public.stock_valuation_adjustments v
      WHERE v.doc_type = 'GR' AND v.doc_id = ${l}.doc_id AND v.doc_line_id = ${l}.doc_line_id
        AND v.product_id = ${l}.product_id
      ORDER BY v.version DESC LIMIT 1),
    (SELECT r.free_goods FROM public.goods_receipt_lines r
      WHERE r.id = ${l}.doc_line_id AND r.receipt_id = ${l}.doc_id
        AND r.product_id = ${l}.product_id),
    false) ELSE false END`;
}
