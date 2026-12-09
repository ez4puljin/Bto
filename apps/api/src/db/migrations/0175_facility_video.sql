-- A seller's counter video beside the stamped photos (ADR-0312): a photo row says what it holds
-- (IMAGE or VIDEO, a video only on SHELF) and how many bytes its kept file weighs, so the month's
-- storage adds up from this table alone. Both columns only add: the running version ignores them.

ALTER TABLE "facility_photos" ADD COLUMN "media" text DEFAULT 'IMAGE' NOT NULL;--> statement-breakpoint
ALTER TABLE "facility_photos" ADD COLUMN "size_bytes" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "facility_photos" ADD CONSTRAINT "facility_photos_media" CHECK ("facility_photos"."media" = 'IMAGE' OR ("facility_photos"."media" = 'VIDEO' AND "facility_photos"."kind" = 'SHELF'));--> statement-breakpoint
ALTER TABLE "facility_photos" ADD CONSTRAINT "facility_photos_size" CHECK ("facility_photos"."size_bytes" >= 0);
--> statement-breakpoint
-- The photos already kept weigh what their stamped file does.
UPDATE "facility_photos" p SET "size_bytes" = f."size_bytes" FROM "files" f WHERE f."id" = p."file_id";
