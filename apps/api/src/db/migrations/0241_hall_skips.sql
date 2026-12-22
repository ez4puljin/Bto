-- ADR-0390: what «Заалд гараагүй» leaves out — a product no hall sells, or a home warehouse whose
-- goods already lie at the hall. Only adds. Hand-added: this comment and the last INSERT.
CREATE TABLE "pos_hall_skips" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pos_hall_skips_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"product_id" bigint,
	"warehouse_id" bigint,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_hall_skips_product_key" UNIQUE("product_id"),
	CONSTRAINT "pos_hall_skips_warehouse_key" UNIQUE("warehouse_id"),
	CONSTRAINT "pos_hall_skips_one" CHECK (num_nonnulls("pos_hall_skips"."product_id", "pos_hall_skips"."warehouse_id") = 1)
);
--> statement-breakpoint
ALTER TABLE "pos_hall_skips" ADD CONSTRAINT "pos_hall_skips_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_hall_skips" ADD CONSTRAINT "pos_hall_skips_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_hall_skips" ADD CONSTRAINT "pos_hall_skips_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
INSERT INTO "pos_hall_skips" ("warehouse_id")
SELECT "id" FROM "warehouses" WHERE "name" = 'Зааланд ирдэг' ON CONFLICT DO NOTHING;
