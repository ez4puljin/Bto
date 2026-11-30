-- ADR-0259: the expected delivery of an order's supplier, when it was sent and arrived (the
-- supplier's real lead time), and the monthly purchase plans. Only adds: a new table, three
-- nullable columns, two indexes; the two moments are filled once from the audit rows of the moves.
CREATE TABLE "purchase_plans" (
	"supplier_id" bigint NOT NULL,
	"month" text NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_plans_pkey" PRIMARY KEY("supplier_id","month"),
	CONSTRAINT "purchase_plans_month" CHECK ("purchase_plans"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "purchase_plans_amount" CHECK ("purchase_plans"."amount" >= 0)
);
--> statement-breakpoint
ALTER TABLE "purchase_order_suppliers" ADD COLUMN "expected_delivery_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "purchase_order_suppliers" ADD COLUMN "sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "purchase_order_suppliers" ADD COLUMN "arrived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "purchase_plans" ADD CONSTRAINT "purchase_plans_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_plans" ADD CONSTRAINT "purchase_plans_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_plans" ADD CONSTRAINT "purchase_plans_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "purchase_plans_month_idx" ON "purchase_plans" USING btree ("month");--> statement-breakpoint
CREATE INDEX "purchase_order_suppliers_arrived_idx" ON "purchase_order_suppliers" USING btree ("supplier_id","arrived_at") WHERE "purchase_order_suppliers"."arrived_at" IS NOT NULL;--> statement-breakpoint
-- The moves are audited as UPDATE purchase_order_suppliers {status} → {status}: the latest step
-- into «Илгээсэн» of a supplier still past it, and into «Ирсэн» of one still at or past it.
UPDATE "purchase_order_suppliers" s SET "sent_at" = a.at
FROM (
  SELECT entity_id, max(occurred_at) AS at FROM "audit_log"
  WHERE entity = 'purchase_order_suppliers' AND action = 'UPDATE'
    AND "after" ->> 'status' = 'SENT' AND "before" ->> 'status' = 'PREPARING'
  GROUP BY entity_id
) a
WHERE a.entity_id = s.id::text AND s.status <> 'PREPARING';
--> statement-breakpoint
UPDATE "purchase_order_suppliers" s SET "arrived_at" = a.at
FROM (
  SELECT entity_id, max(occurred_at) AS at FROM "audit_log"
  WHERE entity = 'purchase_order_suppliers' AND action = 'UPDATE'
    AND "after" ->> 'status' = 'ARRIVED' AND "before" ->> 'status' = 'IN_TRANSIT'
  GROUP BY entity_id
) a
WHERE a.entity_id = s.id::text AND s.status IN ('ARRIVED', 'ACCOUNTING', 'RECEIVED');
