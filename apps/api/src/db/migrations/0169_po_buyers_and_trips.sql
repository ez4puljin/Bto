-- ADR-0308 (owner 2026-12-09): the staff who order from suppliers («Захиалагч ажилтан»), and a truck's
-- second trip on one order (it unloads and goes back to the city for the rest). Adds a table and a
-- column; the old unique key (order, truck) gives way to (order, truck, trip), every existing load
-- being trip 1. Nothing is renamed or dropped in a way the running version depends on (ADR-0298).
CREATE TABLE "procurement_buyers" (
	"user_id" bigint PRIMARY KEY NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "purchase_order_loads" DROP CONSTRAINT "purchase_order_loads_key";--> statement-breakpoint
ALTER TABLE "purchase_order_loads" ADD COLUMN "trip" smallint DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "procurement_buyers" ADD CONSTRAINT "procurement_buyers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "procurement_buyers" ADD CONSTRAINT "procurement_buyers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_loads" ADD CONSTRAINT "purchase_order_loads_trip_key" UNIQUE("order_id","truck_id","trip");--> statement-breakpoint
ALTER TABLE "purchase_order_loads" ADD CONSTRAINT "purchase_order_loads_trip" CHECK ("purchase_order_loads"."trip" BETWEEN 1 AND 20);