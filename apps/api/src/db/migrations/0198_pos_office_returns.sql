CREATE TABLE "pos_office_return_lines" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pos_office_return_lines_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"return_id" bigint NOT NULL,
	"line_no" smallint NOT NULL,
	"side" text NOT NULL,
	"sale_line_id" bigint,
	"product_id" bigint NOT NULL,
	"product_unit_id" bigint NOT NULL,
	"product_sku" text NOT NULL,
	"product_name" text NOT NULL,
	"uom_name" text NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"factor_snapshot" numeric(18, 6) NOT NULL,
	"qty_base" numeric(14, 3) NOT NULL,
	"unit_price" numeric(14, 2) NOT NULL,
	"total" numeric(14, 2) NOT NULL,
	"vat_rate_pct" numeric(5, 2) NOT NULL,
	"vat_amount" numeric(14, 2) NOT NULL,
	"damaged" boolean DEFAULT false NOT NULL,
	"unit_cost" numeric(14, 4),
	CONSTRAINT "pos_office_return_lines_side" CHECK ("pos_office_return_lines"."side" IN ('RETURNED', 'GIVEN')),
	CONSTRAINT "pos_office_return_lines_sold" CHECK (("pos_office_return_lines"."side" = 'RETURNED') = ("pos_office_return_lines"."sale_line_id" IS NOT NULL) AND ("pos_office_return_lines"."side" = 'RETURNED' OR NOT "pos_office_return_lines"."damaged")),
	CONSTRAINT "pos_office_return_lines_qty" CHECK ("pos_office_return_lines"."qty" > 0 AND "pos_office_return_lines"."factor_snapshot" > 0 AND "pos_office_return_lines"."qty_base" > 0),
	CONSTRAINT "pos_office_return_lines_money" CHECK ("pos_office_return_lines"."unit_price" >= 0 AND "pos_office_return_lines"."total" >= 0 AND "pos_office_return_lines"."vat_amount" >= 0 AND "pos_office_return_lines"."vat_amount" <= "pos_office_return_lines"."total")
);
--> statement-breakpoint
CREATE TABLE "pos_office_return_settings" (
	"id" smallint PRIMARY KEY NOT NULL,
	"money_account_id" bigint,
	"window_days" smallint DEFAULT 7 NOT NULL,
	"updated_by" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_office_return_settings_single" CHECK ("pos_office_return_settings"."id" = 1),
	CONSTRAINT "pos_office_return_settings_window" CHECK ("pos_office_return_settings"."window_days" BETWEEN 0 AND 365)
);
--> statement-breakpoint
CREATE TABLE "pos_office_returns" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pos_office_returns_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"number" text NOT NULL,
	"sale_id" bigint NOT NULL,
	"warehouse_id" bigint NOT NULL,
	"mode" text NOT NULL,
	"returned_day" text NOT NULL,
	"returned_total" numeric(14, 2) NOT NULL,
	"returned_vat" numeric(14, 2) NOT NULL,
	"given_total" numeric(14, 2) DEFAULT 0 NOT NULL,
	"given_vat" numeric(14, 2) DEFAULT 0 NOT NULL,
	"money_account_id" bigint,
	"payment_id" bigint,
	"payment_number" text,
	"journal_entry_id" bigint,
	"journal_number" text,
	"receipt_state" text DEFAULT 'NONE' NOT NULL,
	"note" text,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_office_returns_mode" CHECK ("pos_office_returns"."mode" IN ('CASH', 'EXCHANGE')),
	CONSTRAINT "pos_office_returns_receipt_state" CHECK ("pos_office_returns"."receipt_state" IN ('NONE', 'PENDING', 'DONE', 'ERROR')),
	CONSTRAINT "pos_office_returns_day" CHECK ("pos_office_returns"."returned_day" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
	CONSTRAINT "pos_office_returns_money" CHECK ("pos_office_returns"."returned_total" > 0 AND "pos_office_returns"."returned_vat" >= 0 AND "pos_office_returns"."returned_vat" <= "pos_office_returns"."returned_total" AND "pos_office_returns"."given_total" >= 0 AND "pos_office_returns"."given_vat" >= 0 AND "pos_office_returns"."given_vat" <= "pos_office_returns"."given_total"),
	CONSTRAINT "pos_office_returns_given" CHECK ("pos_office_returns"."mode" = 'EXCHANGE' OR ("pos_office_returns"."given_total" = 0 AND "pos_office_returns"."given_vat" = 0)),
	CONSTRAINT "pos_office_returns_payment" CHECK (("pos_office_returns"."payment_id" IS NULL) = ("pos_office_returns"."payment_number" IS NULL) AND ("pos_office_returns"."payment_id" IS NULL OR "pos_office_returns"."money_account_id" IS NOT NULL)),
	CONSTRAINT "pos_office_returns_note" CHECK ("pos_office_returns"."note" IS NULL OR length("pos_office_returns"."note") BETWEEN 1 AND 300)
);
--> statement-breakpoint
ALTER TABLE "stock_reservations" DROP CONSTRAINT "stock_reservations_doc_type";--> statement-breakpoint
ALTER TABLE "pos_office_return_lines" ADD CONSTRAINT "pos_office_return_lines_return_id_pos_office_returns_id_fk" FOREIGN KEY ("return_id") REFERENCES "public"."pos_office_returns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_office_return_lines" ADD CONSTRAINT "pos_office_return_lines_sale_line_id_pos_sale_lines_id_fk" FOREIGN KEY ("sale_line_id") REFERENCES "public"."pos_sale_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_office_return_lines" ADD CONSTRAINT "pos_office_return_lines_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_office_return_lines" ADD CONSTRAINT "pos_office_return_lines_product_unit_id_product_units_id_fk" FOREIGN KEY ("product_unit_id") REFERENCES "public"."product_units"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_office_return_settings" ADD CONSTRAINT "pos_office_return_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_office_returns" ADD CONSTRAINT "pos_office_returns_sale_id_pos_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "public"."pos_sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_office_returns" ADD CONSTRAINT "pos_office_returns_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_office_returns" ADD CONSTRAINT "pos_office_returns_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pos_office_return_lines_line" ON "pos_office_return_lines" USING btree ("return_id","line_no");--> statement-breakpoint
CREATE INDEX "pos_office_return_lines_sale_line_idx" ON "pos_office_return_lines" USING btree ("sale_line_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_office_returns_number" ON "pos_office_returns" USING btree ("number");--> statement-breakpoint
CREATE INDEX "pos_office_returns_sale_idx" ON "pos_office_returns" USING btree ("sale_id");--> statement-breakpoint
CREATE INDEX "pos_office_returns_day_idx" ON "pos_office_returns" USING btree ("returned_day","id");--> statement-breakpoint
ALTER TABLE "stock_reservations" ADD CONSTRAINT "stock_reservations_doc_type" CHECK ("stock_reservations"."doc_type" IN ('GR', 'BM', 'TR', 'ADJ', 'ST', 'PK', 'TRIP', 'SO', 'POS', 'CN', 'GI', 'CV', 'PR'));--> statement-breakpoint
-- By hand (ADR-0350): an office return is never deleted; a correction is a new document.
REVOKE DELETE, TRUNCATE ON "pos_office_returns", "pos_office_return_lines" FROM app;--> statement-breakpoint
-- The ledger takes the office return as its own document (0006 is hand-written).
ALTER TABLE "stock_ledger" DROP CONSTRAINT "stock_ledger_doc_type";--> statement-breakpoint
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_doc_type" CHECK ("doc_type" IN ('GR', 'BM', 'TR',
  'ADJ', 'ST', 'PK', 'TRIP', 'SO', 'POS', 'CN', 'GI', 'CV', 'PR'));--> statement-breakpoint
-- The owner named the cash box 100101 (2026-12-12); NULL where no such box exists yet.
INSERT INTO "pos_office_return_settings" ("id", "money_account_id", "window_days")
VALUES (1, (SELECT "id" FROM "fin"."money_accounts" WHERE "code" = '100101' AND "kind" = 'CASH' ORDER BY "id" LIMIT 1), 7);
