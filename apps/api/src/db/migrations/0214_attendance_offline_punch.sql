ALTER TABLE "hr_attendance_events" ADD COLUMN "offline_arrived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "hr_attendance_events" ADD COLUMN "offline_clock" text;--> statement-breakpoint
ALTER TABLE "hr_attendance_events" ADD CONSTRAINT "hr_attendance_events_offline" CHECK (("hr_attendance_events"."offline_arrived_at" IS NULL) = ("hr_attendance_events"."offline_clock" IS NULL)
        AND ("hr_attendance_events"."offline_clock" IS NULL OR "hr_attendance_events"."offline_clock" IN ('STEADY', 'PHONE'))
        AND ("hr_attendance_events"."offline_arrived_at" IS NULL OR "hr_attendance_events"."offline_arrived_at" >= "hr_attendance_events"."at"));
