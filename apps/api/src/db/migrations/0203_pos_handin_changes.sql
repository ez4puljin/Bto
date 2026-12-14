-- ADR-0354 (owner 2026-12-14): every change of a confirmed till cash hand-in, kept for ever. Adds only.
CREATE TABLE "pos_handin_changes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pos_handin_changes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"till_id" bigint NOT NULL,
	"day" date NOT NULL,
	"shift_id" bigint,
	"cashier_user_id" bigint NOT NULL,
	"old_amount" numeric(14, 2) NOT NULL,
	"old_payment_number" text,
	"new_amount" numeric(14, 2),
	"new_payment_number" text,
	"reason" text,
	"changed_by" bigint NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_handin_changes_reason" CHECK ("pos_handin_changes"."reason" IS NULL OR length("pos_handin_changes"."reason") BETWEEN 1 AND 300)
);
--> statement-breakpoint
ALTER TABLE "pos_handin_changes" ADD CONSTRAINT "pos_handin_changes_till_id_pos_tills_id_fk" FOREIGN KEY ("till_id") REFERENCES "public"."pos_tills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_handin_changes" ADD CONSTRAINT "pos_handin_changes_shift_id_pos_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."pos_shifts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_handin_changes" ADD CONSTRAINT "pos_handin_changes_cashier_user_id_users_id_fk" FOREIGN KEY ("cashier_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_handin_changes" ADD CONSTRAINT "pos_handin_changes_changed_by_users_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pos_handin_changes_day_idx" ON "pos_handin_changes" USING btree ("day","till_id");--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "pos_handin_changes" FROM app;
