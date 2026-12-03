-- «Бичлэгтэй тоолох» (owner 2026-12-04, ADR-0282): a count may ask for a short clip of every product
-- as it is counted; the clip is a file of kind inventory.count_video on its entry.

ALTER TABLE "stock_count_entries" ADD COLUMN "video_file_id" bigint;--> statement-breakpoint
ALTER TABLE "stocktakes" ADD COLUMN "require_video" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_count_entries" ADD CONSTRAINT "stock_count_entries_video_file_id_files_id_fk" FOREIGN KEY ("video_file_id") REFERENCES "public"."files"("id") ON DELETE no action ON UPDATE no action;
