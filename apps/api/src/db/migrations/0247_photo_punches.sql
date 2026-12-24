-- ADR-0398: attendance of a person without a phone, registered from a colleague's phone with a photo
-- (source COLLEAGUE), which HR confirms on the web. Only adds: the two CHECKs dropped here come back
-- wider, so every row already kept still passes. Hand-added: this comment and the last statement.
ALTER TABLE "hr_attendance_events" DROP CONSTRAINT "hr_attendance_events_source";--> statement-breakpoint
ALTER TABLE "hr_attendance_events" DROP CONSTRAINT "hr_attendance_events_app_fix";--> statement-breakpoint
ALTER TABLE "hr_attendance_events" ADD COLUMN "photo_file_id" bigint;--> statement-breakpoint
ALTER TABLE "hr_attendance_events" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "hr_attendance_events" ADD COLUMN "reviewed_by" bigint;--> statement-breakpoint
ALTER TABLE "hr_attendance_events" ADD CONSTRAINT "hr_attendance_events_photo_file_id_files_id_fk" FOREIGN KEY ("photo_file_id") REFERENCES "public"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_attendance_events" ADD CONSTRAINT "hr_attendance_events_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hr_attendance_events_photo_waiting_idx" ON "hr_attendance_events" USING btree ("at") WHERE "hr_attendance_events"."source" = 'COLLEAGUE' AND "hr_attendance_events"."reviewed_at" IS NULL AND "hr_attendance_events"."deleted_at" IS NULL;--> statement-breakpoint
ALTER TABLE "hr_attendance_events" ADD CONSTRAINT "hr_attendance_events_photo" CHECK (("hr_attendance_events"."source" = 'COLLEAGUE') = ("hr_attendance_events"."photo_file_id" IS NOT NULL)
        AND ("hr_attendance_events"."reviewed_at" IS NULL) = ("hr_attendance_events"."reviewed_by" IS NULL)
        AND ("hr_attendance_events"."reviewed_at" IS NULL OR "hr_attendance_events"."source" = 'COLLEAGUE'));--> statement-breakpoint
ALTER TABLE "hr_attendance_events" ADD CONSTRAINT "hr_attendance_events_source" CHECK ("hr_attendance_events"."source" IN ('APP', 'OFFICE', 'REQUEST', 'COLLEAGUE'));--> statement-breakpoint
ALTER TABLE "hr_attendance_events" ADD CONSTRAINT "hr_attendance_events_app_fix" CHECK ("hr_attendance_events"."source" NOT IN ('APP', 'COLLEAGUE') OR ("hr_attendance_events"."lat" IS NOT NULL AND "hr_attendance_events"."site_id" IS NOT NULL AND "hr_attendance_events"."distance_m" IS NOT NULL));--> statement-breakpoint
-- The ledger stays append-only for the app: beside the strike-out it may only write who confirmed.
GRANT UPDATE ("reviewed_at", "reviewed_by") ON "hr_attendance_events" TO app;
