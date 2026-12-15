CREATE TABLE "pos_sale_tombstones" (
	"edge_node_id" bigint NOT NULL,
	"client_id" uuid NOT NULL,
	"sale_id" bigint NOT NULL,
	"number" text NOT NULL,
	"receipt_type" text NOT NULL,
	"customer_tin" text,
	"consumer_no" text,
	"total" numeric(14, 2) NOT NULL,
	"vat_total" numeric(14, 2) NOT NULL,
	"deleted_by" bigint NOT NULL,
	"deleted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_sale_tombstones_edge_node_id_client_id_pk" PRIMARY KEY("edge_node_id","client_id")
);
--> statement-breakpoint
ALTER TABLE "pos_sale_tombstones" ADD CONSTRAINT "pos_sale_tombstones_edge_node_id_pos_edge_nodes_id_fk" FOREIGN KEY ("edge_node_id") REFERENCES "public"."pos_edge_nodes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_sale_tombstones" ADD CONSTRAINT "pos_sale_tombstones_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pos_sale_tombstones_sale" ON "pos_sale_tombstones" USING btree ("sale_id");--> statement-breakpoint
-- ADR-0367 (owner 2026-12-15): a till's sale deleted at the office leaves every table and ledger
-- for «Архив», as a goods receipt does (ADR-0362): nothing is reversed. Only its key stays, in
-- `pos_sale_tombstones`, written once, so that the edge can never bring it back.
REVOKE UPDATE, DELETE, TRUNCATE ON "pos_sale_tombstones" FROM app;
--> statement-breakpoint
-- The tenders and the bonus card's points are append-only for every other path; a row goes only
-- while `bto.purge` is on (ADR-0362 #5), which only `purge_pos_sale` below turns on.
DROP TRIGGER pos_tenders_no_update_delete ON pos_tenders;
--> statement-breakpoint
CREATE TRIGGER pos_tenders_no_update_delete BEFORE UPDATE OR DELETE ON pos_tenders
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete_unless_purged();
--> statement-breakpoint
DROP TRIGGER pos_loyalty_entries_no_update_delete ON pos_loyalty_entries;
--> statement-breakpoint
CREATE TRIGGER pos_loyalty_entries_no_update_delete BEFORE UPDATE OR DELETE ON pos_loyalty_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete_unless_purged();
--> statement-breakpoint
-- Deletes a till's sale with every row it wrote: its lines, tenders, the shelf's shortfalls, the
-- camera check, the bonus card's part and points (the member's balance and lifetime spend lose
-- them), and its stock ledger rows. The goods come back onto the shelves they left: each bin and
-- warehouse balance gains what the sale took, and where the balance comes back above zero a cost
-- layer holds the pieces again at the cost they left at, dated when they were sold (ADR-0268: the
-- open layers hold what is on hand, a negative balance none). A QPay invoice it used keeps its
-- till's uuid (it is never used twice) and loses the sale's id. Refused (POS_SALE_LINKED) for a
-- return, a sale on credit, one a return or an office return names, one partner vouchers paid, and
-- one whose shortfall was adjusted in before ADR-0341: the service names the reason first. Returns
-- a whole copy of the deleted rows, for the archive.
CREATE FUNCTION purge_pos_sale(p_id bigint) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_copy jsonb;
  r record;
  v_before numeric;
  v_after numeric;
  v_add numeric;
BEGIN
  PERFORM 1 FROM pos_sales WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pos sale % not found', p_id USING ERRCODE = 'no_data_found';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_sales s WHERE s.id = p_id
                AND (s.kind <> 'SALE' OR s.invoice_id IS NOT NULL OR s.credit_total <> 0))
     OR EXISTS (SELECT 1 FROM pos_sales s WHERE s.refunds_sale_id = p_id)
     OR EXISTS (SELECT 1 FROM pos_office_returns o WHERE o.sale_id = p_id)
     OR EXISTS (SELECT 1 FROM pos_vouchers v WHERE v.sale_id = p_id)
     OR EXISTS (SELECT 1 FROM pos_sale_vouchers v WHERE v.sale_id = p_id)
     OR EXISTS (SELECT 1 FROM pos_shortfalls f WHERE f.sale_id = p_id AND f.adjustment_id IS NOT NULL) THEN
    RAISE EXCEPTION 'POS_SALE_LINKED' USING ERRCODE = 'P0001';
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
  RETURN v_copy;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION purge_pos_sale(bigint) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION purge_pos_sale(bigint) TO app;
