-- «Орчны хяналт» (ADR-0271): the store's check points (chillers, freezers, the hall) and cleaning
-- tasks, the floor organiser's daily readings and the cleaners' stamped photos with their ratings.
-- Nothing is deleted: a point or task is archived, an old photo's picture is purged (its row stays).

CREATE TABLE "facility_cleaning_tasks" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "facility_cleaning_tasks_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "facility_cleaning_tasks_name" CHECK (length(btrim("facility_cleaning_tasks"."name")) BETWEEN 1 AND 60)
);
--> statement-breakpoint
CREATE TABLE "facility_photos" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "facility_photos_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"check_date" date NOT NULL,
	"task_id" bigint NOT NULL,
	"file_id" bigint NOT NULL,
	"taken_at" timestamp with time zone NOT NULL,
	"taken_by" bigint NOT NULL,
	"device_taken_at" timestamp with time zone,
	"rating" text,
	"rating_note" text,
	"rated_at" timestamp with time zone,
	"rated_by" bigint,
	"purged_at" timestamp with time zone,
	CONSTRAINT "facility_photos_file" UNIQUE("file_id"),
	CONSTRAINT "facility_photos_rating" CHECK ("facility_photos"."rating" IS NULL OR "facility_photos"."rating" IN ('GOOD', 'FAIR', 'POOR')),
	CONSTRAINT "facility_photos_rated" CHECK (("facility_photos"."rating" IS NULL) = ("facility_photos"."rated_at" IS NULL) AND ("facility_photos"."rated_at" IS NULL) = ("facility_photos"."rated_by" IS NULL)),
	CONSTRAINT "facility_photos_rating_note" CHECK ("facility_photos"."rating_note" IS NULL OR length("facility_photos"."rating_note") <= 300)
);
--> statement-breakpoint
CREATE TABLE "facility_points" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "facility_points_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"min_value" numeric(5, 1),
	"max_value" numeric(5, 1),
	"sort_order" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "facility_points_kind" CHECK ("facility_points"."kind" IN ('CHILLER', 'FREEZER', 'HALL_TEMP', 'HALL_HUMIDITY')),
	CONSTRAINT "facility_points_name" CHECK (length(btrim("facility_points"."name")) BETWEEN 1 AND 60),
	CONSTRAINT "facility_points_range" CHECK ("facility_points"."min_value" IS NULL OR "facility_points"."max_value" IS NULL OR "facility_points"."min_value" <= "facility_points"."max_value")
);
--> statement-breakpoint
CREATE TABLE "facility_readings" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "facility_readings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"check_date" date NOT NULL,
	"point_id" bigint NOT NULL,
	"value" numeric(5, 1) NOT NULL,
	"out_of_range" boolean NOT NULL,
	"note" text,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recorded_by" bigint NOT NULL,
	CONSTRAINT "facility_readings_day" UNIQUE("check_date","point_id"),
	CONSTRAINT "facility_readings_note" CHECK ("facility_readings"."note" IS NULL OR length("facility_readings"."note") <= 300)
);
--> statement-breakpoint
ALTER TABLE "facility_photos" ADD CONSTRAINT "facility_photos_task_id_facility_cleaning_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."facility_cleaning_tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facility_photos" ADD CONSTRAINT "facility_photos_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facility_photos" ADD CONSTRAINT "facility_photos_taken_by_users_id_fk" FOREIGN KEY ("taken_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facility_photos" ADD CONSTRAINT "facility_photos_rated_by_users_id_fk" FOREIGN KEY ("rated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facility_readings" ADD CONSTRAINT "facility_readings_point_id_facility_points_id_fk" FOREIGN KEY ("point_id") REFERENCES "public"."facility_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facility_readings" ADD CONSTRAINT "facility_readings_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "facility_photos_day_idx" ON "facility_photos" USING btree ("check_date","taken_at");--> statement-breakpoint
CREATE INDEX "facility_photos_unrated_idx" ON "facility_photos" USING btree ("check_date") WHERE "facility_photos"."rating" IS NULL;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON "facility_points", "facility_cleaning_tasks", "facility_readings", "facility_photos" FROM app;
--> statement-breakpoint
-- The paper sheet «Тоног төхөөрөмж ба орчны хяналт, цэвэрлэгээний нэгдсэн хүснэгт» (owner
-- 2026-12-02): chillers 1–6 at +1…+5 °C, freezers 1–10 at -18 °C or colder, the hall at +18…+22 °C
-- and 40…60 % humidity; the three daily cleaning columns. The organiser's settings change them.
INSERT INTO "facility_points" ("kind", "name", "min_value", "max_value", "sort_order")
SELECT 'CHILLER', 'Хөргүүр ' || n, 1, 5, n FROM generate_series(1, 6) AS n
UNION ALL
SELECT 'FREEZER', 'Хөлдөөгч ' || n, NULL, -18, 100 + n FROM generate_series(1, 10) AS n
UNION ALL
SELECT 'HALL_TEMP', 'Заалны хэм', 18, 22, 201
UNION ALL
SELECT 'HALL_HUMIDITY', 'Заалны чийгшил', 40, 60, 202;
--> statement-breakpoint
INSERT INTO "facility_cleaning_tasks" ("name", "sort_order") VALUES
  ('Шал угаалт', 1),
  ('Гадаргуу арчих', 2),
  ('Хог хаягдал', 3);
