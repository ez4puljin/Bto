-- ADR-0428. Keep the negotiated rules out of the receipt and AI schemas.
CREATE SCHEMA IF NOT EXISTS supplier_private;--> statement-breakpoint
REVOKE ALL ON SCHEMA supplier_private FROM PUBLIC;--> statement-breakpoint
GRANT USAGE ON SCHEMA supplier_private TO app;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS supplier_private.terms (
  supplier_id integer NOT NULL REFERENCES public.suppliers(id), revision integer NOT NULL CHECK (revision > 0),
  rules jsonb NOT NULL, saved_by integer NOT NULL, saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (supplier_id, revision)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS supplier_private.calculation (
  receipt_id integer NOT NULL REFERENCES public.goods_receipts(id) ON DELETE CASCADE, version integer NOT NULL, supplier_id integer NOT NULL,
  revision integer NOT NULL, number text NOT NULL, doc_date date NOT NULL,
  by_line jsonb NOT NULL DEFAULT '{}', gross numeric(22,2) NOT NULL, discount numeric(22,2) NOT NULL CHECK(discount >= 0 AND discount <= gross),
  vat numeric(22,2) NOT NULL, vat_base numeric(22,2) NOT NULL, manual boolean NOT NULL,
  PRIMARY KEY(receipt_id, version),
  FOREIGN KEY (supplier_id, revision) REFERENCES supplier_private.terms (supplier_id,revision)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS calculation_supplier ON supplier_private.calculation (supplier_id, receipt_id, version DESC);--> statement-breakpoint
REVOKE ALL ON supplier_private.terms, supplier_private.calculation FROM PUBLIC, app;--> statement-breakpoint
GRANT SELECT, INSERT ON supplier_private.terms, supplier_private.calculation TO app;--> statement-breakpoint
GRANT DELETE ON supplier_private.calculation TO app;--> statement-breakpoint
GRANT UPDATE (doc_date) ON supplier_private.calculation TO app;--> statement-breakpoint
CREATE OR REPLACE VIEW reporting.supplier_contract_amounts AS
 SELECT receipt_id, version, by_line
 FROM supplier_private.calculation WHERE discount > 0;--> statement-breakpoint
REVOKE ALL ON reporting.supplier_contract_amounts FROM PUBLIC;--> statement-breakpoint
GRANT SELECT ON reporting.supplier_contract_amounts TO app;
