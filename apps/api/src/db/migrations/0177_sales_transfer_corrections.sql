CREATE TABLE "sales_transfer_correction_lines" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sales_transfer_correction_lines_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"correction_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"qty_before" numeric(14, 3) NOT NULL,
	"qty_after" numeric(14, 3) NOT NULL,
	CONSTRAINT "sales_transfer_correction_lines_key" UNIQUE("correction_id","product_id"),
	CONSTRAINT "sales_transfer_correction_lines_qty" CHECK ("sales_transfer_correction_lines"."qty_before" >= 0 AND "sales_transfer_correction_lines"."qty_after" >= 0 AND "sales_transfer_correction_lines"."qty_before" <> "sales_transfer_correction_lines"."qty_after")
);
--> statement-breakpoint
CREATE TABLE "sales_transfer_corrections" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sales_transfer_corrections_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"order_id" bigint NOT NULL,
	"transfer_id" bigint NOT NULL,
	"return_transfer_id" bigint,
	"extra_transfer_id" bigint,
	"note" text NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_transfer_corrections_note" CHECK (char_length("sales_transfer_corrections"."note") BETWEEN 1 AND 300),
	CONSTRAINT "sales_transfer_corrections_moves" CHECK ("sales_transfer_corrections"."return_transfer_id" IS NOT NULL OR "sales_transfer_corrections"."extra_transfer_id" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "sales_order_lines" DROP CONSTRAINT "sales_order_lines_picked";--> statement-breakpoint
ALTER TABLE "sales_transfer_correction_lines" ADD CONSTRAINT "sales_transfer_correction_lines_correction_id_sales_transfer_corrections_id_fk" FOREIGN KEY ("correction_id") REFERENCES "public"."sales_transfer_corrections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_transfer_correction_lines" ADD CONSTRAINT "sales_transfer_correction_lines_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_transfer_corrections" ADD CONSTRAINT "sales_transfer_corrections_order_id_sales_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."sales_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_transfer_corrections" ADD CONSTRAINT "sales_transfer_corrections_transfer_id_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."transfers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_transfer_corrections" ADD CONSTRAINT "sales_transfer_corrections_return_transfer_id_transfers_id_fk" FOREIGN KEY ("return_transfer_id") REFERENCES "public"."transfers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_transfer_corrections" ADD CONSTRAINT "sales_transfer_corrections_extra_transfer_id_transfers_id_fk" FOREIGN KEY ("extra_transfer_id") REFERENCES "public"."transfers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_transfer_corrections" ADD CONSTRAINT "sales_transfer_corrections_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sales_transfer_correction_lines_product_idx" ON "sales_transfer_correction_lines" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "sales_transfer_corrections_order_idx" ON "sales_transfer_corrections" USING btree ("order_id","id");--> statement-breakpoint
CREATE INDEX "sales_transfer_corrections_transfer_idx" ON "sales_transfer_corrections" USING btree ("transfer_id");--> statement-breakpoint
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sales_order_lines_picked" CHECK (("sales_order_lines"."qty_picked" IS NULL OR "sales_order_lines"."qty_picked" >= 0) AND ("sales_order_lines"."qty_delivered" IS NULL OR ("sales_order_lines"."qty_picked" IS NOT NULL AND "sales_order_lines"."qty_delivered" >= 0)));--> statement-breakpoint
-- Written once, never changed or removed (ADR-0314).
REVOKE UPDATE, DELETE, TRUNCATE ON "sales_transfer_corrections" FROM app;--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "sales_transfer_correction_lines" FROM app;
