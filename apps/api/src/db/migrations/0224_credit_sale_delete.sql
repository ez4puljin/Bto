-- ADR-0370 (owner 2026-12-16): a till's sale sold on credit is deleted as any other (ADR-0367): the
-- invoice it made goes with it, its lines and the customer app's reminders of it. The books' part
-- leaves first, through `fin.purge_documents`. `purge_pos_sale` is the function of migration 0220
-- with the invoice added; it still refuses (POS_SALE_LINKED) an invoice that is not this sale's own
-- (an order's, a voucher partner's), one that is voided, settled, credited, returned or waived, one
-- whose own e-Barimt is not cancelled, and one the books still hold. The open amount is checked as
-- "not below the credit": the nightly reconcile writes the till party's item (ADR-0300) into a
-- partly-credit invoice's mirror; what settles it is refused by `fin.purge_documents`.
CREATE OR REPLACE FUNCTION purge_pos_sale(p_id bigint) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_copy jsonb;
  v_invoice bigint;
  r record;
  v_before numeric;
  v_after numeric;
  v_add numeric;
BEGIN
  SELECT invoice_id INTO v_invoice FROM pos_sales WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pos sale % not found', p_id USING ERRCODE = 'no_data_found';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_sales s WHERE s.id = p_id
                AND (s.kind <> 'SALE' OR (s.invoice_id IS NULL) <> (s.credit_total = 0)))
     OR EXISTS (SELECT 1 FROM pos_sales s WHERE s.refunds_sale_id = p_id)
     OR EXISTS (SELECT 1 FROM pos_office_returns o WHERE o.sale_id = p_id)
     OR EXISTS (SELECT 1 FROM pos_vouchers v WHERE v.sale_id = p_id)
     OR EXISTS (SELECT 1 FROM pos_sale_vouchers v WHERE v.sale_id = p_id)
     OR EXISTS (SELECT 1 FROM pos_shortfalls f WHERE f.sale_id = p_id AND f.adjustment_id IS NOT NULL) THEN
    RAISE EXCEPTION 'POS_SALE_LINKED' USING ERRCODE = 'P0001';
  END IF;
  IF v_invoice IS NOT NULL THEN
    PERFORM 1 FROM invoices WHERE id = v_invoice FOR UPDATE;
    IF NOT EXISTS (SELECT 1 FROM invoices i JOIN pos_sales s ON s.invoice_id = i.id
                    WHERE s.id = p_id AND i.id = v_invoice AND i.order_id IS NULL
                      AND i.order_number = s.number AND i.customer_id = s.customer_id
                      AND i.total = s.total AND i.status = 'ISSUED' AND i.open_amount >= s.credit_total)
       OR EXISTS (SELECT 1 FROM invoice_lines l WHERE l.invoice_id = v_invoice
                     AND (l.order_line_id IS NOT NULL OR l.returned_base <> 0))
       OR EXISTS (SELECT 1 FROM pos_sales s WHERE s.invoice_id = v_invoice AND s.id <> p_id)
       OR EXISTS (SELECT 1 FROM credit_notes c WHERE c.invoice_id = v_invoice)
       OR EXISTS (SELECT 1 FROM customer_returns c WHERE c.invoice_id = v_invoice)
       OR EXISTS (SELECT 1 FROM vat_waivers w WHERE w.invoice_id = v_invoice)
       OR EXISTS (SELECT 1 FROM pos_sale_vouchers v WHERE v.invoice_id = v_invoice)
       OR EXISTS (SELECT 1 FROM customer_notifications n WHERE n.invoice_id = v_invoice AND n.order_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM ebarimt_receipts eb WHERE eb.source_system = 'BTO' AND eb.source_doc_type = 'SALES_INVOICE'
                     AND eb.source_doc_id = v_invoice::text AND eb.status <> 'CANCELLED')
       OR EXISTS (SELECT 1 FROM fin.documents d JOIN fin.source_systems y ON y.id = d.source_system_id
                   WHERE y.code = 'BTO' AND d.source_doc_type = 'SALES_INVOICE' AND d.source_doc_id = v_invoice::text) THEN
      RAISE EXCEPTION 'POS_SALE_LINKED' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  -- The balances in the posting's lock order: the warehouse rows, then the bin rows, by key.
  PERFORM 1 FROM warehouse_stock w
   WHERE EXISTS (SELECT 1 FROM stock_ledger l
                  WHERE l.doc_type = 'POS' AND l.doc_id = p_id AND l.warehouse_id = w.warehouse_id
                    AND l.product_id = w.product_id AND l.lot_id IS NOT DISTINCT FROM w.lot_id)
   ORDER BY w.warehouse_id, w.product_id, w.lot_id NULLS FIRST
     FOR UPDATE;
  PERFORM 1 FROM bin_stock b
   WHERE EXISTS (SELECT 1 FROM stock_ledger l
                  WHERE l.doc_type = 'POS' AND l.doc_id = p_id AND l.warehouse_id = b.warehouse_id
                    AND l.bin_id = b.bin_id AND l.product_id = b.product_id
                    AND l.lot_id IS NOT DISTINCT FROM b.lot_id)
   ORDER BY b.warehouse_id, b.bin_id, b.product_id, b.lot_id NULLS FIRST
     FOR UPDATE;
  SELECT jsonb_build_object(
      'sale', (SELECT to_jsonb(s) FROM pos_sales s WHERE s.id = p_id),
      'lines', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.line_no), '[]'::jsonb) FROM pos_sale_lines x WHERE x.sale_id = p_id),
      'tenders', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.tender_no), '[]'::jsonb) FROM pos_tenders x WHERE x.sale_id = p_id),
      'shortfalls', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id), '[]'::jsonb) FROM pos_shortfalls x WHERE x.sale_id = p_id),
      'review', (SELECT to_jsonb(x) FROM pos_sale_reviews x WHERE x.sale_id = p_id),
      'loyalty', (SELECT to_jsonb(x) FROM pos_sale_loyalty x WHERE x.sale_id = p_id),
      'loyaltyEntries', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id), '[]'::jsonb) FROM pos_loyalty_entries x WHERE x.sale_id = p_id),
      'qpayInvoices', (SELECT coalesce(jsonb_agg(x.id ORDER BY x.id), '[]'::jsonb) FROM pos_qpay_invoices x WHERE x.used_by_sale_id = p_id),
      'invoice', (SELECT to_jsonb(x) FROM invoices x WHERE x.id = v_invoice),
      'invoiceLines', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.line_no), '[]'::jsonb) FROM invoice_lines x WHERE x.invoice_id = v_invoice),
      'invoiceNotifications', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id), '[]'::jsonb) FROM customer_notifications x WHERE x.invoice_id = v_invoice),
      'stockLedger', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id), '[]'::jsonb) FROM stock_ledger x WHERE x.doc_type = 'POS' AND x.doc_id = p_id),
      'stockValue', (SELECT coalesce(round(sum(-x.qty_base * x.unit_cost), 2), 0) FROM stock_ledger x WHERE x.doc_type = 'POS' AND x.doc_id = p_id))
    INTO v_copy;
  -- The goods come back, per warehouse balance (q < 0: what the sale took; v its value, < 0).
  FOR r IN
    SELECT l.warehouse_id, l.product_id, l.lot_id, sum(l.qty_base) AS q,
           coalesce(sum(l.qty_base) FILTER (WHERE b.sellable), 0) AS sq,
           sum(l.qty_base * l.unit_cost) AS v, min(l.posted_at) AS at, min(l.doc_line_id) AS line_id
      FROM stock_ledger l JOIN bins b ON b.id = l.bin_id
     WHERE l.doc_type = 'POS' AND l.doc_id = p_id
     GROUP BY l.warehouse_id, l.product_id, l.lot_id
     ORDER BY l.warehouse_id, l.product_id, l.lot_id NULLS FIRST
  LOOP
    SELECT w.on_hand INTO v_before FROM warehouse_stock w
     WHERE w.warehouse_id = r.warehouse_id AND w.product_id = r.product_id
       AND w.lot_id IS NOT DISTINCT FROM r.lot_id;
    v_before := coalesce(v_before, 0);
    v_after := v_before - r.q;
    v_add := greatest(v_after, 0) - greatest(v_before, 0);
    IF v_add > 0 THEN
      INSERT INTO stock_cost_layers (warehouse_id, product_id, lot_id, received_at, source_doc_type,
                                     source_doc_id, source_doc_line_id, unit_cost, qty_in, qty_left)
      VALUES (r.warehouse_id, r.product_id, r.lot_id, r.at, 'POS', p_id, r.line_id,
              CASE WHEN r.q <> 0 THEN greatest(round(r.v / r.q, 4), 0) ELSE 0 END, v_add, v_add);
    END IF;
    UPDATE warehouse_stock w
       SET on_hand = v_after,
           sellable_on_hand = w.sellable_on_hand - r.sq,
           avg_cost = CASE WHEN v_after > 0
                           THEN coalesce(round((SELECT sum(c.qty_left * c.unit_cost) FROM stock_cost_layers c
                                                 WHERE c.warehouse_id = r.warehouse_id AND c.product_id = r.product_id
                                                   AND c.lot_id IS NOT DISTINCT FROM r.lot_id AND c.qty_left > 0)
                                               / v_after, 4), w.avg_cost)
                           ELSE w.avg_cost END,
           updated_at = now()
     WHERE w.warehouse_id = r.warehouse_id AND w.product_id = r.product_id
       AND w.lot_id IS NOT DISTINCT FROM r.lot_id;
  END LOOP;
  UPDATE bin_stock b SET on_hand = b.on_hand - l.q, updated_at = now()
    FROM (SELECT warehouse_id, bin_id, product_id, lot_id, sum(qty_base) AS q FROM stock_ledger
           WHERE doc_type = 'POS' AND doc_id = p_id GROUP BY 1, 2, 3, 4) l
   WHERE b.warehouse_id = l.warehouse_id AND b.bin_id = l.bin_id AND b.product_id = l.product_id
     AND b.lot_id IS NOT DISTINCT FROM l.lot_id AND l.q <> 0;
  -- The bonus card: the member's balance and lifetime spend lose what this sale gave and took.
  UPDATE pos_loyalty_members m
     SET balance = m.balance - e.points,
         lifetime_spend = greatest(m.lifetime_spend - e.spend, 0),
         updated_at = now()
    FROM (SELECT member_id, sum(points) AS points, sum(spend_delta) AS spend
            FROM pos_loyalty_entries WHERE sale_id = p_id GROUP BY member_id) e
   WHERE m.id = e.member_id;
  UPDATE pos_qpay_invoices SET used_by_sale_id = NULL, updated_at = now() WHERE used_by_sale_id = p_id;
  PERFORM set_config('bto.purge', 'on', true);
  DELETE FROM stock_ledger WHERE doc_type = 'POS' AND doc_id = p_id;
  DELETE FROM pos_tenders WHERE sale_id = p_id;
  DELETE FROM pos_loyalty_entries WHERE sale_id = p_id;
  PERFORM set_config('bto.purge', 'off', true);
  DELETE FROM pos_sale_loyalty WHERE sale_id = p_id;
  DELETE FROM pos_sale_reviews WHERE sale_id = p_id;
  DELETE FROM pos_shortfalls WHERE sale_id = p_id;
  DELETE FROM pos_sale_lines WHERE sale_id = p_id;
  DELETE FROM pos_sales WHERE id = p_id;
  IF v_invoice IS NOT NULL THEN
    DELETE FROM customer_notifications WHERE invoice_id = v_invoice;
    DELETE FROM invoice_lines WHERE invoice_id = v_invoice;
    DELETE FROM invoices WHERE id = v_invoice;
  END IF;
  RETURN v_copy;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION purge_pos_sale(bigint) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION purge_pos_sale(bigint) TO app;
