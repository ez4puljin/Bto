CREATE TABLE "expiry_item_moves" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "expiry_item_moves_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"item_id" bigint NOT NULL,
	"hall_warehouse_id" bigint NOT NULL,
	"qty_base" numeric(14, 3) NOT NULL,
	"order_id" bigint NOT NULL,
	"order_number" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" bigint,
	"created_by_name" text NOT NULL,
	CONSTRAINT "expiry_item_moves_qty" CHECK ("expiry_item_moves"."qty_base" > 0 AND "expiry_item_moves"."qty_base" <> 'NaN'::numeric)
);
--> statement-breakpoint
ALTER TABLE "expiry_item_moves" ADD CONSTRAINT "expiry_item_moves_item_id_expiry_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."expiry_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expiry_item_moves" ADD CONSTRAINT "expiry_item_moves_hall_warehouse_id_warehouses_id_fk" FOREIGN KEY ("hall_warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expiry_item_moves" ADD CONSTRAINT "expiry_item_moves_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "expiry_item_moves_item_idx" ON "expiry_item_moves" USING btree ("item_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "expiry_item_moves_order_key" ON "expiry_item_moves" USING btree ("order_id");--> statement-breakpoint

-- ADR-0358 #3: a record's warehouse-to-hall moves. A row is written once, with its order; where the
-- move stands is read from the order. Additive: one new table, no existing row changes.
REVOKE UPDATE, DELETE, TRUNCATE ON "expiry_item_moves" FROM app;
