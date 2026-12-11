-- ADR-0339 (owner 2026-12-11): a cashier's cash handed in for a till and day, typed by hand and
-- posted at once; the account the hand-in is received against. Adds only (ADR-0298).
CREATE TABLE "pos_cash_handins" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pos_cash_handins_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"till_id" bigint NOT NULL,
	"day" date NOT NULL,
	"cashier_user_id" bigint NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"payment_id" bigint,
	"payment_number" text,
	"note" text,
	"entered_by" bigint NOT NULL,
	"entered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_cash_handins_amount" CHECK ("pos_cash_handins"."amount" > 0),
	CONSTRAINT "pos_cash_handins_note" CHECK ("pos_cash_handins"."note" IS NULL OR length("pos_cash_handins"."note") BETWEEN 1 AND 300)
);
--> statement-breakpoint
ALTER TABLE "pos_settings" ADD COLUMN "handin_gl_account_id" bigint;
--> statement-breakpoint
ALTER TABLE "pos_cash_handins" ADD CONSTRAINT "pos_cash_handins_till_id_pos_tills_id_fk" FOREIGN KEY ("till_id") REFERENCES "public"."pos_tills"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pos_cash_handins" ADD CONSTRAINT "pos_cash_handins_cashier_user_id_users_id_fk" FOREIGN KEY ("cashier_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pos_cash_handins" ADD CONSTRAINT "pos_cash_handins_entered_by_users_id_fk" FOREIGN KEY ("entered_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pos_cash_handins" ADD CONSTRAINT "pos_cash_handins_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "pos_cash_handins_till_day_cashier" ON "pos_cash_handins" USING btree ("till_id","day","cashier_user_id");
--> statement-breakpoint
CREATE INDEX "pos_cash_handins_day_idx" ON "pos_cash_handins" USING btree ("day");
