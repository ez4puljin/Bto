-- ADR-0302: whose VAT receipt an e-Barimt stage issues (owner 2026-12-08), and the buyer a sale chose,
-- kept on its invoice so «Дахин бэлтгэх» builds the same receipt. Adds only (ADR-0298).
ALTER TABLE "invoices" ADD COLUMN "ebarimt_buyer" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "ebarimt_buyer_tin" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "ebarimt_buyer_name" text;--> statement-breakpoint
ALTER TABLE "sales_stages" ADD COLUMN "ebarimt_buyer" text DEFAULT 'CUSTOMER' NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_ebarimt_buyer" CHECK (CASE "invoices"."ebarimt_buyer" WHEN 'ORGANIZATION' THEN "invoices"."ebarimt_buyer_tin" IS NOT NULL AND "invoices"."ebarimt_buyer_name" IS NOT NULL WHEN 'CITIZEN' THEN "invoices"."ebarimt_buyer_tin" IS NULL AND "invoices"."ebarimt_buyer_name" IS NULL ELSE "invoices"."ebarimt_buyer" IS NULL AND "invoices"."ebarimt_buyer_tin" IS NULL AND "invoices"."ebarimt_buyer_name" IS NULL END);--> statement-breakpoint
ALTER TABLE "sales_stages" ADD CONSTRAINT "sales_stages_ebarimt_buyer" CHECK ("sales_stages"."ebarimt_buyer" IN ('CUSTOMER', 'CITIZEN', 'ORGANIZATION'));