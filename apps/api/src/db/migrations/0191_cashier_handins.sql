-- ADR-0339 #5 (owner 2026-12-11 «кассчин бүрээр»): a cashier's transfer, card or credit handed in for
-- a till and day. Adds only (ADR-0298).
CREATE TABLE "pos_cashier_handins" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pos_cashier_handins_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"till_id" bigint NOT NULL,
	"day" date NOT NULL,
	"cashier_user_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"confirmed_by" bigint NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_cashier_handins_kind" CHECK ("pos_cashier_handins"."kind" IN ('TRANSFER','CARD','CREDIT')),
	CONSTRAINT "pos_cashier_handins_amount" CHECK ("pos_cashier_handins"."amount" >= 0)
);
--> statement-breakpoint
ALTER TABLE "pos_cashier_handins" ADD CONSTRAINT "pos_cashier_handins_till_id_pos_tills_id_fk" FOREIGN KEY ("till_id") REFERENCES "public"."pos_tills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_cashier_handins" ADD CONSTRAINT "pos_cashier_handins_cashier_user_id_users_id_fk" FOREIGN KEY ("cashier_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_cashier_handins" ADD CONSTRAINT "pos_cashier_handins_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pos_cashier_handins_key" ON "pos_cashier_handins" USING btree ("till_id","day","cashier_user_id","kind");--> statement-breakpoint
CREATE INDEX "pos_cashier_handins_day_idx" ON "pos_cashier_handins" USING btree ("day");