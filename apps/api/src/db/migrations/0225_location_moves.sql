CREATE TABLE "location_move_lines" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "location_move_lines_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"move_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"source_warehouse_id" bigint NOT NULL,
	"dest_warehouse_id" bigint NOT NULL,
	"qty_base" numeric(14, 3) NOT NULL,
	"sent_qty_base" numeric(14, 3),
	"received_qty_base" numeric(14, 3),
	"transfer_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "location_move_lines_key" UNIQUE("move_id","product_id","source_warehouse_id","dest_warehouse_id"),
	CONSTRAINT "location_move_lines_qty" CHECK ("location_move_lines"."source_warehouse_id" <> "location_move_lines"."dest_warehouse_id"
        AND "location_move_lines"."qty_base" > 0
        AND ("location_move_lines"."sent_qty_base" IS NULL OR "location_move_lines"."sent_qty_base" >= 0)
        AND ("location_move_lines"."received_qty_base" IS NULL OR "location_move_lines"."received_qty_base" >= 0))
);
--> statement-breakpoint
CREATE TABLE "location_move_signoffs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "location_move_signoffs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"move_id" bigint NOT NULL,
	"warehouse_id" bigint NOT NULL,
	"side" text NOT NULL,
	"confirmed_at" timestamp with time zone,
	"confirmed_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "location_move_signoffs_key" UNIQUE("move_id","warehouse_id","side"),
	CONSTRAINT "location_move_signoffs_side" CHECK ("location_move_signoffs"."side" IN ('SOURCE', 'DEST')),
	CONSTRAINT "location_move_signoffs_confirmed" CHECK (("location_move_signoffs"."confirmed_at" IS NULL) = ("location_move_signoffs"."confirmed_by" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "location_moves" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "location_moves_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"number" text,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"note" text,
	"sent_at" timestamp with time zone,
	"sent_by" bigint,
	"posted_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" bigint,
	"cancel_reason" text,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "location_moves_number_key" UNIQUE("number"),
	CONSTRAINT "location_moves_status" CHECK ("location_moves"."status" IN ('DRAFT', 'SENT', 'POSTED', 'CANCELLED')),
	CONSTRAINT "location_moves_states" CHECK (("location_moves"."status" = 'DRAFT' OR "location_moves"."number" IS NOT NULL OR "location_moves"."status" = 'CANCELLED')
        AND ("location_moves"."status" <> 'SENT' OR "location_moves"."sent_at" IS NOT NULL)
        AND (("location_moves"."status" = 'POSTED') = ("location_moves"."posted_at" IS NOT NULL))
        AND (("location_moves"."status" = 'CANCELLED') = ("location_moves"."cancelled_at" IS NOT NULL))),
	CONSTRAINT "location_moves_note" CHECK ("location_moves"."note" IS NULL OR length("location_moves"."note") BETWEEN 1 AND 500),
	CONSTRAINT "location_moves_cancel_reason" CHECK ("location_moves"."cancel_reason" IS NULL OR length("location_moves"."cancel_reason") BETWEEN 1 AND 300)
);
--> statement-breakpoint
ALTER TABLE "location_move_lines" ADD CONSTRAINT "location_move_lines_move_id_location_moves_id_fk" FOREIGN KEY ("move_id") REFERENCES "public"."location_moves"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_move_lines" ADD CONSTRAINT "location_move_lines_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_move_lines" ADD CONSTRAINT "location_move_lines_source_warehouse_id_warehouses_id_fk" FOREIGN KEY ("source_warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_move_lines" ADD CONSTRAINT "location_move_lines_dest_warehouse_id_warehouses_id_fk" FOREIGN KEY ("dest_warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_move_lines" ADD CONSTRAINT "location_move_lines_transfer_id_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."transfers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_move_signoffs" ADD CONSTRAINT "location_move_signoffs_move_id_location_moves_id_fk" FOREIGN KEY ("move_id") REFERENCES "public"."location_moves"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_move_signoffs" ADD CONSTRAINT "location_move_signoffs_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_move_signoffs" ADD CONSTRAINT "location_move_signoffs_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_moves" ADD CONSTRAINT "location_moves_sent_by_users_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_moves" ADD CONSTRAINT "location_moves_cancelled_by_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_moves" ADD CONSTRAINT "location_moves_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "location_move_lines_move_idx" ON "location_move_lines" USING btree ("move_id","id");--> statement-breakpoint
CREATE INDEX "location_move_signoffs_open_idx" ON "location_move_signoffs" USING btree ("warehouse_id","move_id") WHERE "location_move_signoffs"."confirmed_at" IS NULL;--> statement-breakpoint
CREATE INDEX "location_moves_status_idx" ON "location_moves" USING btree ("status","id");--> statement-breakpoint
-- ADR-0371: a move is cancelled, never deleted; its draft lines are removed by its service only.
REVOKE DELETE, TRUNCATE ON "location_moves" FROM app;
--> statement-breakpoint
REVOKE TRUNCATE ON "location_move_lines", "location_move_signoffs" FROM app;
