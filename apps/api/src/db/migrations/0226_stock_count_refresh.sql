-- ADR-0372: «Үлдэгдэл шинэчлэх» on a product count. A refresh takes documents posted after a
-- product was first counted into its expected quantity; after approval it posts each changed
-- product's correction alone under the count's number, on new stocktake_lines rows of its own
-- (refresh_id), so the unique key widens to them. Additive only: old code writes refresh_id NULL,
-- which the widened key treats exactly as before.
CREATE TABLE "stock_count_refresh_docs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "stock_count_refresh_docs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"refresh_id" bigint NOT NULL,
	"stocktake_id" bigint NOT NULL,
	"doc_type" text NOT NULL,
	"doc_id" bigint NOT NULL,
	"number" text,
	"through_ledger_id" bigint NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	CONSTRAINT "stock_count_refresh_docs_key" UNIQUE("refresh_id","doc_type","doc_id")
);
--> statement-breakpoint
CREATE TABLE "stock_count_refresh_lines" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "stock_count_refresh_lines_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"refresh_id" bigint NOT NULL,
	"stocktake_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"counted_qty" numeric(14, 3),
	"expected_before" numeric(14, 3) NOT NULL,
	"expected_after" numeric(14, 3) NOT NULL,
	"difference_before" numeric(14, 3),
	"difference_after" numeric(14, 3),
	CONSTRAINT "stock_count_refresh_lines_key" UNIQUE("refresh_id","product_id"),
	CONSTRAINT "stock_count_refresh_lines_diff" CHECK (("stock_count_refresh_lines"."difference_before" IS NULL) = ("stock_count_refresh_lines"."difference_after" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "stock_count_refreshes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "stock_count_refreshes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"stocktake_id" bigint NOT NULL,
	"after_approval" boolean NOT NULL,
	"products" integer NOT NULL,
	"shares_before" numeric(14, 2),
	"shares_after" numeric(14, 2),
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_count_refreshes_values" CHECK ("stock_count_refreshes"."products" >= 0 AND ("stock_count_refreshes"."shares_before" IS NULL) = ("stock_count_refreshes"."shares_after" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "stocktake_lines" DROP CONSTRAINT "stocktake_lines_key";--> statement-breakpoint
ALTER TABLE "stock_count_shares" ADD COLUMN "deducted" numeric(14, 2);--> statement-breakpoint
ALTER TABLE "stocktake_lines" ADD COLUMN "refresh_id" bigint;--> statement-breakpoint
ALTER TABLE "stock_count_refresh_docs" ADD CONSTRAINT "stock_count_refresh_docs_refresh_id_stock_count_refreshes_id_fk" FOREIGN KEY ("refresh_id") REFERENCES "public"."stock_count_refreshes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_refresh_docs" ADD CONSTRAINT "stock_count_refresh_docs_stocktake_id_stocktakes_id_fk" FOREIGN KEY ("stocktake_id") REFERENCES "public"."stocktakes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_refresh_lines" ADD CONSTRAINT "stock_count_refresh_lines_refresh_id_stock_count_refreshes_id_fk" FOREIGN KEY ("refresh_id") REFERENCES "public"."stock_count_refreshes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_refresh_lines" ADD CONSTRAINT "stock_count_refresh_lines_stocktake_id_stocktakes_id_fk" FOREIGN KEY ("stocktake_id") REFERENCES "public"."stocktakes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_refresh_lines" ADD CONSTRAINT "stock_count_refresh_lines_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_refreshes" ADD CONSTRAINT "stock_count_refreshes_stocktake_id_stocktakes_id_fk" FOREIGN KEY ("stocktake_id") REFERENCES "public"."stocktakes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_refreshes" ADD CONSTRAINT "stock_count_refreshes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_count_refresh_docs_stocktake_idx" ON "stock_count_refresh_docs" USING btree ("stocktake_id","doc_type","doc_id");--> statement-breakpoint
CREATE INDEX "stock_count_refresh_lines_stocktake_idx" ON "stock_count_refresh_lines" USING btree ("stocktake_id","product_id");--> statement-breakpoint
CREATE INDEX "stock_count_refreshes_stocktake_idx" ON "stock_count_refreshes" USING btree ("stocktake_id","id");--> statement-breakpoint
ALTER TABLE "stocktake_lines" ADD CONSTRAINT "stocktake_lines_key" UNIQUE NULLS NOT DISTINCT("stocktake_id","bin_id","product_id","lot_id","refresh_id");--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "stock_count_refreshes", "stock_count_refresh_lines", "stock_count_refresh_docs" FROM app;
