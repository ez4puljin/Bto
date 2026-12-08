-- ADR-0309 (owner 2026-12-09): the supermarket's conversions. The hall orders goods from the warehouse
-- through a transfer pipeline of the boards and turns them into other products in the hall; the stock
-- moves as document CV (CONVERSION_OUT / CONVERSION_IN). Adds only (ADR-0298): new tables, and the
-- ledger's and the reservations' CHECKs widened to the new document and movements.
CREATE TABLE "pos_conversion_groups" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pos_conversion_groups_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"conversion_id" bigint NOT NULL,
	"position" smallint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pos_conversion_inputs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pos_conversion_inputs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"conversion_id" bigint NOT NULL,
	"group_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"qty_base" numeric(14, 3),
	"unit_cost" numeric(14, 4),
	CONSTRAINT "pos_conversion_inputs_qty" CHECK ("pos_conversion_inputs"."qty_base" IS NULL OR "pos_conversion_inputs"."qty_base" > 0)
);
--> statement-breakpoint
CREATE TABLE "pos_conversion_locations" (
	"warehouse_id" bigint PRIMARY KEY NOT NULL,
	"pipeline_id" bigint NOT NULL,
	"stage_id" bigint NOT NULL,
	"customer_id" bigint NOT NULL,
	"updated_by" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pos_conversion_outputs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pos_conversion_outputs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"conversion_id" bigint NOT NULL,
	"group_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"qty_base" numeric(14, 3) NOT NULL,
	"unit_cost" numeric(14, 4),
	CONSTRAINT "pos_conversion_outputs_qty" CHECK ("pos_conversion_outputs"."qty_base" > 0)
);
--> statement-breakpoint
CREATE TABLE "pos_conversions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pos_conversions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"number" text,
	"warehouse_id" bigint NOT NULL,
	"sales_order_id" bigint NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"note" text,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"posted_by" bigint,
	"posted_at" timestamp with time zone,
	"cancelled_by" bigint,
	"cancelled_at" timestamp with time zone,
	CONSTRAINT "pos_conversions_status" CHECK ("pos_conversions"."status" IN ('OPEN', 'POSTED', 'CANCELLED')),
	CONSTRAINT "pos_conversions_posted" CHECK (("pos_conversions"."status" = 'POSTED') = ("pos_conversions"."posted_at" IS NOT NULL AND "pos_conversions"."number" IS NOT NULL)),
	CONSTRAINT "pos_conversions_cancelled" CHECK (("pos_conversions"."status" = 'CANCELLED') = ("pos_conversions"."cancelled_at" IS NOT NULL)),
	CONSTRAINT "pos_conversions_note" CHECK ("pos_conversions"."note" IS NULL OR length("pos_conversions"."note") BETWEEN 1 AND 500)
);
--> statement-breakpoint
ALTER TABLE "stock_reservations" DROP CONSTRAINT "stock_reservations_doc_type";--> statement-breakpoint
ALTER TABLE "pos_conversion_groups" ADD CONSTRAINT "pos_conversion_groups_conversion_id_pos_conversions_id_fk" FOREIGN KEY ("conversion_id") REFERENCES "public"."pos_conversions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_conversion_inputs" ADD CONSTRAINT "pos_conversion_inputs_conversion_id_pos_conversions_id_fk" FOREIGN KEY ("conversion_id") REFERENCES "public"."pos_conversions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_conversion_inputs" ADD CONSTRAINT "pos_conversion_inputs_group_id_pos_conversion_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."pos_conversion_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_conversion_inputs" ADD CONSTRAINT "pos_conversion_inputs_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_conversion_locations" ADD CONSTRAINT "pos_conversion_locations_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_conversion_locations" ADD CONSTRAINT "pos_conversion_locations_pipeline_id_sales_pipelines_id_fk" FOREIGN KEY ("pipeline_id") REFERENCES "public"."sales_pipelines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_conversion_locations" ADD CONSTRAINT "pos_conversion_locations_stage_id_sales_stages_id_fk" FOREIGN KEY ("stage_id") REFERENCES "public"."sales_stages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_conversion_locations" ADD CONSTRAINT "pos_conversion_locations_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_conversion_locations" ADD CONSTRAINT "pos_conversion_locations_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_conversion_outputs" ADD CONSTRAINT "pos_conversion_outputs_conversion_id_pos_conversions_id_fk" FOREIGN KEY ("conversion_id") REFERENCES "public"."pos_conversions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_conversion_outputs" ADD CONSTRAINT "pos_conversion_outputs_group_id_pos_conversion_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."pos_conversion_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_conversion_outputs" ADD CONSTRAINT "pos_conversion_outputs_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_conversions" ADD CONSTRAINT "pos_conversions_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_conversions" ADD CONSTRAINT "pos_conversions_sales_order_id_sales_orders_id_fk" FOREIGN KEY ("sales_order_id") REFERENCES "public"."sales_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_conversions" ADD CONSTRAINT "pos_conversions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_conversions" ADD CONSTRAINT "pos_conversions_posted_by_users_id_fk" FOREIGN KEY ("posted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_conversions" ADD CONSTRAINT "pos_conversions_cancelled_by_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pos_conversion_groups_position" ON "pos_conversion_groups" USING btree ("conversion_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_conversion_inputs_product" ON "pos_conversion_inputs" USING btree ("conversion_id","product_id");--> statement-breakpoint
CREATE INDEX "pos_conversion_inputs_group_idx" ON "pos_conversion_inputs" USING btree ("group_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_conversion_outputs_product" ON "pos_conversion_outputs" USING btree ("group_id","product_id");--> statement-breakpoint
CREATE INDEX "pos_conversion_outputs_conversion_idx" ON "pos_conversion_outputs" USING btree ("conversion_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_conversions_sales_order" ON "pos_conversions" USING btree ("sales_order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_conversions_number" ON "pos_conversions" USING btree ("number");--> statement-breakpoint
CREATE INDEX "pos_conversions_list_idx" ON "pos_conversions" USING btree ("status","id");--> statement-breakpoint
ALTER TABLE "stock_reservations" ADD CONSTRAINT "stock_reservations_doc_type" CHECK ("stock_reservations"."doc_type" IN ('GR', 'BM', 'TR', 'ADJ', 'ST', 'PK', 'TRIP', 'SO', 'POS', 'CN', 'GI', 'CV'));--> statement-breakpoint
-- By hand: a conversion order is never deleted; its groups are replaced while it is OPEN.
REVOKE DELETE, TRUNCATE ON "pos_conversions" FROM app;--> statement-breakpoint
-- The ledger takes the conversion: its document type and its two movements (0006 is hand-written).
ALTER TABLE "stock_ledger" DROP CONSTRAINT "stock_ledger_doc_type";--> statement-breakpoint
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_doc_type" CHECK ("doc_type" IN ('GR', 'BM', 'TR',
  'ADJ', 'ST', 'PK', 'TRIP', 'SO', 'POS', 'CN', 'GI', 'CV'));--> statement-breakpoint
ALTER TABLE "stock_ledger" DROP CONSTRAINT "stock_ledger_movement_type";--> statement-breakpoint
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_movement_type" CHECK ("movement_type" IN ('RECEIPT',
  'PUTAWAY_OUT', 'PUTAWAY_IN', 'BIN_MOVE_OUT', 'BIN_MOVE_IN', 'PICK_OUT', 'PICK_IN', 'DISPATCH_OUT',
  'DISPATCH_IN', 'DELIVERY_ISSUE', 'POS_SALE', 'GOODS_ISSUE', 'GOODS_ISSUE_REVERSAL', 'TRANSFER_OUT',
  'TRANSFER_IN', 'RETURN_IN', 'ADJUSTMENT', 'COUNT_CORRECTION', 'CONVERSION_OUT', 'CONVERSION_IN'));--> statement-breakpoint
ALTER TABLE "stock_ledger" DROP CONSTRAINT "stock_ledger_sign";--> statement-breakpoint
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_sign" CHECK (CASE
  WHEN "movement_type" IN ('RECEIPT', 'PUTAWAY_IN', 'BIN_MOVE_IN', 'PICK_IN', 'DISPATCH_IN', 'TRANSFER_IN',
    'RETURN_IN', 'GOODS_ISSUE_REVERSAL', 'CONVERSION_IN') THEN "qty_base" > 0
  WHEN "movement_type" IN ('PUTAWAY_OUT', 'BIN_MOVE_OUT', 'PICK_OUT', 'DISPATCH_OUT', 'DELIVERY_ISSUE',
    'POS_SALE', 'GOODS_ISSUE', 'TRANSFER_OUT', 'CONVERSION_OUT') THEN "qty_base" < 0
  ELSE true END);
