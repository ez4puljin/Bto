-- ADR-0407: the posting of a count compared with a day's closing balance (ADR-0405) belongs to that
-- day (owner 2026-12-26). The counts posted before the decision carry the day they were posted: this
-- moves the DATE of their ledger rows, their header and their stock-value entries to the count's own
-- day, and nothing else: no quantity, cost or amount changes. Only within one month whose books are
-- open. An open count of the same warehouse compared with that day or a later one then finds the
-- difference inside its day's balance, so what it expects of a counted product follows.
-- The ledgers are append-only for every role: their guards are off for these updates alone, inside
-- the migration's transaction, and only where there is something to move.
DO $$
DECLARE
  c record;
  o record;
  moved integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM stocktakes s
                  WHERE s.kind = 'PRODUCT' AND s.status = 'APPROVED' AND s.balance_date IS NOT NULL
                    AND s.effective_date > s.balance_date) THEN
    RETURN;
  END IF;
  ALTER TABLE stock_ledger DISABLE TRIGGER stock_ledger_no_update_delete;
  ALTER TABLE fin.documents DISABLE TRIGGER documents_append_only;
  ALTER TABLE fin.journal_entries DISABLE TRIGGER journal_entries_append_only;
  FOR c IN
    SELECT s.id, s.number, s.warehouse_id, s.balance_date, s.effective_date
      FROM stocktakes s
     WHERE s.kind = 'PRODUCT' AND s.status = 'APPROVED' AND s.balance_date IS NOT NULL
       AND s.effective_date > s.balance_date
       AND date_trunc('month', s.effective_date) = date_trunc('month', s.balance_date)
       AND NOT EXISTS (
         SELECT 1 FROM fin.documents d JOIN fin.fiscal_periods p
             ON p.company_id = d.company_id AND p.id = d.period_id
          WHERE d.source_doc_type = 'STOCK' AND d.source_doc_id LIKE 'ST:' || s.id || ':%'
            AND p.status <> 'OPEN')
     ORDER BY s.balance_date, s.id
       FOR UPDATE OF s
  LOOP
    UPDATE stock_ledger SET effective_date = c.balance_date
     WHERE doc_type = 'ST' AND doc_id = c.id AND effective_date > c.balance_date;
    UPDATE fin.journal_entries e SET entry_date = c.balance_date
      FROM fin.documents d
     WHERE d.source_doc_type = 'STOCK' AND d.source_doc_id LIKE 'ST:' || c.id || ':%'
       AND e.company_id = d.company_id AND e.document_id = d.id
       AND date_trunc('month', e.entry_date) = date_trunc('month', c.balance_date);
    UPDATE fin.documents d SET document_date = c.balance_date, accounting_date = c.balance_date
     WHERE d.source_doc_type = 'STOCK' AND d.source_doc_id LIKE 'ST:' || c.id || ':%'
       AND date_trunc('month', d.accounting_date) = date_trunc('month', c.balance_date);
    UPDATE stocktakes SET effective_date = c.balance_date, updated_at = now() WHERE id = c.id;
    INSERT INTO audit_log (actor_kind, actor_label, action, entity, entity_id, before, after)
      VALUES ('SYSTEM', 'migration 0254_count_posted_on_its_day', 'UPDATE', 'stocktakes', c.id::text,
        jsonb_build_object('effectiveDate', c.effective_date::text),
        jsonb_build_object('effectiveDate', c.balance_date::text));

    FOR o IN
      SELECT s.id FROM stocktakes s
       WHERE s.kind = 'PRODUCT' AND s.status IN ('COUNTING', 'REVIEW') AND s.id <> c.id
         AND s.warehouse_id = c.warehouse_id AND s.balance_date >= c.balance_date
         -- One whose «Үлдэгдэл шинэчлэх» took this count by hand holds the difference already.
         AND NOT EXISTS (SELECT 1 FROM stock_count_refresh_docs rd
                          WHERE rd.stocktake_id = s.id AND rd.doc_type = 'ST' AND rd.doc_id = c.id
                            AND rd.refresh_id > coalesce(s.balance_refresh_id, 0))
       ORDER BY s.id FOR UPDATE
    LOOP
      UPDATE stock_count_lines l SET expected_qty = l.expected_qty + g.qty, updated_at = now()
        FROM (SELECT product_id, sum(qty_base) AS qty FROM stock_ledger
               WHERE doc_type = 'ST' AND doc_id = c.id GROUP BY product_id) g
       WHERE l.stocktake_id = o.id AND l.product_id = g.product_id
         AND l.expected_qty IS NOT NULL AND g.qty <> 0;
      GET DIAGNOSTICS moved = ROW_COUNT;
      IF moved > 0 THEN
        INSERT INTO audit_log (actor_kind, actor_label, action, entity, entity_id, after)
          VALUES ('SYSTEM', 'migration 0254_count_posted_on_its_day', 'UPDATE', 'stocktakes', o.id::text,
            jsonb_build_object('earlierCount', c.number, 'products', moved));
      END IF;
    END LOOP;
  END LOOP;
  ALTER TABLE stock_ledger ENABLE TRIGGER stock_ledger_no_update_delete;
  ALTER TABLE fin.documents ENABLE TRIGGER documents_append_only;
  ALTER TABLE fin.journal_entries ENABLE TRIGGER journal_entries_append_only;
END $$;
