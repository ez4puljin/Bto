-- ADR-0304 (owner 2026-12-08): the camera operator's check of a till correction says what they found
-- (an issue or none) and a few words on what happened; earlier checks keep both null. Adds only (ADR-0298).
ALTER TABLE "pos_void_reviews" ADD COLUMN "outcome" text;--> statement-breakpoint
ALTER TABLE "pos_void_reviews" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "pos_void_reviews" ADD CONSTRAINT "pos_void_reviews_outcome" CHECK ("pos_void_reviews"."outcome" IS NULL OR "pos_void_reviews"."outcome" IN ('ISSUE', 'OK'));--> statement-breakpoint
ALTER TABLE "pos_void_reviews" ADD CONSTRAINT "pos_void_reviews_note" CHECK (("pos_void_reviews"."outcome" IS NULL) = ("pos_void_reviews"."note" IS NULL));