-- ADR-0392: the KPI measures read from Bto's records. Additive: what of the handover's criteria a
-- seller's KPI counts, and why the organiser deleted a seller's received line.
ALTER TABLE "facility_review_criteria" ADD COLUMN "in_kpi" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "store_receiving_line_corrections" ADD COLUMN "delete_reason" text;--> statement-breakpoint
ALTER TABLE "store_receiving_line_corrections" ADD CONSTRAINT "store_receiving_line_corrections_reason" CHECK ("store_receiving_line_corrections"."delete_reason" IS NULL OR ("store_receiving_line_corrections"."kind" = 'DELETE' AND "store_receiving_line_corrections"."delete_reason" IN ('SELLER_ERROR', 'NOT_DELIVERED', 'OTHER_SUPPLIER', 'OTHER')));--> statement-breakpoint
-- The display, the price labels and the cleanliness of the counter, as seeded by 0143.
UPDATE "facility_review_criteria" SET "in_kpi" = true
WHERE "name" IN ('Барааны өрөлт', 'Үнийн шошго бүрэн зөв', 'Тасгийн цэвэр цэмцгэр байдал');
