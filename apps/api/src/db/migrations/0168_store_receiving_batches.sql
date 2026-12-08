CREATE TABLE "price_reviews" (
	"event_id" bigint PRIMARY KEY NOT NULL,
	"product_id" bigint NOT NULL,
	"outcome" text NOT NULL,
	"price" numeric(14, 2),
	"reviewed_by" bigint,
	"reviewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_reviews_outcome" CHECK ("price_reviews"."outcome" IN ('ACCEPTED', 'KEPT', 'SET')),
	CONSTRAINT "price_reviews_price" CHECK (("price_reviews"."outcome" = 'KEPT') = ("price_reviews"."price" IS NULL) AND ("price_reviews"."price" IS NULL OR ("price_reviews"."price" > 0 AND "price_reviews"."price" = trunc("price_reviews"."price"))))
);
--> statement-breakpoint
CREATE TABLE "store_receiving_batches" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "store_receiving_batches_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"warehouse_id" bigint NOT NULL,
	"business_date" date NOT NULL,
	"note" text,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"created_by" bigint,
	"closed_at" timestamp with time zone,
	"closed_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_receiving_batches_status" CHECK ("store_receiving_batches"."status" IN ('OPEN', 'CLOSED', 'CANCELLED')),
	CONSTRAINT "store_receiving_batches_closed" CHECK (("store_receiving_batches"."status" = 'OPEN') = ("store_receiving_batches"."closed_at" IS NULL)),
	CONSTRAINT "store_receiving_batches_note" CHECK ("store_receiving_batches"."note" IS NULL OR length("store_receiving_batches"."note") BETWEEN 1 AND 500)
);
--> statement-breakpoint
CREATE TABLE "store_receiving_line_corrections" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "store_receiving_line_corrections_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"receiving_id" bigint NOT NULL,
	"line_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"entered_by" bigint,
	"corrected_by" bigint,
	"before_qty" numeric(14, 3) NOT NULL,
	"before_unit_price" numeric(14, 2) NOT NULL,
	"after_qty" numeric(14, 3),
	"after_unit_price" numeric(14, 2),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_receiving_line_corrections_kind" CHECK ("store_receiving_line_corrections"."kind" IN ('CHANGE', 'DELETE')),
	CONSTRAINT "store_receiving_line_corrections_after" CHECK (("store_receiving_line_corrections"."kind" = 'DELETE') = ("store_receiving_line_corrections"."after_qty" IS NULL AND "store_receiving_line_corrections"."after_unit_price" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "store_receiving_staff_daily" (
	"user_id" bigint NOT NULL,
	"work_date" date NOT NULL,
	"lines_matched" integer DEFAULT 0 NOT NULL,
	"qty_matched" numeric(14, 3) DEFAULT 0 NOT NULL,
	"amount_matched" numeric(14, 2) DEFAULT 0 NOT NULL,
	"lines_corrected" integer DEFAULT 0 NOT NULL,
	"corrections" integer DEFAULT 0 NOT NULL,
	"suppliers_matched" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_receiving_staff_daily_user_id_work_date_pk" PRIMARY KEY("user_id","work_date"),
	CONSTRAINT "store_receiving_staff_daily_values" CHECK ("store_receiving_staff_daily"."lines_matched" >= 0 AND "store_receiving_staff_daily"."lines_corrected" >= 0 AND "store_receiving_staff_daily"."corrections" >= 0
        AND "store_receiving_staff_daily"."suppliers_matched" >= 0)
);
--> statement-breakpoint
ALTER TABLE "store_receivings" DROP CONSTRAINT "store_receivings_submitted";--> statement-breakpoint
ALTER TABLE "store_receiving_lines" ADD COLUMN "entered_by" bigint;--> statement-breakpoint
ALTER TABLE "store_receiving_lines" ADD COLUMN "correction_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "store_receivings" ADD COLUMN "batch_id" bigint;--> statement-breakpoint
ALTER TABLE "price_reviews" ADD CONSTRAINT "price_reviews_event_id_base_price_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."base_price_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_reviews" ADD CONSTRAINT "price_reviews_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_reviews" ADD CONSTRAINT "price_reviews_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receiving_batches" ADD CONSTRAINT "store_receiving_batches_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receiving_batches" ADD CONSTRAINT "store_receiving_batches_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receiving_batches" ADD CONSTRAINT "store_receiving_batches_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receiving_line_corrections" ADD CONSTRAINT "store_receiving_line_corrections_receiving_id_store_receivings_id_fk" FOREIGN KEY ("receiving_id") REFERENCES "public"."store_receivings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receiving_line_corrections" ADD CONSTRAINT "store_receiving_line_corrections_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receiving_line_corrections" ADD CONSTRAINT "store_receiving_line_corrections_entered_by_users_id_fk" FOREIGN KEY ("entered_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receiving_line_corrections" ADD CONSTRAINT "store_receiving_line_corrections_corrected_by_users_id_fk" FOREIGN KEY ("corrected_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receiving_staff_daily" ADD CONSTRAINT "store_receiving_staff_daily_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "price_reviews_product_idx" ON "price_reviews" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "store_receiving_batches_status_idx" ON "store_receiving_batches" USING btree ("status","id");--> statement-breakpoint
CREATE INDEX "store_receiving_batches_warehouse_idx" ON "store_receiving_batches" USING btree ("warehouse_id","id");--> statement-breakpoint
CREATE INDEX "store_receiving_line_corrections_receiving_idx" ON "store_receiving_line_corrections" USING btree ("receiving_id","id");--> statement-breakpoint
CREATE INDEX "store_receiving_line_corrections_entered_idx" ON "store_receiving_line_corrections" USING btree ("entered_by","created_at");--> statement-breakpoint
CREATE INDEX "store_receiving_staff_daily_date_idx" ON "store_receiving_staff_daily" USING btree ("work_date");--> statement-breakpoint
ALTER TABLE "store_receiving_lines" ADD CONSTRAINT "store_receiving_lines_entered_by_users_id_fk" FOREIGN KEY ("entered_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receivings" ADD CONSTRAINT "store_receivings_batch_id_store_receiving_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."store_receiving_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "store_receivings_batch_idx" ON "store_receivings" USING btree ("batch_id","id") WHERE "store_receivings"."batch_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "store_receivings_batch_open_supplier" ON "store_receivings" USING btree ("batch_id","supplier_id") WHERE "store_receivings"."batch_id" IS NOT NULL AND "store_receivings"."status" = 'OPEN';--> statement-breakpoint
ALTER TABLE "store_receiving_lines" ADD CONSTRAINT "store_receiving_lines_corrections" CHECK ("store_receiving_lines"."correction_count" >= 0);--> statement-breakpoint
ALTER TABLE "store_receivings" ADD CONSTRAINT "store_receivings_submitted" CHECK ("store_receivings"."status" NOT IN ('SUBMITTED', 'APPROVED')
        OR "store_receivings"."batch_id" IS NOT NULL
        OR ("store_receivings"."submitted_at" IS NOT NULL AND "store_receivings"."note_photo_file_id" IS NOT NULL));--> statement-breakpoint
-- A day's receiving is closed or cancelled, never deleted; corrections and price answers are a
-- record (ADR-0307).
REVOKE DELETE, TRUNCATE ON "store_receiving_batches" FROM app;--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "store_receiving_line_corrections" FROM app;--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "price_reviews" FROM app;--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON "store_receiving_staff_daily" FROM app;
