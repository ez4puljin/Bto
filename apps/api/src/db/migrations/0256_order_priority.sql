-- ADR-0409: an order may be urgent and may have a promised time. Only adds.
ALTER TABLE "sales_orders" ADD COLUMN "urgent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sales_orders" ADD COLUMN "promised_at" timestamp with time zone;