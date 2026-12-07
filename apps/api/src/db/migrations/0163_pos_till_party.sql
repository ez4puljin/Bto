ALTER TABLE "pos_settings" ADD COLUMN "till_party_customer_id" bigint;--> statement-breakpoint
ALTER TABLE "pos_settings" ADD CONSTRAINT "pos_settings_till_party_customer_id_customers_id_fk" FOREIGN KEY ("till_party_customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- ADR-0300: a shift close whose cash or card stands on a party goes through the intake as a JOURNAL
-- document of its own type (numbered in the JOURNAL series, as the façade's shift entries are).
INSERT INTO fin.document_types (company_id, code, source_system_id, class, number_mode, number_series)
  SELECT c.id, 'BTO.POS_SHIFT', s.id, 'JOURNAL', 'CORE', 'JOURNAL'
    FROM fin.companies c
    JOIN fin.source_systems s ON s.tenant_id = c.tenant_id AND s.code = 'BTO'
   WHERE EXISTS (SELECT 1 FROM fin.number_series n WHERE n.company_id = c.id AND n.code = 'JOURNAL')
  ON CONFLICT DO NOTHING;
