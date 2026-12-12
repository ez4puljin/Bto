-- ADR-0346: a shift closed by the till server at its day's end without a count, and whose cash a
-- counted shift is (the floor organiser's correction of the days before one shift a day). Additive.
ALTER TABLE "pos_shifts" ADD COLUMN "auto_closed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pos_shifts" ADD COLUMN "cash_owner_user_id" bigint;--> statement-breakpoint
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_cash_owner_user_id_users_id_fk" FOREIGN KEY ("cash_owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;