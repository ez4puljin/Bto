-- ADR-0306 (owner 2026-12-09): one partner is a customer or a supplier, never both. A customer card
-- may be the buying side of one supplier («Бараа худалдан авагч»). Adds only (ADR-0298).
ALTER TABLE "customers" ADD COLUMN "supplier_id" bigint;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_supplier_key" UNIQUE("supplier_id");
