CREATE TABLE "customer_return_lines" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "customer_return_lines_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"return_id" bigint NOT NULL,
	"line_no" smallint NOT NULL,
	"invoice_line_id" bigint NOT NULL,
	"warehouse_id" bigint NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"qty_received" numeric(14, 3),
	"keeper_error" boolean DEFAULT false NOT NULL,
	"bin_id" bigint,
	CONSTRAINT "customer_return_lines_qty" CHECK ("customer_return_lines"."qty" > 0 AND ("customer_return_lines"."qty_received" IS NULL OR ("customer_return_lines"."qty_received" >= 0 AND "customer_return_lines"."qty_received" <= "customer_return_lines"."qty")))
);
--> statement-breakpoint
CREATE TABLE "customer_return_parts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "customer_return_parts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"return_id" bigint NOT NULL,
	"warehouse_id" bigint NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"closed_by" bigint,
	"closed_at" timestamp with time zone,
	"credit_note_id" bigint,
	CONSTRAINT "customer_return_parts_status" CHECK ("customer_return_parts"."status" IN ('PENDING', 'CONFIRMED', 'NOT_ARRIVED')),
	CONSTRAINT "customer_return_parts_closed" CHECK (("customer_return_parts"."status" = 'PENDING') = ("customer_return_parts"."closed_at" IS NULL) AND ("customer_return_parts"."status" = 'CONFIRMED') = ("customer_return_parts"."credit_note_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "customer_returns" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "customer_returns_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"status" text DEFAULT 'PENDING' NOT NULL,
	"invoice_id" bigint NOT NULL,
	"customer_id" bigint NOT NULL,
	"reason" text NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"cancelled_by" bigint,
	"cancelled_at" timestamp with time zone,
	CONSTRAINT "customer_returns_status" CHECK ("customer_returns"."status" IN ('PENDING', 'PARTIAL', 'CONFIRMED', 'NOT_ARRIVED', 'CANCELLED')),
	CONSTRAINT "customer_returns_reason" CHECK (length("customer_returns"."reason") BETWEEN 1 AND 500),
	CONSTRAINT "customer_returns_closed" CHECK (("customer_returns"."status" IN ('CONFIRMED', 'NOT_ARRIVED')) = ("customer_returns"."closed_at" IS NOT NULL)),
	CONSTRAINT "customer_returns_cancelled" CHECK (("customer_returns"."status" = 'CANCELLED') = ("customer_returns"."cancelled_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "credit_note_lines" ADD COLUMN "bin_id" bigint;--> statement-breakpoint
ALTER TABLE "credit_notes" ADD COLUMN "posting_deferred" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_return_lines" ADD CONSTRAINT "customer_return_lines_return_id_customer_returns_id_fk" FOREIGN KEY ("return_id") REFERENCES "public"."customer_returns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_return_lines" ADD CONSTRAINT "customer_return_lines_invoice_line_id_invoice_lines_id_fk" FOREIGN KEY ("invoice_line_id") REFERENCES "public"."invoice_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_return_lines" ADD CONSTRAINT "customer_return_lines_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_return_lines" ADD CONSTRAINT "customer_return_lines_bin_id_bins_id_fk" FOREIGN KEY ("bin_id") REFERENCES "public"."bins"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_return_parts" ADD CONSTRAINT "customer_return_parts_return_id_customer_returns_id_fk" FOREIGN KEY ("return_id") REFERENCES "public"."customer_returns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_return_parts" ADD CONSTRAINT "customer_return_parts_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_return_parts" ADD CONSTRAINT "customer_return_parts_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_return_parts" ADD CONSTRAINT "customer_return_parts_credit_note_id_credit_notes_id_fk" FOREIGN KEY ("credit_note_id") REFERENCES "public"."credit_notes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_returns" ADD CONSTRAINT "customer_returns_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_returns" ADD CONSTRAINT "customer_returns_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_returns" ADD CONSTRAINT "customer_returns_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_returns" ADD CONSTRAINT "customer_returns_cancelled_by_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_return_lines_no" ON "customer_return_lines" USING btree ("return_id","line_no");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_return_lines_line" ON "customer_return_lines" USING btree ("return_id","invoice_line_id");--> statement-breakpoint
CREATE INDEX "customer_return_lines_invoice_line_idx" ON "customer_return_lines" USING btree ("invoice_line_id");--> statement-breakpoint
CREATE INDEX "customer_return_lines_keeper_error_idx" ON "customer_return_lines" USING btree ("return_id") WHERE "customer_return_lines"."keeper_error";--> statement-breakpoint
CREATE UNIQUE INDEX "customer_return_parts_warehouse" ON "customer_return_parts" USING btree ("return_id","warehouse_id");--> statement-breakpoint
CREATE INDEX "customer_return_parts_waiting_idx" ON "customer_return_parts" USING btree ("warehouse_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_return_parts_credit_note" ON "customer_return_parts" USING btree ("credit_note_id");--> statement-breakpoint
CREATE INDEX "customer_returns_status_idx" ON "customer_returns" USING btree ("status","id");--> statement-breakpoint
CREATE INDEX "customer_returns_invoice_idx" ON "customer_returns" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "customer_returns_customer_idx" ON "customer_returns" USING btree ("customer_id","id");--> statement-breakpoint
ALTER TABLE "credit_note_lines" ADD CONSTRAINT "credit_note_lines_bin_id_bins_id_fk" FOREIGN KEY ("bin_id") REFERENCES "public"."bins"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON "customer_returns", "customer_return_parts", "customer_return_lines" FROM app;
