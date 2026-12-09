-- ADR-0310 (owner 2026-12-09): the transfers the floor organiser types for a till and day before
-- the bank statement comes; the statement lines marked with the till win over it. Adds only (ADR-0298).
ALTER TABLE "pos_till_handins" ADD COLUMN "transfer_amount" numeric(14, 2);--> statement-breakpoint
ALTER TABLE "pos_till_handins" ADD COLUMN "transfer_confirmed_by" bigint;--> statement-breakpoint
ALTER TABLE "pos_till_handins" ADD COLUMN "transfer_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pos_till_handins" ADD CONSTRAINT "pos_till_handins_transfer_confirmed_by_users_id_fk" FOREIGN KEY ("transfer_confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_till_handins" ADD CONSTRAINT "pos_till_handins_transfer" CHECK (("pos_till_handins"."transfer_amount" IS NULL) = ("pos_till_handins"."transfer_confirmed_at" IS NULL) AND ("pos_till_handins"."transfer_amount" IS NULL OR "pos_till_handins"."transfer_amount" >= 0));
