-- ADR-0385: «KPI-ийн үнэлгээ» (a rating per person, KPI item and period, with its photos), the library
-- of measures a KPI item may name, what a payslip's score was computed from, and the day KPI results
-- are counted from. Only adds and widens; hand-added: this comment and the REVOKEs.
CREATE TABLE "payroll_kpi_rating_photos" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "payroll_kpi_rating_photos_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"rating_id" bigint,
	"file_id" bigint NOT NULL,
	"taken_by" bigint NOT NULL,
	"taken_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payroll_kpi_ratings" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "payroll_kpi_ratings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" bigint NOT NULL,
	"position_id" bigint NOT NULL,
	"item_key" text NOT NULL,
	"item_name" text NOT NULL,
	"frequency" text NOT NULL,
	"period_date" date NOT NULL,
	"outcome" text NOT NULL,
	"comment" text,
	"rated_by" bigint NOT NULL,
	"rated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"history" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_kpi_ratings_frequency" CHECK ("payroll_kpi_ratings"."frequency" IN ('DAILY', 'WEEKLY', 'BIWEEKLY')),
	CONSTRAINT "payroll_kpi_ratings_outcome" CHECK ("payroll_kpi_ratings"."outcome" IN ('GOOD', 'FAIR', 'POOR', 'NOT_WORKED')),
	CONSTRAINT "payroll_kpi_ratings_comment" CHECK ("payroll_kpi_ratings"."comment" IS NULL OR length(btrim("payroll_kpi_ratings"."comment")) BETWEEN 1 AND 500),
	CONSTRAINT "payroll_kpi_ratings_reason" CHECK ("payroll_kpi_ratings"."outcome" NOT IN ('FAIR', 'POOR') OR "payroll_kpi_ratings"."comment" IS NOT NULL),
	CONSTRAINT "payroll_kpi_ratings_not_self" CHECK ("payroll_kpi_ratings"."user_id" <> "payroll_kpi_ratings"."rated_by"),
	CONSTRAINT "payroll_kpi_ratings_history" CHECK (jsonb_typeof("payroll_kpi_ratings"."history") = 'array')
);
--> statement-breakpoint
ALTER TABLE "payroll_line_items" DROP CONSTRAINT "payroll_line_items_source";--> statement-breakpoint
ALTER TABLE "payroll_line_items" ADD COLUMN "basis" jsonb;--> statement-breakpoint
ALTER TABLE "payroll_settings" ADD COLUMN "kpi_from" date;--> statement-breakpoint
ALTER TABLE "payroll_kpi_rating_photos" ADD CONSTRAINT "payroll_kpi_rating_photos_rating_id_payroll_kpi_ratings_id_fk" FOREIGN KEY ("rating_id") REFERENCES "public"."payroll_kpi_ratings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_kpi_rating_photos" ADD CONSTRAINT "payroll_kpi_rating_photos_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_kpi_rating_photos" ADD CONSTRAINT "payroll_kpi_rating_photos_taken_by_users_id_fk" FOREIGN KEY ("taken_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_kpi_ratings" ADD CONSTRAINT "payroll_kpi_ratings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_kpi_ratings" ADD CONSTRAINT "payroll_kpi_ratings_position_id_hr_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."hr_positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_kpi_ratings" ADD CONSTRAINT "payroll_kpi_ratings_rated_by_users_id_fk" FOREIGN KEY ("rated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_kpi_rating_photos_file" ON "payroll_kpi_rating_photos" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX "payroll_kpi_rating_photos_rating_idx" ON "payroll_kpi_rating_photos" USING btree ("rating_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_kpi_ratings_period" ON "payroll_kpi_ratings" USING btree ("user_id","item_key","period_date");--> statement-breakpoint
CREATE INDEX "payroll_kpi_ratings_date_idx" ON "payroll_kpi_ratings" USING btree ("period_date");--> statement-breakpoint
ALTER TABLE "payroll_line_items" ADD CONSTRAINT "payroll_line_items_source" CHECK ("payroll_line_items"."source" IN ('ATTENDANCE', 'MANUAL', 'SALES_PLAN', 'SALES_RACE', 'SHELF_REVIEW', 'STOCK_ORDERING', 'STOCK_COUNTS', 'RECEIVING_ACCURACY', 'TILL_VOIDS', 'RECEIPT_EDITS', 'CAMERA_CHECKS', 'EQUIPMENT_CHECKS'));--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON payroll_kpi_ratings FROM app;--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON payroll_kpi_rating_photos FROM app;
