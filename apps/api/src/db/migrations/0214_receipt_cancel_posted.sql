-- ADR-0362: a posted document the owner deletes leaves every ledger at once, with every row it
-- wrote, and nothing is reversed. A whole copy of those rows waits in `archived_documents` («Архив»)
-- until it is deleted there for good; the audit log keeps a line of both steps. The append-only guards stay for every other path: a row of these ledgers is
-- deleted only while `bto.purge` is on, and only the two functions below turn it on. The app role
-- still has no DELETE on any of these tables, so setting the switch by hand deletes nothing.
CREATE FUNCTION forbid_update_delete_unless_purged() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('bto.purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'append-only table %.%: % is not allowed', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END $$;
--> statement-breakpoint
DROP TRIGGER stock_ledger_no_update_delete ON stock_ledger;
--> statement-breakpoint
CREATE TRIGGER stock_ledger_no_update_delete BEFORE UPDATE OR DELETE ON stock_ledger
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete_unless_purged();
--> statement-breakpoint
DROP TRIGGER stock_valuation_adjustments_no_update_delete ON stock_valuation_adjustments;
--> statement-breakpoint
CREATE TRIGGER stock_valuation_adjustments_no_update_delete BEFORE UPDATE OR DELETE ON stock_valuation_adjustments
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete_unless_purged();
--> statement-breakpoint
CREATE FUNCTION fin.forbid_update_delete_unless_purged() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('bto.purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'append-only table %.%: % is not allowed', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END $$;
--> statement-breakpoint
DROP TRIGGER journal_entries_append_only ON fin.journal_entries;
--> statement-breakpoint
CREATE TRIGGER journal_entries_append_only BEFORE UPDATE OR DELETE ON fin.journal_entries
  FOR EACH ROW EXECUTE FUNCTION fin.forbid_update_delete_unless_purged();
--> statement-breakpoint
DROP TRIGGER journal_lines_append_only ON fin.journal_lines;
--> statement-breakpoint
CREATE TRIGGER journal_lines_append_only BEFORE UPDATE OR DELETE ON fin.journal_lines
  FOR EACH ROW EXECUTE FUNCTION fin.forbid_update_delete_unless_purged();
--> statement-breakpoint
DROP TRIGGER documents_append_only ON fin.documents;
--> statement-breakpoint
CREATE TRIGGER documents_append_only BEFORE UPDATE OR DELETE ON fin.documents
  FOR EACH ROW EXECUTE FUNCTION fin.forbid_update_delete_unless_purged();
--> statement-breakpoint
DROP TRIGGER allocations_append_only ON fin.allocations;
--> statement-breakpoint
CREATE TRIGGER allocations_append_only BEFORE UPDATE OR DELETE ON fin.allocations
  FOR EACH ROW EXECUTE FUNCTION fin.forbid_update_delete_unless_purged();
--> statement-breakpoint
DROP TRIGGER intake_attempts_append_only ON fin.intake_attempts;
--> statement-breakpoint
CREATE TRIGGER intake_attempts_append_only BEFORE UPDATE OR DELETE ON fin.intake_attempts
  FOR EACH ROW EXECUTE FUNCTION fin.forbid_update_delete_unless_purged();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION fin.open_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('bto.purge', true) = 'on' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'fin.open_items rows are never deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.id, NEW.company_id, NEW.party_id, NEW.account_id, NEW.side, NEW.document_id,
      NEW.journal_line_id, NEW.source_system_id, NEW.group_ref, NEW.item_ref, NEW.item_date,
      NEW.amount)
     IS DISTINCT FROM
     (OLD.id, OLD.company_id, OLD.party_id, OLD.account_id, OLD.side, OLD.document_id,
      OLD.journal_line_id, OLD.source_system_id, OLD.group_ref, OLD.item_ref, OLD.item_date,
      OLD.amount) THEN
    RAISE EXCEPTION 'only the open amount (and the due date) of a fin.open_items row changes' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- A price event and a price state keep the receipt's id as history once the receipt is deleted
-- (the event carries the receipt's number itself): the prices it set are not taken back.
ALTER TABLE "base_price_events" DROP CONSTRAINT "base_price_events_receipt_id_goods_receipts_id_fk";
--> statement-breakpoint
ALTER TABLE "base_price_states" DROP CONSTRAINT "base_price_states_last_receipt_id_goods_receipts_id_fk";
--> statement-breakpoint
-- Deletes these documents of one company with their entries, lines, open items, allocations and
-- intake rows. Refused while one of them is settled against a document outside the set, is reversed
-- by one outside it, or lies in a month that is not open. Rewrites the balance cache of the (party, account)
-- pairs it touched and returns a whole copy of the rows it deleted, for the archive.
CREATE FUNCTION fin.purge_documents(p_company bigint, p_ids bigint[]) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, fin, pg_temp AS $$
DECLARE
  v_items bigint[];
  v_requests bigint[];
  v_pairs jsonb;
  v_copy jsonb;
BEGIN
  IF p_ids IS NULL OR cardinality(p_ids) = 0 THEN
    RETURN '[]'::jsonb;
  END IF;
  PERFORM 1 FROM fin.documents WHERE company_id = p_company AND id = ANY (p_ids) FOR UPDATE;
  IF EXISTS (SELECT 1 FROM fin.documents d JOIN fin.fiscal_periods p ON p.company_id = d.company_id AND p.id = d.period_id
              WHERE d.company_id = p_company AND d.id = ANY (p_ids) AND p.status <> 'OPEN') THEN
    RAISE EXCEPTION 'FIN_PERIOD_CLOSED' USING ERRCODE = 'P0001';
  END IF;
  SELECT coalesce(array_agg(i.id), '{}') INTO v_items
    FROM fin.open_items i WHERE i.company_id = p_company AND i.document_id = ANY (p_ids);
  IF EXISTS (SELECT 1 FROM fin.allocations a
              WHERE a.company_id = p_company
                AND (a.document_id = ANY (p_ids) OR a.debit_item_id = ANY (v_items) OR a.credit_item_id = ANY (v_items))
                AND NOT (a.document_id = ANY (p_ids) AND a.debit_item_id = ANY (v_items) AND a.credit_item_id = ANY (v_items))) THEN
    RAISE EXCEPTION 'FIN_PURGE_SETTLED' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM fin.documents d
              WHERE d.company_id = p_company AND d.reverses_document_id = ANY (p_ids) AND NOT d.id = ANY (p_ids))
     OR EXISTS (SELECT 1 FROM fin.journal_entries e JOIN fin.journal_entries o ON o.company_id = e.company_id AND o.id = e.reverses_id
                 WHERE e.company_id = p_company AND o.document_id = ANY (p_ids) AND NOT e.document_id = ANY (p_ids)) THEN
    RAISE EXCEPTION 'FIN_PURGE_REVERSED' USING ERRCODE = 'P0001';
  END IF;
  SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('partyId', i.party_id, 'accountId', i.account_id)), '[]'::jsonb)
    INTO v_pairs FROM fin.open_items i WHERE i.id = ANY (v_items);
  SELECT coalesce(array_agg(d.intake_request_id) FILTER (WHERE d.intake_request_id IS NOT NULL), '{}') INTO v_requests
    FROM fin.documents d WHERE d.company_id = p_company AND d.id = ANY (p_ids);
  SELECT jsonb_build_object(
      'documents', (SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.id), '[]'::jsonb) FROM fin.documents d
                     WHERE d.company_id = p_company AND d.id = ANY (p_ids)),
      'entries', (SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.id), '[]'::jsonb) FROM fin.journal_entries e
                   WHERE e.company_id = p_company AND e.document_id = ANY (p_ids)),
      'lines', (SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY l.id), '[]'::jsonb)
                  FROM fin.journal_lines l JOIN fin.journal_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
                 WHERE e.company_id = p_company AND e.document_id = ANY (p_ids)),
      'openItems', (SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.id), '[]'::jsonb) FROM fin.open_items i
                     WHERE i.id = ANY (v_items)),
      'allocations', (SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.id), '[]'::jsonb) FROM fin.allocations a
                       WHERE a.company_id = p_company AND a.document_id = ANY (p_ids)))
    INTO v_copy;
  PERFORM set_config('bto.purge', 'on', true);
  DELETE FROM fin.allocations a WHERE a.company_id = p_company AND a.document_id = ANY (p_ids);
  DELETE FROM fin.open_items i WHERE i.company_id = p_company AND i.id = ANY (v_items);
  DELETE FROM fin.journal_lines l USING fin.journal_entries e
   WHERE e.company_id = p_company AND e.document_id = ANY (p_ids) AND l.company_id = e.company_id AND l.entry_id = e.id;
  DELETE FROM fin.journal_entries e WHERE e.company_id = p_company AND e.document_id = ANY (p_ids);
  DELETE FROM fin.documents d WHERE d.company_id = p_company AND d.id = ANY (p_ids);
  DELETE FROM fin.intake_attempts t WHERE t.company_id = p_company AND t.request_id = ANY (v_requests);
  DELETE FROM fin.intake_requests r WHERE r.company_id = p_company AND r.id = ANY (v_requests);
  PERFORM set_config('bto.purge', 'off', true);
  -- The balance cache of each party the deleted items belonged to, from the items that stay.
  INSERT INTO fin.party_balances (company_id, party_id, account_id, open_debit, open_credit, oldest_due_date)
  SELECT p_company, (k->>'partyId')::bigint, (k->>'accountId')::bigint,
         coalesce(sum(i.open_amount) FILTER (WHERE i.side = 'DEBIT'), 0),
         coalesce(sum(i.open_amount) FILTER (WHERE i.side = 'CREDIT'), 0),
         min(i.due_date) FILTER (WHERE i.side = 'DEBIT' AND i.open_amount > 0)
    FROM jsonb_array_elements(v_pairs) k
    LEFT JOIN fin.open_items i ON i.company_id = p_company AND i.party_id = (k->>'partyId')::bigint
                              AND i.account_id = (k->>'accountId')::bigint
   GROUP BY 2, 3
  ON CONFLICT (company_id, party_id, account_id) DO UPDATE
    SET open_debit = excluded.open_debit, open_credit = excluded.open_credit,
        oldest_due_date = excluded.oldest_due_date, updated_at = now();
  RETURN v_copy;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION fin.purge_documents(bigint, bigint[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION fin.purge_documents(bigint, bigint[]) TO app;
--> statement-breakpoint
-- Deletes a goods receipt with every stock row it wrote and takes its goods off the balances.
-- Refused unless every piece it still holds is untouched: its cost layers hold exactly what its
-- ledger rows net to, and each bin still has them.
CREATE FUNCTION purge_goods_receipt(p_id bigint) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_copy jsonb;
BEGIN
  PERFORM 1 FROM goods_receipts WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'receipt % not found', p_id USING ERRCODE = 'no_data_found';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM (SELECT warehouse_id, product_id, lot_id, sum(qty_base) AS q FROM stock_ledger
             WHERE doc_type = 'GR' AND doc_id = p_id GROUP BY 1, 2, 3) l
      FULL JOIN (SELECT warehouse_id, product_id, lot_id, sum(qty_left) AS q FROM stock_cost_layers
                  WHERE source_doc_type = 'GR' AND source_doc_id = p_id GROUP BY 1, 2, 3) c
        ON c.warehouse_id = l.warehouse_id AND c.product_id = l.product_id AND c.lot_id IS NOT DISTINCT FROM l.lot_id
     WHERE coalesce(l.q, 0) <> coalesce(c.q, 0)) THEN
    RAISE EXCEPTION 'RECEIPT_GOODS_USED' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM (SELECT warehouse_id, bin_id, product_id, lot_id, sum(qty_base) AS q FROM stock_ledger
             WHERE doc_type = 'GR' AND doc_id = p_id GROUP BY 1, 2, 3, 4) l
      LEFT JOIN bin_stock b ON b.warehouse_id = l.warehouse_id AND b.bin_id = l.bin_id
                           AND b.product_id = l.product_id AND b.lot_id IS NOT DISTINCT FROM l.lot_id
     WHERE l.q > coalesce(b.on_hand, 0)) THEN
    RAISE EXCEPTION 'RECEIPT_GOODS_USED' USING ERRCODE = 'P0001';
  END IF;
  UPDATE bin_stock b SET on_hand = b.on_hand - l.q, updated_at = now()
    FROM (SELECT warehouse_id, bin_id, product_id, lot_id, sum(qty_base) AS q FROM stock_ledger
           WHERE doc_type = 'GR' AND doc_id = p_id GROUP BY 1, 2, 3, 4) l
   WHERE b.warehouse_id = l.warehouse_id AND b.bin_id = l.bin_id AND b.product_id = l.product_id
     AND b.lot_id IS NOT DISTINCT FROM l.lot_id AND l.q <> 0;
  -- The balance loses the pieces and exactly what their layers are worth, so the average of what
  -- stays is what it would have been without this receipt.
  UPDATE warehouse_stock w
     SET on_hand = w.on_hand - l.q,
         sellable_on_hand = w.sellable_on_hand - l.sq,
         avg_cost = CASE WHEN w.on_hand - l.q > 0 AND w.on_hand * w.avg_cost - l.v >= 0
                         THEN round((w.on_hand * w.avg_cost - l.v) / (w.on_hand - l.q), 4)
                         ELSE w.avg_cost END,
         updated_at = now()
    FROM (SELECT s.warehouse_id, s.product_id, s.lot_id, sum(s.qty_base) AS q,
                 coalesce(sum(s.qty_base) FILTER (WHERE b.sellable), 0) AS sq,
                 coalesce((SELECT sum(c.qty_left * c.unit_cost) FROM stock_cost_layers c
                            WHERE c.source_doc_type = 'GR' AND c.source_doc_id = p_id
                              AND c.warehouse_id = s.warehouse_id AND c.product_id = s.product_id
                              AND c.lot_id IS NOT DISTINCT FROM s.lot_id), 0) AS v
            FROM stock_ledger s JOIN bins b ON b.id = s.bin_id
           WHERE s.doc_type = 'GR' AND s.doc_id = p_id GROUP BY 1, 2, 3) l
   WHERE w.warehouse_id = l.warehouse_id AND w.product_id = l.product_id
     AND w.lot_id IS NOT DISTINCT FROM l.lot_id AND l.q <> 0;
  SELECT jsonb_build_object(
      'receipt', (SELECT to_jsonb(r) FROM goods_receipts r WHERE r.id = p_id),
      'lines', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id), '[]'::jsonb) FROM goods_receipt_lines x WHERE x.receipt_id = p_id),
      'revisions', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id), '[]'::jsonb) FROM goods_receipt_revisions x WHERE x.receipt_id = p_id),
      'confirmations', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM goods_receipt_confirmations x WHERE x.receipt_id = p_id),
      'discounts', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM goods_receipt_discounts x WHERE x.receipt_id = p_id),
      'discountLines', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM goods_receipt_discount_lines x
                         WHERE x.line_id IN (SELECT id FROM goods_receipt_lines WHERE receipt_id = p_id)),
      'stockLedger', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id), '[]'::jsonb) FROM stock_ledger x WHERE x.doc_type = 'GR' AND x.doc_id = p_id),
      'costLayers', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id), '[]'::jsonb) FROM stock_cost_layers x WHERE x.source_doc_type = 'GR' AND x.source_doc_id = p_id),
      'costings', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id), '[]'::jsonb) FROM stock_valuation_adjustments x WHERE x.doc_type = 'GR' AND x.doc_id = p_id),
      'stockValue', (SELECT coalesce(sum(x.qty_left * x.unit_cost), 0) FROM stock_cost_layers x WHERE x.source_doc_type = 'GR' AND x.source_doc_id = p_id))
    INTO v_copy;
  PERFORM set_config('bto.purge', 'on', true);
  DELETE FROM stock_valuation_adjustments WHERE doc_type = 'GR' AND doc_id = p_id;
  DELETE FROM stock_cost_layers WHERE source_doc_type = 'GR' AND source_doc_id = p_id;
  DELETE FROM stock_ledger WHERE doc_type = 'GR' AND doc_id = p_id;
  PERFORM set_config('bto.purge', 'off', true);
  DELETE FROM receipt_note_readings WHERE receipt_id = p_id;
  DELETE FROM goods_receipt_revisions WHERE receipt_id = p_id;
  DELETE FROM goods_receipt_confirmations WHERE receipt_id = p_id;
  DELETE FROM goods_receipt_discount_lines WHERE line_id IN (SELECT id FROM goods_receipt_lines WHERE receipt_id = p_id);
  DELETE FROM goods_receipt_discounts WHERE receipt_id = p_id;
  DELETE FROM goods_receipt_lines WHERE receipt_id = p_id;
  DELETE FROM goods_receipts WHERE id = p_id;
  RETURN v_copy;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION purge_goods_receipt(bigint) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION purge_goods_receipt(bigint) TO app;
--> statement-breakpoint
CREATE TABLE "archived_documents" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "archived_documents_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"kind" text NOT NULL,
	"doc_id" bigint NOT NULL,
	"number" text,
	"doc_date" date,
	"party" text,
	"amount" numeric(14, 2),
	"reason" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "archived_documents" ADD CONSTRAINT "archived_documents_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- An archived copy is written once: it is only ever deleted, from «Архив».
REVOKE UPDATE, TRUNCATE ON "archived_documents" FROM app;
