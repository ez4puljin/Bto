ALTER TABLE "phone_calls" DROP CONSTRAINT "phone_calls_order_customer";--> statement-breakpoint
ALTER TABLE "phone_lines" ADD COLUMN "guest_customer_id" bigint;--> statement-breakpoint
ALTER TABLE "phone_lines" ADD CONSTRAINT "phone_lines_guest_customer_id_customers_id_fk" FOREIGN KEY ("guest_customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;