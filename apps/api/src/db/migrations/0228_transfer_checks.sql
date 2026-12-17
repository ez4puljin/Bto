CREATE TABLE "sales_transfer_check_lines" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sales_transfer_check_lines_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"check_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"sent_qty" numeric(14, 3) NOT NULL,
	"arrived_qty" numeric(14, 3),
	"counted_by" bigint,
	"counted_at" timestamp with time zone,
	CONSTRAINT "sales_transfer_check_lines_key" UNIQUE("check_id","product_id"),
	CONSTRAINT "sales_transfer_check_lines_qty" CHECK ("sales_transfer_check_lines"."sent_qty" >= 0 AND ("sales_transfer_check_lines"."arrived_qty" IS NULL OR "sales_transfer_check_lines"."arrived_qty" >= 0))
);
--> statement-breakpoint
CREATE TABLE "sales_transfer_checks" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sales_transfer_checks_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"order_id" bigint NOT NULL,
	"warehouse_id" bigint NOT NULL,
	"status" text NOT NULL,
	"counted_by" bigint,
	"counted_at" timestamp with time zone,
	"confirmed_by" bigint,
	"confirmed_at" timestamp with time zone,
	"return_reason" text,
	"returned_by" bigint,
	"returned_at" timestamp with time zone,
	"correction_ids" jsonb,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_transfer_checks_key" UNIQUE("order_id","warehouse_id"),
	CONSTRAINT "sales_transfer_checks_status" CHECK ("sales_transfer_checks"."status" IN ('COUNTING', 'COUNTED', 'RETURNED', 'DONE')),
	CONSTRAINT "sales_transfer_checks_reason" CHECK ("sales_transfer_checks"."return_reason" IS NULL OR char_length("sales_transfer_checks"."return_reason") BETWEEN 1 AND 300)
);
--> statement-breakpoint
ALTER TABLE "sales_transfer_check_lines" ADD CONSTRAINT "sales_transfer_check_lines_check_id_sales_transfer_checks_id_fk" FOREIGN KEY ("check_id") REFERENCES "public"."sales_transfer_checks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_transfer_check_lines" ADD CONSTRAINT "sales_transfer_check_lines_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_transfer_check_lines" ADD CONSTRAINT "sales_transfer_check_lines_counted_by_users_id_fk" FOREIGN KEY ("counted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_transfer_checks" ADD CONSTRAINT "sales_transfer_checks_order_id_sales_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."sales_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_transfer_checks" ADD CONSTRAINT "sales_transfer_checks_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_transfer_checks" ADD CONSTRAINT "sales_transfer_checks_counted_by_users_id_fk" FOREIGN KEY ("counted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_transfer_checks" ADD CONSTRAINT "sales_transfer_checks_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_transfer_checks" ADD CONSTRAINT "sales_transfer_checks_returned_by_users_id_fk" FOREIGN KEY ("returned_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_transfer_checks" ADD CONSTRAINT "sales_transfer_checks_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sales_transfer_checks_status_idx" ON "sales_transfer_checks" USING btree ("status");--> statement-breakpoint
-- ADR-0375: a check is never deleted; its history stays.
REVOKE DELETE, TRUNCATE ON "sales_transfer_checks" FROM app;--> statement-breakpoint
REVOKE TRUNCATE ON "sales_transfer_check_lines" FROM app;
