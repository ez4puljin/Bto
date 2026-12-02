CREATE TABLE "store_receiving_lines" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "store_receiving_lines_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"receiving_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"product_unit_id" bigint NOT NULL,
	"entered_qty" numeric(14, 3) NOT NULL,
	"factor_snapshot" numeric(18, 6) NOT NULL,
	"qty_base" numeric(14, 3) NOT NULL,
	"unit_price" numeric(14, 2) NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_receiving_lines_product_key" UNIQUE("receiving_id","product_id"),
	CONSTRAINT "store_receiving_lines_values" CHECK ("store_receiving_lines"."entered_qty" > 0 AND "store_receiving_lines"."qty_base" > 0 AND "store_receiving_lines"."factor_snapshot" > 0
        AND "store_receiving_lines"."unit_price" >= 0 AND "store_receiving_lines"."amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "store_receivings" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "store_receivings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"warehouse_id" bigint NOT NULL,
	"supplier_id" bigint NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"supplier_doc_no" text,
	"note" text,
	"note_photo_file_id" bigint,
	"return_note" text,
	"created_by" bigint,
	"submitted_at" timestamp with time zone,
	"submitted_by" bigint,
	"approved_at" timestamp with time zone,
	"approved_by" bigint,
	"receipt_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_receivings_status" CHECK ("store_receivings"."status" IN ('OPEN', 'SUBMITTED', 'APPROVED', 'CANCELLED')),
	CONSTRAINT "store_receivings_approved" CHECK (("store_receivings"."status" = 'APPROVED') = ("store_receivings"."receipt_id" IS NOT NULL AND "store_receivings"."approved_at" IS NOT NULL)),
	CONSTRAINT "store_receivings_submitted" CHECK ("store_receivings"."status" NOT IN ('SUBMITTED', 'APPROVED')
        OR ("store_receivings"."submitted_at" IS NOT NULL AND "store_receivings"."note_photo_file_id" IS NOT NULL)),
	CONSTRAINT "store_receivings_texts" CHECK (("store_receivings"."supplier_doc_no" IS NULL OR length("store_receivings"."supplier_doc_no") BETWEEN 1 AND 50)
        AND ("store_receivings"."note" IS NULL OR length("store_receivings"."note") BETWEEN 1 AND 500)
        AND ("store_receivings"."return_note" IS NULL OR length("store_receivings"."return_note") BETWEEN 1 AND 500))
);
--> statement-breakpoint
ALTER TABLE "goods_receipts" DROP CONSTRAINT "goods_receipts_origin";--> statement-breakpoint
ALTER TABLE "user_notifications" DROP CONSTRAINT "user_notifications_kind";--> statement-breakpoint
ALTER TABLE "user_notifications" ADD COLUMN "store_receiving_id" bigint;--> statement-breakpoint
ALTER TABLE "store_receiving_lines" ADD CONSTRAINT "store_receiving_lines_receiving_id_store_receivings_id_fk" FOREIGN KEY ("receiving_id") REFERENCES "public"."store_receivings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receiving_lines" ADD CONSTRAINT "store_receiving_lines_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receiving_lines" ADD CONSTRAINT "store_receiving_lines_product_unit_id_product_units_id_fk" FOREIGN KEY ("product_unit_id") REFERENCES "public"."product_units"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receivings" ADD CONSTRAINT "store_receivings_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receivings" ADD CONSTRAINT "store_receivings_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receivings" ADD CONSTRAINT "store_receivings_note_photo_file_id_files_id_fk" FOREIGN KEY ("note_photo_file_id") REFERENCES "public"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receivings" ADD CONSTRAINT "store_receivings_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receivings" ADD CONSTRAINT "store_receivings_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receivings" ADD CONSTRAINT "store_receivings_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receivings" ADD CONSTRAINT "store_receivings_receipt_id_goods_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."goods_receipts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "store_receivings_status_idx" ON "store_receivings" USING btree ("status","id");--> statement-breakpoint
CREATE INDEX "store_receivings_warehouse_idx" ON "store_receivings" USING btree ("warehouse_id","status","id");--> statement-breakpoint
CREATE INDEX "store_receivings_supplier_idx" ON "store_receivings" USING btree ("supplier_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "store_receivings_receipt_key" ON "store_receivings" USING btree ("receipt_id") WHERE "store_receivings"."receipt_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "user_notifications" ADD CONSTRAINT "user_notifications_store_receiving_id_store_receivings_id_fk" FOREIGN KEY ("store_receiving_id") REFERENCES "public"."store_receivings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "user_notifications_receiving_user" ON "user_notifications" USING btree ("kind","store_receiving_id","user_id") WHERE "user_notifications"."store_receiving_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_origin" CHECK ("goods_receipts"."origin" IN ('MANUAL', 'IMPORT', 'ORDER', 'STORE'));--> statement-breakpoint
ALTER TABLE "user_notifications" ADD CONSTRAINT "user_notifications_receiving" CHECK (("user_notifications"."kind" = 'RECEIVING_PRICE') = ("user_notifications"."store_receiving_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "user_notifications" ADD CONSTRAINT "user_notifications_kind" CHECK ("user_notifications"."kind" IN ('ORDER_SOLD', 'PHONE_ORDER', 'PHONE_CALLBACK', 'RECEIVING_PRICE'));--> statement-breakpoint
-- A receiving is cancelled, never deleted (ADR-0271); its lines may be.
REVOKE DELETE, TRUNCATE ON "store_receivings" FROM app;
