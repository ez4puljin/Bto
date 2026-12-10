ALTER TABLE "pos_conversion_locations" ADD COLUMN "auto_min" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "sales_orders" ADD COLUMN "auto_reason" text;--> statement-breakpoint
CREATE INDEX "sales_orders_auto_idx" ON "sales_orders" USING btree ("pipeline_id","id") WHERE "sales_orders"."auto_reason" IS NOT NULL AND "sales_orders"."cancelled_at" IS NULL;--> statement-breakpoint
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_auto_reason" CHECK ("sales_orders"."auto_reason" IN ('HALL_MIN'));-- ADR-0330: a hall orders by itself from its products' minimums (pos_conversion_locations.auto_min); sales_orders.auto_reason marks the order the system made.
