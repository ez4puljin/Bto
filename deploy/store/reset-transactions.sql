-- Clears the centre's transactions and keeps its master data (owner 2026-12-01, «Бүгдийг цэвэрлэх»:
-- the system had done no real business; the books start again on FIFO alone, ADR-0268, ADR-0269).
-- Run only by deploy/store/reset-transactions.sh, as the superuser, in ONE transaction, with the
-- api and the worker stopped and a backup taken.
--
-- Cleared: every document of stock, sales, purchasing, the tills, money, payroll and the books,
-- their numbers, balances, cost layers and the activity tied to them. Kept: products, prices,
-- customers, suppliers, warehouses and bins, staff and rights, settings, the chart of accounts,
-- the fiscal periods, the tills and their links, HR (attendance, requests, messages), chats, calls,
-- the expiry register, the audit log. Also cleared: notifications, stock problem sheets, imports,
-- expiry markdowns, the receipt events of base prices (the prices stay). The list is the store seed's «documents» class (apps/api/src/db/store-seed/
-- manifest.ts) less HR's attendance and requests; a test keeps the two in step.

\set ON_ERROR_STOP on

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_shifts WHERE closed_at IS NULL) THEN
    RAISE EXCEPTION 'a till shift is still open: close every shift first';
  END IF;
END $$;

-- Skips the append-only triggers and the foreign-key triggers for this transaction only; the
-- check at the end proves that no kept row points at a cleared one.
SET LOCAL session_replication_role = replica;

CREATE TEMP TABLE reset_tables (name regclass PRIMARY KEY) ON COMMIT DROP;
INSERT INTO reset_tables
SELECT to_regclass(t) FROM unnest(ARRAY[
  -- stock
  'public.stock_ledger', 'public.stock_reservations', 'public.stock_valuation_adjustments',
  'public.stock_cost_layers', 'public.stock_fifo_changeover', 'public.bin_stock',
  'public.warehouse_stock', 'public.lots', 'public.stock_snapshot_daily',
  'public.stock_snapshot_bin_monthly', 'public.reconciliation_runs',
  'public.adjustments', 'public.adjustment_lines', 'public.bin_moves', 'public.bin_move_lines',
  'public.transfers', 'public.transfer_lines', 'public.transfer_requests',
  'public.goods_receipts', 'public.goods_receipt_lines', 'public.goods_receipt_confirmations',
  'public.goods_receipt_discounts', 'public.goods_receipt_discount_lines',
  'public.goods_receipt_revisions',
  'public.receipt_note_readings', 'public.receipt_note_reading_pages',
  'public.goods_issues', 'public.goods_issue_lines', 'public.goods_issue_confirmations',
  'public.goods_issue_revisions',
  'public.stocktakes', 'public.stocktake_bins', 'public.stocktake_lines',
  'public.stock_count_sessions', 'public.stock_count_entries', 'public.stock_count_lines',
  'public.stock_count_refreshes', 'public.stock_count_refresh_lines',
  'public.stock_count_refresh_docs', 'public.stock_count_participants',
  'public.stock_problem_sheets', 'public.stock_problem_sheet_lines',
  'public.stock_problem_resolutions', 'public.import_jobs', 'public.import_rows',
  'public.import_documents',
  -- expiry markdowns and the receipt lines the register learnt from (the register stays)
  'public.expiry_markdowns', 'public.expiry_markdown_balances', 'public.expiry_markdown_stops',
  'public.expiry_sale_allocations', 'public.expiry_sale_exceptions', 'public.expiry_item_sources',
  -- purchasing
  'public.purchase_orders', 'public.purchase_order_lines', 'public.purchase_order_suppliers',
  'public.purchase_order_loads', 'public.purchase_order_load_lines',
  'public.purchase_order_invoice_checks', 'public.purchase_order_skips',
  'public.supplier_orderer_history',
  -- sales
  'public.sales_orders', 'public.sales_order_lines', 'public.sales_order_line_parts',
  'public.sales_order_excluded_lines', 'public.sales_order_picks', 'public.sales_order_loads',
  'public.sales_order_changes', 'public.sales_stage_moves', 'public.order_status_events',
  'public.sales_pick_batches',
  'public.sales_transfer_correction_lines', 'public.sales_transfer_corrections',
  'public.rep_visits', 'public.rep_collections', 'public.vat_waivers', 'public.journal_corrections',
  'public.invoices', 'public.invoice_lines', 'public.credit_notes', 'public.credit_note_lines',
  'public.user_notifications', 'public.customer_notifications', 'public.erxes_deals',
  -- money and receipts
  'public.bank_statements', 'public.bank_statement_lines', 'public.ebarimt_receipts',
  'public.ebarimt_check_receipt_links', 'public.finance_reconcile_runs',
  -- the tills
  'public.pos_loyalty_entries', 'public.pos_shifts', 'public.pos_sales', 'public.pos_sale_lines',
  'public.pos_sale_loyalty', 'public.pos_sale_vouchers', 'public.pos_tenders', 'public.pos_voids',
  'public.pos_void_lines', 'public.pos_day_counts', 'public.pos_shortfalls',
  'public.pos_stock_out_charges', 'public.pos_stock_decisions', 'public.pos_stock_charges',
  'public.pos_sync_rejections', 'public.pos_voucher_batches', 'public.pos_vouchers',
  'public.pos_qpay_invoices', 'public.store_sales_plans',
  -- payroll (it posts to the books)
  'public.payroll_advances', 'public.payroll_runs', 'public.payroll_lines',
  'public.payroll_line_items', 'public.payroll_line_adjustments', 'public.payroll_source_settlements',
  -- numbers, queues and replays
  'public.number_sequences', 'public.idempotency_keys', 'public.print_jobs', 'public.price_label_prints',
  'public.erkhet_sync_runs', 'public.erkhet_sync_items',
  -- the books
  'fin.documents', 'fin.journal_entries', 'fin.journal_lines', 'fin.open_items', 'fin.allocations',
  'fin.party_balances', 'fin.number_counters', 'fin.intake_requests', 'fin.intake_attempts',
  'fin.reconcile_runs'
]) AS t
WHERE to_regclass(t) IS NOT NULL;

-- Partitions (the ledger's months) go with their parent.
INSERT INTO reset_tables
SELECT i.inhrelid::regclass FROM pg_inherits i JOIN reset_tables r ON r.name = i.inhparent
ON CONFLICT DO NOTHING;

DO $$
DECLARE
  t regclass;
  n bigint;
BEGIN
  FOR t IN SELECT name FROM reset_tables r JOIN pg_class c ON c.oid = r.name
            WHERE c.relkind = 'r' ORDER BY name::text LOOP
    EXECUTE format('DELETE FROM %s', t);
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n > 0 THEN RAISE NOTICE 'cleared % rows of %', n, t; END IF;
  END LOOP;
END $$;

-- Kept rows that pointed at cleared documents: bins a stocktake held, calls about an order, and
-- the base prices with the receipt events that set them (the prices stay).
UPDATE bins SET status = 'ACTIVE', locked_by_stocktake_id = NULL WHERE locked_by_stocktake_id IS NOT NULL;
UPDATE phone_calls SET sales_order_id = NULL WHERE sales_order_id IS NOT NULL;
UPDATE base_price_states s
   SET last_receipt_id = NULL, last_receipt_posted_at = NULL,
       last_event_id = CASE WHEN (SELECT e.kind FROM base_price_events e WHERE e.id = s.last_event_id) = 'MANUAL'
                            THEN s.last_event_id END
 WHERE s.last_receipt_id IS NOT NULL OR s.last_event_id IS NOT NULL;
DELETE FROM base_price_events WHERE receipt_id IS NOT NULL;

-- Queued jobs about the cleared documents (receipts to send, prints, postings).
DO $$
BEGIN
  IF to_regclass('pgboss.job') IS NOT NULL THEN
    DELETE FROM pgboss.job WHERE state IN ('created', 'retry', 'active');
  END IF;
END $$;

-- No kept row may point at a cleared one: the whole transaction rolls back otherwise.
DO $$
DECLARE
  fk record;
  bad boolean;
BEGIN
  FOR fk IN
    SELECT c.conname, c.conrelid::regclass AS child, c.confrelid::regclass AS parent,
           (SELECT string_agg(format('%I', a.attname), ', ' ORDER BY k.ord)
              FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS cols,
           (SELECT string_agg(format('%I', a.attname), ', ' ORDER BY k.ord)
              FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum) AS refs
      FROM pg_constraint c
     WHERE c.contype = 'f'
       AND c.confrelid IN (SELECT name FROM reset_tables)
       AND c.conrelid NOT IN (SELECT name FROM reset_tables)
       AND NOT EXISTS (SELECT 1 FROM pg_inherits i WHERE i.inhrelid = c.conrelid)
  LOOP
    EXECUTE format(
      'SELECT EXISTS (SELECT 1 FROM %s x WHERE (%s) IS NOT NULL AND NOT EXISTS (SELECT 1 FROM %s p WHERE (p.%s) = (x.%s)))',
      fk.child, fk.cols, fk.parent, replace(fk.refs, ', ', ', p.'), replace(fk.cols, ', ', ', x.'))
      INTO bad;
    IF bad THEN
      RAISE EXCEPTION 'kept rows of % still point at cleared rows of % (%)', fk.child, fk.parent, fk.conname;
    END IF;
  END LOOP;
END $$;
