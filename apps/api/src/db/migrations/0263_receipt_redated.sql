-- ADR-0419: the date of a priced goods receipt is corrected in place (owner 2026-12-28 «ямар ч өртөг
-- баталсан орлогоны огноо засах өөрчлөх боломжтой болго»). Its documents in the books move to the new
-- day with nothing reversed and nothing added: only their dates change, never an amount, an account,
-- a party, a number or a pairing. The append-only guards stay for every other path: such a change
-- passes only while `bto.redate` is on, and only the function below turns it on. The app role still
-- has no UPDATE on these tables (but `open_amount`), so setting the switch by hand changes nothing.
CREATE OR REPLACE FUNCTION fin.forbid_update_delete_unless_purged() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_dates CONSTANT text[] := ARRAY['document_date', 'accounting_date', 'entry_date', 'due_date', 'period_id'];
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('bto.purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND current_setting('bto.redate', true) = 'on'
     AND to_jsonb(NEW) - v_dates = to_jsonb(OLD) - v_dates THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'append-only table %.%: % is not allowed', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END $$;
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
      NEW.journal_line_id, NEW.source_system_id, NEW.group_ref, NEW.item_ref, NEW.amount)
     IS DISTINCT FROM
     (OLD.id, OLD.company_id, OLD.party_id, OLD.account_id, OLD.side, OLD.document_id,
      OLD.journal_line_id, OLD.source_system_id, OLD.group_ref, OLD.item_ref, OLD.amount)
     OR (NEW.item_date IS DISTINCT FROM OLD.item_date
         AND current_setting('bto.redate', true) IS DISTINCT FROM 'on') THEN
    RAISE EXCEPTION 'only the open amount (and the due date) of a fin.open_items row changes' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- Moves these documents of one company to another day: `p_document_date` is the paper's date (and the
-- due date of what had one), `p_accounting_date` the day of their entries in the open month
-- `p_period`; both NULL keep the entries on the day they stand on. Refused while a document lies in a
-- month that is not open. The pairings stay as they are.
CREATE FUNCTION fin.redate_documents(p_company bigint, p_ids bigint[], p_document_date date, p_accounting_date date, p_period bigint) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, fin, pg_temp AS $$
DECLARE
  v_count integer;
BEGIN
  IF p_ids IS NULL OR cardinality(p_ids) = 0 THEN
    RETURN 0;
  END IF;
  IF p_document_date IS NULL OR (p_accounting_date IS NULL) <> (p_period IS NULL) THEN
    RAISE EXCEPTION 'fin.redate_documents needs a date, and a day with its month' USING ERRCODE = 'null_value_not_allowed';
  END IF;
  -- The balance changes of these parties wait for this one, as in a posting (ADR-0072 #5).
  PERFORM 1 FROM fin.party_companies pc
    WHERE pc.company_id = p_company
      AND pc.party_id IN (SELECT i.party_id FROM fin.open_items i
                           WHERE i.company_id = p_company AND i.document_id = ANY (p_ids))
    ORDER BY pc.party_id FOR NO KEY UPDATE;
  PERFORM 1 FROM fin.documents WHERE company_id = p_company AND id = ANY (p_ids) ORDER BY id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM fin.documents d JOIN fin.fiscal_periods p ON p.company_id = d.company_id AND p.id = d.period_id
              WHERE d.company_id = p_company AND d.id = ANY (p_ids) AND p.status <> 'OPEN')
     OR (p_period IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM fin.fiscal_periods p
            WHERE p.company_id = p_company AND p.id = p_period AND p.status = 'OPEN'
              AND p.code = to_char(p_accounting_date, 'YYYY-MM'))) THEN
    RAISE EXCEPTION 'FIN_PERIOD_CLOSED' USING ERRCODE = 'P0001';
  END IF;
  PERFORM set_config('bto.redate', 'on', true);
  UPDATE fin.journal_entries e SET entry_date = p_accounting_date, period_id = p_period
   WHERE p_accounting_date IS NOT NULL AND e.company_id = p_company AND e.document_id = ANY (p_ids);
  UPDATE fin.open_items i
     SET item_date = coalesce(p_accounting_date, i.item_date),
         due_date = CASE WHEN i.due_date IS NULL THEN NULL ELSE p_document_date END
   WHERE i.company_id = p_company AND i.document_id = ANY (p_ids);
  UPDATE fin.documents d
     SET document_date = p_document_date,
         accounting_date = coalesce(p_accounting_date, d.accounting_date),
         period_id = coalesce(p_period, d.period_id),
         due_date = CASE WHEN d.due_date IS NULL THEN NULL ELSE p_document_date END
   WHERE d.company_id = p_company AND d.id = ANY (p_ids);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM set_config('bto.redate', 'off', true);
  -- The balance cache keeps the oldest due date of what is still open on each (party, account).
  UPDATE fin.party_balances b
     SET oldest_due_date = (SELECT min(i.due_date) FROM fin.open_items i
                             WHERE i.company_id = b.company_id AND i.party_id = b.party_id
                               AND i.account_id = b.account_id AND i.side = 'DEBIT' AND i.open_amount > 0),
         updated_at = now()
   WHERE b.company_id = p_company
     AND (b.party_id, b.account_id) IN (SELECT i.party_id, i.account_id FROM fin.open_items i
                                         WHERE i.company_id = p_company AND i.document_id = ANY (p_ids));
  RETURN v_count;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION fin.redate_documents(bigint, bigint[], date, date, bigint) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION fin.redate_documents(bigint, bigint[], date, date, bigint) TO app;
