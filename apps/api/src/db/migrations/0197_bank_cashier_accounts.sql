-- ADR-0348 (owner 2026-12-12): the bank account each cashier sends their till takings from, per company
-- bank account; the statement's money in from it fills the cashier's transfer hand-in. Adds only (ADR-0298).
CREATE TABLE "bank_cashier_accounts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bank_cashier_accounts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"money_account_id" bigint NOT NULL,
	"cashier_user_id" bigint NOT NULL,
	"sender_account" text NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_cashier_accounts_sender" CHECK ("bank_cashier_accounts"."sender_account" ~ '^[0-9]{6,30}$')
);
--> statement-breakpoint
ALTER TABLE "bank_cashier_accounts" ADD CONSTRAINT "bank_cashier_accounts_cashier_user_id_users_id_fk" FOREIGN KEY ("cashier_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_cashier_accounts" ADD CONSTRAINT "bank_cashier_accounts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bank_cashier_accounts_key" ON "bank_cashier_accounts" USING btree ("money_account_id","sender_account");--> statement-breakpoint
CREATE INDEX "bank_cashier_accounts_cashier_idx" ON "bank_cashier_accounts" USING btree ("cashier_user_id");