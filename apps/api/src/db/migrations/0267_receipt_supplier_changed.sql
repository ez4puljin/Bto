-- ADR-0430: the supplier of a posted goods receipt is corrected in place (owner 2026-12-31 «баталсан
-- орлого нийлүүлэгч солих боломжтой болго»). Its documents in the books move to the other supplier's
-- party with nothing reversed and nothing added: the party and the party's name in the description
-- change, never an amount, an account, a date or a number. The append-only guards stay for every other
-- path: such a change passes only while `bto.reparty` is on, and only the function below turns it on.
-- The app role still has no UPDATE on these tables (but `open_amount`), so setting the switch by hand
-- changes nothing.
CREATE OR REPLACE FUNCTION fin.forbid_update_delete_unless_purged() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_dates CONSTANT text[] := ARRAY['document_date', 'accounting_date', 'entry_date', 'due_date', 'period_id'];
  v_party CONSTANT text[] := ARRAY['party_id', 'description'];
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('bto.purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND current_setting('bto.redate', true) = 'on'
     AND to_jsonb(NEW) - v_dates = to_jsonb(OLD) - v_dates THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND current_setting('bto.reparty', true) = 'on'
     AND to_jsonb(NEW) - v_party = to_jsonb(OLD) - v_party THEN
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
  IF (NEW.id, NEW.company_id, NEW.account_id, NEW.side, NEW.document_id,
      NEW.journal_line_id, NEW.source_system_id, NEW.group_ref, NEW.item_ref, NEW.amount)
     IS DISTINCT FROM
     (OLD.id, OLD.company_id, OLD.account_id, OLD.side, OLD.document_id,
      OLD.journal_line_id, OLD.source_system_id, OLD.group_ref, OLD.item_ref, OLD.amount)
     OR (NEW.party_id IS DISTINCT FROM OLD.party_id
         AND current_setting('bto.reparty', true) IS DISTINCT FROM 'on')
     OR (NEW.item_date IS DISTINCT FROM OLD.item_date
         AND current_setting('bto.redate', true) IS DISTINCT FROM 'on') THEN
    RAISE EXCEPTION 'only the open amount (and the due date) of a fin.open_items row changes' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- Moves these documents of one company, and what reversed them, from the party `p_from` to `p_to`.
-- Refused while one of them lies in a month that is not open (FIN_PERIOD_CLOSED) or was ever paired
-- with an item of another document (FIN_PURGE_SETTLED: a payment, a return; an allocation stands on one
-- party alone). Rewrites the balance cache of both parties.
CREATE FUNCTION fin.reparty_documents(p_company bigint, p_ids bigint[], p_from bigint, p_to bigint) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, fin, pg_temp AS $$
DECLARE
  v_ids bigint[];
  v_items bigint[];
  v_accounts bigint[];
  v_name text;
  v_count integer;
BEGIN
  IF p_from IS NULL OR p_to IS NULL THEN
    RAISE EXCEPTION 'fin.reparty_documents needs both parties' USING ERRCODE = 'null_value_not_allowed';
  END IF;
  IF p_ids IS NULL OR cardinality(p_ids) = 0 OR p_from = p_to THEN
    RETURN 0;
  END IF;
  -- The balance changes of both parties wait for this one, as in a posting (ADR-0072 #5).
  PERFORM 1 FROM fin.party_companies pc
    WHERE pc.company_id = p_company AND pc.party_id IN (p_from, p_to)
    ORDER BY pc.party_id FOR NO KEY UPDATE;
  SELECT coalesce(array_agg(d.id), '{}') INTO v_ids
    FROM fin.documents d
   WHERE d.company_id = p_company AND (d.id = ANY (p_ids) OR d.reverses_document_id = ANY (p_ids));
  PERFORM 1 FROM fin.documents WHERE company_id = p_company AND id = ANY (v_ids) ORDER BY id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM fin.documents d JOIN fin.fiscal_periods p ON p.company_id = d.company_id AND p.id = d.period_id
              WHERE d.company_id = p_company AND d.id = ANY (v_ids) AND p.status <> 'OPEN') THEN
    RAISE EXCEPTION 'FIN_PERIOD_CLOSED' USING ERRCODE = 'P0001';
  END IF;
  SELECT coalesce(array_agg(i.id), '{}'), coalesce(array_agg(DISTINCT i.account_id), '{}')
    INTO v_items, v_accounts
    FROM fin.open_items i
   WHERE i.company_id = p_company AND i.document_id = ANY (v_ids) AND i.party_id = p_from;
  IF EXISTS (SELECT 1 FROM fin.allocations a
              WHERE a.company_id = p_company
                AND (a.debit_item_id = ANY (v_items) OR a.credit_item_id = ANY (v_items))
                AND NOT (a.debit_item_id = ANY (v_items) AND a.credit_item_id = ANY (v_items)
                         AND a.document_id = ANY (v_ids))) THEN
    RAISE EXCEPTION 'FIN_PURGE_SETTLED' USING ERRCODE = 'P0001';
  END IF;
  SELECT p.name INTO STRICT v_name FROM fin.parties p WHERE p.id = p_to;
  PERFORM set_config('bto.reparty', 'on', true);
  -- «R-20261231-0001 — <the supplier>» names the other supplier from now on.
  UPDATE fin.journal_entries e
     SET description = left(replace(e.description, d.description, d.source_doc_no || ' — ' || v_name), 500)
    FROM fin.documents d
   WHERE d.company_id = p_company AND d.id = ANY (v_ids) AND d.party_id = p_from
     AND starts_with(d.description, d.source_doc_no || ' — ')
     AND e.company_id = d.company_id AND e.document_id = d.id;
  -- A line, its item and the item's pairings carry the party together (their keys name it): one
  -- statement, so the keys are checked once all three have moved.
  WITH moved_lines AS (
    UPDATE fin.journal_lines l SET party_id = p_to
      FROM fin.journal_entries e
     WHERE e.company_id = p_company AND e.document_id = ANY (v_ids)
       AND l.company_id = e.company_id AND l.entry_id = e.id AND l.party_id = p_from
    RETURNING 1
  ), moved_items AS (
    UPDATE fin.open_items i SET party_id = p_to
     WHERE i.company_id = p_company AND i.id = ANY (v_items)
    RETURNING 1
  )
  UPDATE fin.allocations a SET party_id = p_to
   WHERE a.company_id = p_company AND a.debit_item_id = ANY (v_items);
  UPDATE fin.documents d
     SET party_id = p_to,
         description = CASE WHEN starts_with(d.description, d.source_doc_no || ' — ')
                            THEN left(d.source_doc_no || ' — ' || v_name, 300) ELSE d.description END
   WHERE d.company_id = p_company AND d.id = ANY (v_ids) AND d.party_id = p_from;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM set_config('bto.reparty', 'off', true);
  INSERT INTO fin.party_balances (company_id, party_id, account_id, open_debit, open_credit, oldest_due_date)
  SELECT p_company, k.party_id, k.account_id,
         coalesce(sum(i.open_amount) FILTER (WHERE i.side = 'DEBIT'), 0),
         coalesce(sum(i.open_amount) FILTER (WHERE i.side = 'CREDIT'), 0),
         min(i.due_date) FILTER (WHERE i.side = 'DEBIT' AND i.open_amount > 0)
    FROM (SELECT p.party_id, x.account_id
            FROM unnest(ARRAY[p_from, p_to]) AS p(party_id) CROSS JOIN unnest(v_accounts) AS x(account_id)) k
    LEFT JOIN fin.open_items i ON i.company_id = p_company AND i.party_id = k.party_id
                              AND i.account_id = k.account_id
   GROUP BY 2, 3
  ON CONFLICT (company_id, party_id, account_id) DO UPDATE
    SET open_debit = excluded.open_debit, open_credit = excluded.open_credit,
        oldest_due_date = excluded.oldest_due_date, updated_at = now();
  RETURN v_count;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION fin.reparty_documents(bigint, bigint[], bigint, bigint) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION fin.reparty_documents(bigint, bigint[], bigint, bigint) TO app;
