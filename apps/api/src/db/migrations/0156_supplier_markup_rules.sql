CREATE TABLE "supplier_markup_rules" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "supplier_markup_rules_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"supplier_id" bigint NOT NULL,
	"scope" text NOT NULL,
	"category_id" bigint,
	"product_id" bigint,
	"markup_pct" numeric(5, 2) NOT NULL,
	"markup_amount" numeric(14, 2) NOT NULL,
	"rounding" text NOT NULL,
	"retail_markup_pct" numeric(5, 2),
	"retail_markup_amount" numeric(14, 2),
	"retail_rounding" text,
	"retail_bulk_min_qty" numeric(14, 3),
	"retail_bulk_markup_pct" numeric(5, 2),
	"retail_till_ids" bigint[],
	"updated_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_markup_rules_scope" CHECK (("supplier_markup_rules"."scope" = 'ALL' AND "supplier_markup_rules"."category_id" IS NULL AND "supplier_markup_rules"."product_id" IS NULL) OR ("supplier_markup_rules"."scope" = 'CATEGORY' AND "supplier_markup_rules"."category_id" IS NOT NULL AND "supplier_markup_rules"."product_id" IS NULL) OR ("supplier_markup_rules"."scope" = 'PRODUCT' AND "supplier_markup_rules"."category_id" IS NULL AND "supplier_markup_rules"."product_id" IS NOT NULL)),
	CONSTRAINT "supplier_markup_rules_values" CHECK ("supplier_markup_rules"."markup_pct" >= 0 AND "supplier_markup_rules"."markup_pct" <= 999.99 AND "supplier_markup_rules"."markup_amount" >= 0 AND "supplier_markup_rules"."markup_amount" < 'Infinity'::numeric AND "supplier_markup_rules"."markup_amount" = trunc("supplier_markup_rules"."markup_amount")),
	CONSTRAINT "supplier_markup_rules_rounding" CHECK ("supplier_markup_rules"."rounding" IN ('WHOLE', 'UP_10', 'UP_50', 'UP_100', 'DOWN_10', 'DOWN_50', 'DOWN_100')),
	CONSTRAINT "supplier_markup_rules_retail" CHECK (("supplier_markup_rules"."retail_markup_pct" IS NULL AND "supplier_markup_rules"."retail_markup_amount" IS NULL AND "supplier_markup_rules"."retail_rounding" IS NULL AND "supplier_markup_rules"."retail_bulk_min_qty" IS NULL AND "supplier_markup_rules"."retail_bulk_markup_pct" IS NULL AND "supplier_markup_rules"."retail_till_ids" IS NULL) OR ("supplier_markup_rules"."retail_markup_pct" IS NOT NULL AND "supplier_markup_rules"."retail_markup_pct" >= 0 AND "supplier_markup_rules"."retail_markup_pct" <= 999.99 AND "supplier_markup_rules"."retail_markup_amount" IS NOT NULL AND "supplier_markup_rules"."retail_markup_amount" >= 0 AND "supplier_markup_rules"."retail_markup_amount" < 'Infinity'::numeric AND "supplier_markup_rules"."retail_markup_amount" = trunc("supplier_markup_rules"."retail_markup_amount") AND "supplier_markup_rules"."retail_rounding" IS NOT NULL AND "supplier_markup_rules"."retail_rounding" IN ('WHOLE', 'UP_10', 'UP_50', 'UP_100', 'DOWN_10', 'DOWN_50', 'DOWN_100') AND ("supplier_markup_rules"."retail_bulk_min_qty" IS NULL) = ("supplier_markup_rules"."retail_bulk_markup_pct" IS NULL) AND ("supplier_markup_rules"."retail_bulk_min_qty" IS NULL OR ("supplier_markup_rules"."retail_bulk_min_qty" > 0 AND "supplier_markup_rules"."retail_bulk_min_qty" < 'Infinity'::numeric AND "supplier_markup_rules"."retail_bulk_markup_pct" >= 0 AND "supplier_markup_rules"."retail_bulk_markup_pct" < "supplier_markup_rules"."retail_markup_pct")) AND ("supplier_markup_rules"."retail_till_ids" IS NULL OR cardinality("supplier_markup_rules"."retail_till_ids") > 0)))
);
--> statement-breakpoint
ALTER TABLE "supplier_markup_rules" ADD CONSTRAINT "supplier_markup_rules_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_markup_rules" ADD CONSTRAINT "supplier_markup_rules_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_markup_rules" ADD CONSTRAINT "supplier_markup_rules_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_markup_rules" ADD CONSTRAINT "supplier_markup_rules_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_markup_rules_all" ON "supplier_markup_rules" USING btree ("supplier_id") WHERE "supplier_markup_rules"."scope" = 'ALL';--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_markup_rules_category" ON "supplier_markup_rules" USING btree ("supplier_id","category_id") WHERE "supplier_markup_rules"."scope" = 'CATEGORY';--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_markup_rules_product" ON "supplier_markup_rules" USING btree ("supplier_id","product_id") WHERE "supplier_markup_rules"."scope" = 'PRODUCT';--> statement-breakpoint
CREATE INDEX "supplier_markup_rules_product_idx" ON "supplier_markup_rules" USING btree ("product_id");--> statement-breakpoint
-- Every supplier rule of ADR-0246 becomes its supplier's «бүх бараа» line; the supermarket part
-- stays empty, so products keep the price profile they have (ADR-0286).
INSERT INTO supplier_markup_rules (supplier_id, scope, markup_pct, markup_amount, rounding, updated_by)
SELECT supplier_id, 'ALL', markup_pct, markup_amount, rounding, updated_by FROM supplier_price_rules;
