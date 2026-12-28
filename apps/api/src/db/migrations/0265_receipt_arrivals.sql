-- 0265_receipt_arrivals: goods taken in now that arrive on a later day (ADR-0421). Only adds (ADR-0298).
ALTER TABLE "goods_receipt_lines" ADD COLUMN "expected_on" date;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD COLUMN "arrival_warehouse_id" bigint;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD COLUMN "arrived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD COLUMN "arrived_by" bigint;--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD COLUMN "expected_on" date;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_arrival_warehouse_id_warehouses_id_fk" FOREIGN KEY ("arrival_warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_arrived_by_users_id_fk" FOREIGN KEY ("arrived_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "goods_receipt_lines_awaited_idx" ON "goods_receipt_lines" USING btree ("expected_on","receipt_id") WHERE "goods_receipt_lines"."arrival_warehouse_id" IS NOT NULL AND "goods_receipt_lines"."superseded_at" IS NULL;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_awaited" CHECK (("goods_receipt_lines"."arrival_warehouse_id" IS NULL OR ("goods_receipt_lines"."expected_on" IS NOT NULL AND "goods_receipt_lines"."arrived_at" IS NULL))
        AND ("goods_receipt_lines"."arrived_at" IS NULL OR "goods_receipt_lines"."expected_on" IS NOT NULL));