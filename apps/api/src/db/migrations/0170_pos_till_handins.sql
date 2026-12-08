-- ADR-0310 (owner 2026-12-09): what each supermarket till handed in on a day, against what it sold:
-- the floor organiser's card and credit amounts (pos_till_handins), the cash a shift's hand-over took
-- (pos_shifts.handover_amount), the till a bank statement's line is a transfer of
-- (bank_statement_lines.pos_till_id) and the bank account a till's transfers arrive in
-- (pos_tills.transfer_money_account_id). Adds only (ADR-0298).
CREATE TABLE "pos_till_handins" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pos_till_handins_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"till_id" bigint NOT NULL,
	"day" date NOT NULL,
	"card_amount" numeric(14, 2),
	"card_confirmed_by" bigint,
	"card_confirmed_at" timestamp with time zone,
	"credit_amount" numeric(14, 2),
	"credit_confirmed_by" bigint,
	"credit_confirmed_at" timestamp with time zone,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_till_handins_card" CHECK (("pos_till_handins"."card_amount" IS NULL) = ("pos_till_handins"."card_confirmed_at" IS NULL) AND ("pos_till_handins"."card_amount" IS NULL OR "pos_till_handins"."card_amount" >= 0)),
	CONSTRAINT "pos_till_handins_credit" CHECK (("pos_till_handins"."credit_amount" IS NULL) = ("pos_till_handins"."credit_confirmed_at" IS NULL) AND ("pos_till_handins"."credit_amount" IS NULL OR "pos_till_handins"."credit_amount" >= 0)),
	CONSTRAINT "pos_till_handins_note" CHECK ("pos_till_handins"."note" IS NULL OR length("pos_till_handins"."note") BETWEEN 1 AND 300)
);
--> statement-breakpoint
ALTER TABLE "bank_statement_lines" ADD COLUMN "pos_till_id" bigint;--> statement-breakpoint
ALTER TABLE "pos_shifts" ADD COLUMN "handover_amount" numeric(14, 2);--> statement-breakpoint
ALTER TABLE "pos_tills" ADD COLUMN "transfer_money_account_id" bigint;--> statement-breakpoint
ALTER TABLE "pos_till_handins" ADD CONSTRAINT "pos_till_handins_till_id_pos_tills_id_fk" FOREIGN KEY ("till_id") REFERENCES "public"."pos_tills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_till_handins" ADD CONSTRAINT "pos_till_handins_card_confirmed_by_users_id_fk" FOREIGN KEY ("card_confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_till_handins" ADD CONSTRAINT "pos_till_handins_credit_confirmed_by_users_id_fk" FOREIGN KEY ("credit_confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pos_till_handins_till_day" ON "pos_till_handins" USING btree ("till_id","day");--> statement-breakpoint
CREATE INDEX "pos_till_handins_day_idx" ON "pos_till_handins" USING btree ("day");--> statement-breakpoint
CREATE INDEX "bank_statement_lines_till_idx" ON "bank_statement_lines" USING btree ("pos_till_id","business_date") WHERE "bank_statement_lines"."pos_till_id" IS NOT NULL;--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON "pos_till_handins" FROM app;
