CREATE TABLE "pos_qpay_invoices" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pos_qpay_invoices_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"client_id" uuid NOT NULL,
	"edge_node_id" bigint NOT NULL,
	"till_id" bigint NOT NULL,
	"till_code" text NOT NULL,
	"payment_type_id" bigint NOT NULL,
	"cashier_user_id" bigint NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"qpay_invoice_id" text,
	"sender_invoice_no" text NOT NULL,
	"callback_token" text NOT NULL,
	"qpay_text" text,
	"short_url" text,
	"urls" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"paid_amount" numeric(14, 2),
	"qpay_payment_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error_code" text,
	"making_at" timestamp with time zone,
	"checked_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"used_by_sale_client_id" uuid,
	"used_by_sale_id" bigint,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_qpay_invoices_status" CHECK ("pos_qpay_invoices"."status" IN ('PENDING', 'PAID', 'CANCELLED', 'FAILED')),
	CONSTRAINT "pos_qpay_invoices_amount" CHECK ("pos_qpay_invoices"."amount" > 0),
	CONSTRAINT "pos_qpay_invoices_paid" CHECK ("pos_qpay_invoices"."status" <> 'PAID' OR ("pos_qpay_invoices"."paid_amount" >= "pos_qpay_invoices"."amount" AND "pos_qpay_invoices"."paid_at" IS NOT NULL)),
	CONSTRAINT "pos_qpay_invoices_used" CHECK (("pos_qpay_invoices"."used_by_sale_client_id" IS NULL OR "pos_qpay_invoices"."status" = 'PAID') AND ("pos_qpay_invoices"."used_by_sale_client_id" IS NULL) = ("pos_qpay_invoices"."used_at" IS NULL)),
	CONSTRAINT "pos_qpay_invoices_made" CHECK ("pos_qpay_invoices"."status" <> 'PAID' OR "pos_qpay_invoices"."qpay_invoice_id" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "pos_payment_types" DROP CONSTRAINT "pos_payment_types_kind";--> statement-breakpoint
DROP INDEX "pos_payment_types_one_cash";--> statement-breakpoint
ALTER TABLE "pos_qpay_invoices" ADD CONSTRAINT "pos_qpay_invoices_edge_node_id_pos_edge_nodes_id_fk" FOREIGN KEY ("edge_node_id") REFERENCES "public"."pos_edge_nodes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_qpay_invoices" ADD CONSTRAINT "pos_qpay_invoices_till_id_pos_tills_id_fk" FOREIGN KEY ("till_id") REFERENCES "public"."pos_tills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_qpay_invoices" ADD CONSTRAINT "pos_qpay_invoices_payment_type_id_pos_payment_types_id_fk" FOREIGN KEY ("payment_type_id") REFERENCES "public"."pos_payment_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_qpay_invoices" ADD CONSTRAINT "pos_qpay_invoices_cashier_user_id_users_id_fk" FOREIGN KEY ("cashier_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_qpay_invoices" ADD CONSTRAINT "pos_qpay_invoices_used_by_sale_id_pos_sales_id_fk" FOREIGN KEY ("used_by_sale_id") REFERENCES "public"."pos_sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pos_qpay_invoices_client_id" ON "pos_qpay_invoices" USING btree ("client_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_qpay_invoices_qpay_id" ON "pos_qpay_invoices" USING btree ("qpay_invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_qpay_invoices_sender_no" ON "pos_qpay_invoices" USING btree ("sender_invoice_no");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_qpay_invoices_callback_token" ON "pos_qpay_invoices" USING btree ("callback_token");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_qpay_invoices_used_by_sale_client" ON "pos_qpay_invoices" USING btree ("used_by_sale_client_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_qpay_invoices_used_by_sale" ON "pos_qpay_invoices" USING btree ("used_by_sale_id");--> statement-breakpoint
CREATE INDEX "pos_qpay_invoices_till_idx" ON "pos_qpay_invoices" USING btree ("edge_node_id","till_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_payment_types_one_cash" ON "pos_payment_types" USING btree ("kind") WHERE "pos_payment_types"."status" = 'ACTIVE' AND "pos_payment_types"."kind" IN ('CASH', 'CREDIT', 'QPAY');--> statement-breakpoint
ALTER TABLE "pos_payment_types" ADD CONSTRAINT "pos_payment_types_kind" CHECK ("pos_payment_types"."kind" IN ('CASH', 'CARD', 'TRANSFER', 'CREDIT', 'QPAY'));--> statement-breakpoint
-- ADR-0290: a QPay invoice is never deleted (its money is real once paid).
REVOKE DELETE, TRUNCATE ON "pos_qpay_invoices" FROM app;
