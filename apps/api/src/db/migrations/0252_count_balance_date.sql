-- ADR-0405: a product count may be compared with the closing balance of a chosen day, and what it is
-- compared with may be below zero, as the stock is (ADR-0341). Only adds and loosens.
ALTER TABLE "stock_count_lines" DROP CONSTRAINT "stock_count_lines_first";--> statement-breakpoint
ALTER TABLE "stocktakes" ADD COLUMN "balance_date" date;--> statement-breakpoint
ALTER TABLE "stocktakes" ADD COLUMN "balance_refresh_id" bigint;--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_first" CHECK (("stock_count_lines"."expected_qty" IS NULL) = ("stock_count_lines"."first_counted_at" IS NULL)
        AND ("stock_count_lines"."expected_qty" IS NULL) = ("stock_count_lines"."ledger_mark" IS NULL)
        AND ("stock_count_lines"."counted_qty" IS NULL OR "stock_count_lines"."counted_qty" >= 0));