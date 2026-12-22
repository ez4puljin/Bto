CREATE TABLE "pos_stock_charges" (
	"decision_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	CONSTRAINT "pos_stock_charges_decision_id_user_id_pk" PRIMARY KEY("decision_id","user_id"),
	CONSTRAINT "pos_stock_charges_amount" CHECK ("pos_stock_charges"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "pos_stock_decisions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pos_stock_decisions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"kind" text NOT NULL,
	"warehouse_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"out_at" timestamp with time zone,
	"arrival_id" bigint,
	"facts" jsonb NOT NULL,
	"note" text,
	"decided_by" bigint NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelled_by" bigint,
	"cancelled_at" timestamp with time zone,
	CONSTRAINT "pos_stock_decisions_kind" CHECK ("pos_stock_decisions"."kind" IN ('OUTAGE', 'OVERSTOCK')),
	CONSTRAINT "pos_stock_decisions_what" CHECK (("pos_stock_decisions"."kind" = 'OUTAGE') = ("pos_stock_decisions"."out_at" IS NOT NULL) AND ("pos_stock_decisions"."kind" = 'OVERSTOCK') = ("pos_stock_decisions"."arrival_id" IS NOT NULL)),
	CONSTRAINT "pos_stock_decisions_note" CHECK ("pos_stock_decisions"."note" IS NULL OR length(btrim("pos_stock_decisions"."note")) BETWEEN 1 AND 300),
	CONSTRAINT "pos_stock_decisions_cancelled" CHECK (("pos_stock_decisions"."cancelled_at" IS NULL) = ("pos_stock_decisions"."cancelled_by" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "pos_stock_charges" ADD CONSTRAINT "pos_stock_charges_decision_id_pos_stock_decisions_id_fk" FOREIGN KEY ("decision_id") REFERENCES "public"."pos_stock_decisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_stock_charges" ADD CONSTRAINT "pos_stock_charges_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_stock_decisions" ADD CONSTRAINT "pos_stock_decisions_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_stock_decisions" ADD CONSTRAINT "pos_stock_decisions_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_stock_decisions" ADD CONSTRAINT "pos_stock_decisions_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_stock_decisions" ADD CONSTRAINT "pos_stock_decisions_cancelled_by_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pos_stock_charges_user_idx" ON "pos_stock_charges" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_stock_decisions_outage_key" ON "pos_stock_decisions" USING btree ("warehouse_id","product_id","out_at") WHERE "pos_stock_decisions"."kind" = 'OUTAGE' AND "pos_stock_decisions"."cancelled_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "pos_stock_decisions_overstock_key" ON "pos_stock_decisions" USING btree ("warehouse_id","product_id","arrival_id") WHERE "pos_stock_decisions"."kind" = 'OVERSTOCK' AND "pos_stock_decisions"."cancelled_at" IS NULL;--> statement-breakpoint
CREATE INDEX "pos_stock_decisions_decided_idx" ON "pos_stock_decisions" USING btree ("decided_at");--> statement-breakpoint
-- A decision and what it charged stay as they were made; one taken back is cancelled.
REVOKE DELETE, TRUNCATE ON pos_stock_decisions, pos_stock_charges FROM app;
