-- ADR-0362: a posted goods receipt can be cancelled. It keeps its number, its posting time, its date
-- and its costing as history, so only a POSTED receipt must have them and only a DRAFT must not
-- have been posted. Nothing is rewritten: every row that passed the old rule passes this one.
ALTER TABLE "goods_receipts" DROP CONSTRAINT "goods_receipts_posted";--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_posted" CHECK (("goods_receipts"."status" <> 'POSTED' OR ("goods_receipts"."posted_at" IS NOT NULL
        AND "goods_receipts"."effective_date" IS NOT NULL AND "goods_receipts"."costing_status" IS NOT NULL
        AND "goods_receipts"."number" IS NOT NULL))
        AND ("goods_receipts"."status" <> 'DRAFT' OR "goods_receipts"."posted_at" IS NULL));
