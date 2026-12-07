-- Owner 2026-12-07: a line may be picked above its ordered quantity (a box of 20 sent as 24
-- pieces); the extra comes only from free stock (SalesPicksService). Only relaxes a CHECK.
ALTER TABLE "sales_order_lines" DROP CONSTRAINT "sales_order_lines_picked";--> statement-breakpoint
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sales_order_lines_picked" CHECK (("sales_order_lines"."qty_picked" IS NULL OR "sales_order_lines"."qty_picked" >= 0) AND ("sales_order_lines"."qty_delivered" IS NULL OR ("sales_order_lines"."qty_picked" IS NOT NULL AND "sales_order_lines"."qty_delivered" >= 0 AND "sales_order_lines"."qty_delivered" <= "sales_order_lines"."qty_picked")));
