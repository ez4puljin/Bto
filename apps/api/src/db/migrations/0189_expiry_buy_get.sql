-- Nullable additive approval facts; historical labels retain their fixed price and no bonus.
ALTER TABLE expiry_markdowns ADD COLUMN price_mode text;
--> statement-breakpoint
ALTER TABLE expiry_markdowns ADD COLUMN buy_qty numeric(14,3);
--> statement-breakpoint
ALTER TABLE expiry_markdowns ADD COLUMN free_qty numeric(14,3);
--> statement-breakpoint
ALTER TABLE expiry_markdowns ADD CONSTRAINT expiry_markdowns_price_mode
CHECK (price_mode IS NULL OR price_mode IN ('FIXED','ORDINARY'));
--> statement-breakpoint
ALTER TABLE expiry_markdowns ADD CONSTRAINT expiry_markdowns_bonus CHECK (
  (buy_qty IS NULL AND free_qty IS NULL) OR
  (buy_qty IS NOT NULL AND free_qty IS NOT NULL AND buy_qty > 0 AND free_qty > 0
    AND buy_qty = trunc(buy_qty) AND free_qty = trunc(free_qty)
    AND buy_qty <> 'NaN'::numeric AND free_qty <> 'NaN'::numeric)
);
--> statement-breakpoint
CREATE TABLE expiry_pos_price_evidence (
  node_id bigint NOT NULL,
  snapshot_version text NOT NULL,
  markdown_id bigint NOT NULL REFERENCES expiry_markdowns(id),
  unit_price numeric(14,2) NOT NULL,
  issued_at timestamptz NOT NULL,
  PRIMARY KEY (node_id,snapshot_version,markdown_id),
  CONSTRAINT expiry_pos_price_evidence_values CHECK (
    node_id > 0 AND length(snapshot_version) BETWEEN 1 AND 100
    AND unit_price > 0 AND unit_price <> 'NaN'::numeric)
);
--> statement-breakpoint
GRANT SELECT, INSERT ON expiry_pos_price_evidence TO app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON expiry_pos_price_evidence FROM app;
--> statement-breakpoint
CREATE TRIGGER expiry_pos_price_evidence_immutable BEFORE UPDATE OR DELETE ON expiry_pos_price_evidence
FOR EACH ROW EXECUTE FUNCTION expiry_commerce_immutable();
--> statement-breakpoint
CREATE TRIGGER expiry_pos_price_evidence_no_truncate BEFORE TRUNCATE ON expiry_pos_price_evidence
FOR EACH STATEMENT EXECUTE FUNCTION expiry_commerce_immutable();
