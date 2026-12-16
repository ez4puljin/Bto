-- ADR-0363: an edit of a posted receipt prices its changed products again. Its events carry the
-- phase REVISED; a receipt may have several of them for one product, so they stay out of the
-- one-event-per-phase index. Only widens what may be stored: the previous version keeps working.
ALTER TABLE "base_price_events" DROP CONSTRAINT "base_price_events_shape";--> statement-breakpoint
ALTER TABLE "base_price_events" ADD CONSTRAINT "base_price_events_shape" CHECK (("base_price_events"."kind" = 'MANUAL' AND "base_price_events"."receipt_id" IS NULL AND "base_price_events"."phase" IS NULL) OR ("base_price_events"."kind" IN ('RECEIPT', 'SKIPPED') AND "base_price_events"."receipt_id" IS NOT NULL AND "base_price_events"."phase" IS NOT NULL AND "base_price_events"."phase" IN ('POST', 'FIRST_PRICED', 'REVISED')));--> statement-breakpoint
DROP INDEX "base_price_events_receipt_phase_product";--> statement-breakpoint
CREATE UNIQUE INDEX "base_price_events_receipt_phase_product" ON "base_price_events" USING btree ("receipt_id","phase","product_id") WHERE "base_price_events"."receipt_id" IS NOT NULL AND "base_price_events"."phase" <> 'REVISED';
