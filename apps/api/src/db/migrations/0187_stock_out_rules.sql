CREATE TABLE "pos_stock_out_charges" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pos_stock_out_charges_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"warehouse_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"out_at" timestamp with time zone NOT NULL,
	"peak" boolean NOT NULL,
	"late" boolean NOT NULL,
	"user_id" bigint NOT NULL,
	"note" text,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" bigint,
	CONSTRAINT "pos_stock_out_charges_reason" CHECK ("pos_stock_out_charges"."peak" OR "pos_stock_out_charges"."late"),
	CONSTRAINT "pos_stock_out_charges_note" CHECK ("pos_stock_out_charges"."note" IS NULL OR length("pos_stock_out_charges"."note") BETWEEN 1 AND 500),
	CONSTRAINT "pos_stock_out_charges_cancel" CHECK (("pos_stock_out_charges"."cancelled_at" IS NULL) = ("pos_stock_out_charges"."cancelled_by" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "pos_stock_out_rules" (
	"warehouse_id" bigint PRIMARY KEY NOT NULL,
	"peak_windows" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"restock_hours" integer,
	"updated_by" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_stock_out_rules_restock" CHECK ("pos_stock_out_rules"."restock_hours" IS NULL OR "pos_stock_out_rules"."restock_hours" BETWEEN 1 AND 720),
	CONSTRAINT "pos_stock_out_rules_windows" CHECK (jsonb_typeof("pos_stock_out_rules"."peak_windows") = 'array')
);
--> statement-breakpoint
ALTER TABLE "pos_stock_out_charges" ADD CONSTRAINT "pos_stock_out_charges_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_stock_out_charges" ADD CONSTRAINT "pos_stock_out_charges_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_stock_out_charges" ADD CONSTRAINT "pos_stock_out_charges_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_stock_out_charges" ADD CONSTRAINT "pos_stock_out_charges_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_stock_out_charges" ADD CONSTRAINT "pos_stock_out_charges_cancelled_by_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_stock_out_rules" ADD CONSTRAINT "pos_stock_out_rules_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_stock_out_rules" ADD CONSTRAINT "pos_stock_out_rules_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pos_stock_out_charges_active_key" ON "pos_stock_out_charges" USING btree ("warehouse_id","product_id","out_at","user_id") WHERE "pos_stock_out_charges"."cancelled_at" IS NULL;--> statement-breakpoint
CREATE INDEX "pos_stock_out_charges_user_idx" ON "pos_stock_out_charges" USING btree ("user_id","out_at");--> statement-breakpoint
CREATE INDEX "pos_stock_out_charges_out_idx" ON "pos_stock_out_charges" USING btree ("warehouse_id","product_id","out_at");--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON "pos_stock_out_charges" FROM app;-- ADR-0337: a hall's peak hours and restock deadline (pos_stock_out_rules); outages charged to staff by hand, cancelled, never deleted (pos_stock_out_charges).
