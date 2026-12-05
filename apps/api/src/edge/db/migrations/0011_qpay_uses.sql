CREATE TABLE "edge_qpay_uses" (
	"qpay_client_id" uuid PRIMARY KEY NOT NULL,
	"sale_client_id" uuid NOT NULL,
	"till_code" text NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "edge_qpay_uses_amount" CHECK ("edge_qpay_uses"."amount" > 0)
);
--> statement-breakpoint
CREATE INDEX "edge_qpay_uses_sale_idx" ON "edge_qpay_uses" USING btree ("sale_client_id");