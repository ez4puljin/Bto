ALTER TABLE "sales_orders" DROP CONSTRAINT "sales_orders_auto_reason";--> statement-breakpoint
ALTER TABLE "pos_conversion_locations" ADD COLUMN "auto_stock_out" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pos_conversion_locations" ADD COLUMN "stock_out_days" smallint DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos_conversion_locations" ADD CONSTRAINT "pos_conversion_locations_stock_out_days" CHECK ("pos_conversion_locations"."stock_out_days" BETWEEN 1 AND 365);--> statement-breakpoint
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_auto_reason" CHECK ("sales_orders"."auto_reason" IN ('HALL_MIN', 'HALL_STOCK_OUT'));-- ADR-0361: a hall also orders, by itself, what its tills sold and ran out of (off until the admin switches a hall on).