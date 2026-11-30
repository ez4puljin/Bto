-- ADR-0264: a supplier's smallest order, MNT, entered by a manager on the purchase plan page; only adds a table.
CREATE TABLE "supplier_order_rules" (
	"supplier_id" bigint PRIMARY KEY NOT NULL,
	"min_order_amount" numeric(14, 2) NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_order_rules_amount" CHECK ("supplier_order_rules"."min_order_amount" >= 0)
);
--> statement-breakpoint
ALTER TABLE "supplier_order_rules" ADD CONSTRAINT "supplier_order_rules_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_order_rules" ADD CONSTRAINT "supplier_order_rules_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_order_rules" ADD CONSTRAINT "supplier_order_rules_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;