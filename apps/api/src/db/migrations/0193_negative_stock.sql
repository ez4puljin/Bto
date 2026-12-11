ALTER TABLE "bin_stock" DROP CONSTRAINT "bin_stock_nonneg";--> statement-breakpoint
ALTER TABLE "warehouse_stock" DROP CONSTRAINT "warehouse_stock_nonneg";--> statement-breakpoint
ALTER TABLE "warehouse_stock" DROP CONSTRAINT "warehouse_stock_sellable";--> statement-breakpoint
ALTER TABLE "pos_shortfalls" ALTER COLUMN "adjustment_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "pos_shortfalls" ALTER COLUMN "adjustment_number" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "warehouse_stock" ADD CONSTRAINT "warehouse_stock_reserved_nonneg" CHECK ("warehouse_stock"."reserved" >= 0);