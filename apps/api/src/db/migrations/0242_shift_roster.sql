-- ADR-0391: «Ээлжийн хуваарь» (typed days, swaps, the named shifts), paid and unpaid leave, and the
-- salary of the planned hours missed. Only adds; hand-added: this comment and the REVOKEs.
CREATE TABLE "hr_roster_days" (
	"user_id" bigint NOT NULL,
	"date" date NOT NULL,
	"starts_at" text,
	"ends_at" text,
	"break_minutes" smallint DEFAULT 0 NOT NULL,
	"updated_by" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_roster_days_user_id_date_pk" PRIMARY KEY("user_id","date"),
	CONSTRAINT "hr_roster_days_hours" CHECK (("hr_roster_days"."starts_at" IS NULL AND "hr_roster_days"."ends_at" IS NULL AND "hr_roster_days"."break_minutes" = 0)
        OR ("hr_roster_days"."starts_at" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "hr_roster_days"."ends_at" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
          AND "hr_roster_days"."ends_at" > "hr_roster_days"."starts_at" AND "hr_roster_days"."break_minutes" BETWEEN 0 AND 180))
);
--> statement-breakpoint
CREATE TABLE "hr_shift_swaps" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "hr_shift_swaps_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" bigint NOT NULL,
	"peer_user_id" bigint NOT NULL,
	"on_date" date NOT NULL,
	"peer_date" date,
	"note" text,
	"status" text DEFAULT 'PENDING_PEER' NOT NULL,
	"peer_answered_at" timestamp with time zone,
	"decided_by" bigint,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_shift_swaps_two_people" CHECK ("hr_shift_swaps"."user_id" <> "hr_shift_swaps"."peer_user_id"),
	CONSTRAINT "hr_shift_swaps_two_dates" CHECK ("hr_shift_swaps"."peer_date" IS NULL OR "hr_shift_swaps"."peer_date" <> "hr_shift_swaps"."on_date"),
	CONSTRAINT "hr_shift_swaps_status" CHECK ("hr_shift_swaps"."status" IN ('PENDING_PEER', 'PENDING_MANAGER', 'APPROVED', 'REJECTED', 'CANCELLED')),
	CONSTRAINT "hr_shift_swaps_note" CHECK ("hr_shift_swaps"."note" IS NULL OR length("hr_shift_swaps"."note") BETWEEN 1 AND 300),
	CONSTRAINT "hr_shift_swaps_decision_note" CHECK ("hr_shift_swaps"."decision_note" IS NULL OR length("hr_shift_swaps"."decision_note") BETWEEN 1 AND 200),
	CONSTRAINT "hr_shift_swaps_decided" CHECK (("hr_shift_swaps"."decided_by" IS NULL) = ("hr_shift_swaps"."decided_at" IS NULL) AND ("hr_shift_swaps"."status" <> 'APPROVED' OR "hr_shift_swaps"."decided_by" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "hr_request_types" ADD COLUMN "paid" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "hr_settings" ADD COLUMN "shifts" jsonb;--> statement-breakpoint
ALTER TABLE "payroll_lines" ADD COLUMN "attendance_cut" numeric(14, 2) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payroll_lines" ADD COLUMN "attendance_basis" jsonb;--> statement-breakpoint
ALTER TABLE "payroll_position_kpis" ADD COLUMN "deduct_attendance" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "hr_roster_days" ADD CONSTRAINT "hr_roster_days_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_roster_days" ADD CONSTRAINT "hr_roster_days_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_shift_swaps" ADD CONSTRAINT "hr_shift_swaps_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_shift_swaps" ADD CONSTRAINT "hr_shift_swaps_peer_user_id_users_id_fk" FOREIGN KEY ("peer_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_shift_swaps" ADD CONSTRAINT "hr_shift_swaps_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hr_roster_days_date_idx" ON "hr_roster_days" USING btree ("date");--> statement-breakpoint
CREATE INDEX "hr_shift_swaps_user_idx" ON "hr_shift_swaps" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "hr_shift_swaps_peer_idx" ON "hr_shift_swaps" USING btree ("peer_user_id","created_at");--> statement-breakpoint
CREATE INDEX "hr_shift_swaps_open_idx" ON "hr_shift_swaps" USING btree ("status") WHERE "hr_shift_swaps"."status" IN ('PENDING_PEER', 'PENDING_MANAGER');--> statement-breakpoint
ALTER TABLE "hr_settings" ADD CONSTRAINT "hr_settings_shifts" CHECK ("hr_settings"."shifts" IS NULL OR jsonb_typeof("hr_settings"."shifts") = 'array');--> statement-breakpoint
ALTER TABLE "payroll_lines" ADD CONSTRAINT "payroll_lines_attendance_cut" CHECK ("payroll_lines"."attendance_cut" >= 0 AND "payroll_lines"."attendance_cut" <= COALESCE("payroll_lines"."salary_paid", "payroll_lines"."base_salary"));--> statement-breakpoint
REVOKE TRUNCATE ON hr_roster_days FROM app;--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON hr_shift_swaps FROM app;
