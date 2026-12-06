CREATE TABLE "erkhet_opening_runs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "erkhet_opening_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"status" text DEFAULT 'QUEUED' NOT NULL,
	"trigger" text NOT NULL,
	"business_day" date NOT NULL,
	"active_slot" smallint,
	"opening_date" date NOT NULL,
	"correct" boolean NOT NULL,
	"started_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"failure" text,
	"failure_detail" jsonb,
	"summary" jsonb,
	CONSTRAINT "erkhet_opening_runs_status" CHECK ("erkhet_opening_runs"."status" IN ('QUEUED', 'RUNNING', 'DONE', 'FAILED')),
	CONSTRAINT "erkhet_opening_runs_trigger" CHECK ("erkhet_opening_runs"."trigger" IN ('MANUAL', 'NIGHTLY')),
	CONSTRAINT "erkhet_opening_runs_failure" CHECK (("erkhet_opening_runs"."failure" IS NOT NULL) = ("erkhet_opening_runs"."status" = 'FAILED') AND ("erkhet_opening_runs"."failure" IS NULL OR "erkhet_opening_runs"."failure" IN ('NOT_CONFIGURED', 'KEY_UNREADABLE', 'LOGIN_FAILED', 'COMPANY_UNREACHABLE', 'UNREACHABLE', 'TIMEOUT', 'UNEXPECTED_ANSWER', 'UNEXPECTED_FILE', 'INTERRUPTED', 'INTERNAL', 'UNEXPECTED_REPORT', 'NO_POSTER', 'POSTING_REFUSED'))),
	CONSTRAINT "erkhet_opening_runs_slot" CHECK (("erkhet_opening_runs"."active_slot" IS NOT NULL) = ("erkhet_opening_runs"."status" IN ('QUEUED', 'RUNNING')) AND coalesce("erkhet_opening_runs"."active_slot", 1) = 1),
	CONSTRAINT "erkhet_opening_runs_done" CHECK ("erkhet_opening_runs"."status" <> 'DONE' OR ("erkhet_opening_runs"."summary" IS NOT NULL AND "erkhet_opening_runs"."finished_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "erkhet_settings" ADD COLUMN "opening_date" date;--> statement-breakpoint
ALTER TABLE "erkhet_settings" ADD COLUMN "opening_correct" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "erkhet_settings" ADD COLUMN "opening_poster" bigint;--> statement-breakpoint
ALTER TABLE "erkhet_opening_runs" ADD CONSTRAINT "erkhet_opening_runs_started_by_users_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "erkhet_opening_runs_one_active" ON "erkhet_opening_runs" USING btree ("active_slot");--> statement-breakpoint
CREATE UNIQUE INDEX "erkhet_opening_runs_nightly_day" ON "erkhet_opening_runs" USING btree ("business_day") WHERE "erkhet_opening_runs"."trigger" = 'NIGHTLY';--> statement-breakpoint
ALTER TABLE "erkhet_settings" ADD CONSTRAINT "erkhet_settings_opening_poster_users_id_fk" FOREIGN KEY ("opening_poster") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON "erkhet_opening_runs" FROM app;