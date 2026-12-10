-- ADR-0333: a typed entry corrected (taken back on its own day) and that reversal are one
-- correction pair, which the supplier report and the expense board leave out. Additive: each view
-- is re-created with the same columns and one more at the end.
CREATE OR REPLACE VIEW reporting.ap_entries AS
WITH lines AS (
  SELECT l.company_id, l.entry_id, l.party_id, sum(l.credit - l.debit) AS amount
    FROM fin.journal_lines l
    JOIN fin.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
   WHERE a.control = 'PAYABLE' AND l.party_id IS NOT NULL
   GROUP BY l.company_id, l.entry_id, l.party_id
), entries AS (
  SELECT x.*, e.entry_date, e.number AS entry_number, e.reverses_id, e.document_id,
         coalesce(d.source_doc_type, e.source_doc_type) AS source_doc_type,
         coalesce(d.source_doc_id, e.source_doc_id) AS source_doc_id,
         d.number AS document_number, d.class AS document_class,
         (SELECT coalesce(sum(v.debit - v.credit), 0) FROM fin.journal_lines v
           WHERE v.company_id = x.company_id AND v.entry_id = x.entry_id
             AND v.posting_key = 'VAT_INPUT') AS vat_amount
    FROM lines x
    JOIN fin.journal_entries e ON e.company_id = x.company_id AND e.id = x.entry_id
    LEFT JOIN fin.documents d ON d.company_id = e.company_id AND d.id = e.document_id
), kinds AS (
  SELECT en.*,
         CASE WHEN en.source_doc_type IN ('GOODS_RECEIPT', 'RECEIPT_RECOST', 'SUPPLIER_RETURN')
                THEN 'PURCHASE'
              WHEN en.source_doc_type = 'OPENING' THEN 'OPENING'
              WHEN en.amount < 0 THEN 'PAYMENT'
              ELSE 'OTHER_BILL' END AS own_kind
    FROM entries en
)
SELECT c.code AS company_code, k.entry_id, k.entry_date, k.entry_number, k.party_id,
       pa.name AS party_name,
       CASE WHEN r.external_id IS NULL THEN NULL ELSE substring(r.external_id FROM 10)::bigint END
         AS supplier_id,
       coalesce(o.own_kind, k.own_kind) AS kind, k.amount, k.vat_amount, k.document_id,
       k.document_class, k.document_number, k.source_doc_type, k.source_doc_id,
       k.reverses_id IS NOT NULL AS is_reversal,
       EXISTS (
         SELECT 1 FROM fin.journal_entries rr
           JOIN fin.journal_entries oo ON oo.company_id = rr.company_id AND oo.id = rr.reverses_id
           JOIN fin.source_systems ss ON ss.id = oo.source_system_id
          WHERE rr.company_id = k.company_id AND rr.entry_date = oo.entry_date
            AND (rr.id = k.entry_id OR oo.id = k.entry_id)
            AND ss.code = 'FIN' AND oo.source_doc_type = 'JOURNAL') AS corrected_pair
  FROM kinds k
  LEFT JOIN kinds o ON o.company_id = k.company_id AND o.entry_id = k.reverses_id
                   AND o.party_id = k.party_id
  JOIN fin.companies c ON c.id = k.company_id
  JOIN fin.parties pa ON pa.tenant_id = c.tenant_id AND pa.id = k.party_id
  LEFT JOIN fin.source_systems s ON s.tenant_id = c.tenant_id AND s.code = 'BTO'
  LEFT JOIN fin.party_refs r
    ON r.tenant_id = c.tenant_id AND r.source_system_id = s.id AND r.party_id = k.party_id
   AND r.external_id LIKE 'supplier:%';
--> statement-breakpoint
CREATE OR REPLACE VIEW reporting.ledger_lines AS
SELECT c.code AS company_code, l.id AS line_id, e.id AS entry_id, e.entry_date,
       e.number AS entry_number, d.number AS document_number,
       coalesce(d.source_doc_type, e.source_doc_type) AS source_doc_type,
       coalesce(d.source_doc_id, e.source_doc_id) AS source_doc_id,
       e.reverses_id IS NOT NULL AS is_reversal,
       coalesce(l.description, e.description) AS description,
       a.id AS account_id, a.code AS account_code, a.name AS account_name, a.kind AS account_kind,
       a.group_id,
       CASE WHEN r.external_id ~ '^[0-9]{1,18}$' THEN r.external_id::bigint END AS branch_id,
       l.party_id, pa.name AS party_name,
       CASE WHEN a.kind = 'EXPENSE' THEN l.debit - l.credit ELSE l.credit - l.debit END AS amount,
       EXISTS (
         SELECT 1 FROM fin.journal_entries rr
           JOIN fin.journal_entries oo ON oo.company_id = rr.company_id AND oo.id = rr.reverses_id
           JOIN fin.source_systems ss ON ss.id = oo.source_system_id
          WHERE rr.company_id = e.company_id AND rr.entry_date = oo.entry_date
            AND (rr.id = e.id OR oo.id = e.id)
            AND ss.code = 'FIN' AND oo.source_doc_type = 'JOURNAL') AS corrected_pair
  FROM fin.journal_lines l
  JOIN fin.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
  JOIN fin.journal_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
  JOIN fin.companies c ON c.id = l.company_id
  LEFT JOIN fin.documents d ON d.company_id = e.company_id AND d.id = e.document_id
  LEFT JOIN fin.parties pa ON pa.tenant_id = c.tenant_id AND pa.id = l.party_id
  LEFT JOIN fin.source_systems s ON s.tenant_id = c.tenant_id AND s.code = 'BTO'
  LEFT JOIN fin.branch_refs r
    ON r.company_id = l.company_id AND r.source_system_id = s.id AND r.branch_id = l.branch_id
 WHERE a.kind IN ('INCOME', 'EXPENSE')
   AND e.source_doc_type IS DISTINCT FROM 'YEAR_CLOSE'
   AND NOT EXISTS (
         SELECT 1 FROM fin.journal_entries o
          WHERE o.company_id = e.company_id AND o.id = e.reverses_id
            AND o.source_doc_type = 'YEAR_CLOSE');
