-- ADR-0264: the finished picture is kept as a file for the gallery; a removal is recorded, never deleted.
ALTER TABLE "marketing_images" ADD COLUMN "file_id" bigint;--> statement-breakpoint
ALTER TABLE "marketing_images" ADD COLUMN "thumb_file_id" bigint;--> statement-breakpoint
ALTER TABLE "marketing_images" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "marketing_images" ADD COLUMN "removed_by" bigint;--> statement-breakpoint
ALTER TABLE "marketing_images" ADD CONSTRAINT "marketing_images_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketing_images" ADD CONSTRAINT "marketing_images_thumb_file_id_files_id_fk" FOREIGN KEY ("thumb_file_id") REFERENCES "public"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketing_images" ADD CONSTRAINT "marketing_images_removed_by_users_id_fk" FOREIGN KEY ("removed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "marketing_images_gallery_idx" ON "marketing_images" USING btree ("id") WHERE "marketing_images"."file_id" IS NOT NULL AND "marketing_images"."removed_at" IS NULL;--> statement-breakpoint
ALTER TABLE "marketing_images" ADD CONSTRAINT "marketing_images_files" CHECK (("marketing_images"."file_id" IS NULL) = ("marketing_images"."thumb_file_id" IS NULL));
