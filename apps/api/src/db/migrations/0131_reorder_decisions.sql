-- ADR-0258: the reorder window's decisions; two new tables, nothing existing changes.
CREATE TABLE "product_never_order" (
	"product_id" bigint PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_never_order_reason" CHECK (length("product_never_order"."reason") BETWEEN 1 AND 300)
);
--> statement-breakpoint
CREATE TABLE "purchase_order_skips" (
	"order_supplier_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"reason" text NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_order_skips_pkey" PRIMARY KEY("order_supplier_id","product_id"),
	CONSTRAINT "purchase_order_skips_reason" CHECK (length("purchase_order_skips"."reason") BETWEEN 1 AND 300)
);
--> statement-breakpoint
ALTER TABLE "product_never_order" ADD CONSTRAINT "product_never_order_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_never_order" ADD CONSTRAINT "product_never_order_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_skips" ADD CONSTRAINT "purchase_order_skips_order_supplier_id_purchase_order_suppliers_id_fk" FOREIGN KEY ("order_supplier_id") REFERENCES "public"."purchase_order_suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_skips" ADD CONSTRAINT "purchase_order_skips_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_skips" ADD CONSTRAINT "purchase_order_skips_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "purchase_order_skips_product_idx" ON "purchase_order_skips" USING btree ("product_id");
