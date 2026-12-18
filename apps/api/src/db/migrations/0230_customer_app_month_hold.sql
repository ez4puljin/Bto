ALTER TABLE "customer_users" ADD COLUMN "orders_held_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customer_users" ADD COLUMN "orders_held_period" text;