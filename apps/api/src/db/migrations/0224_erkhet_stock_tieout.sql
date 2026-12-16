CREATE TABLE "erkhet_stock_runs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "erkhet_stock_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"status" text DEFAULT 'QUEUED' NOT NULL,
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
	CONSTRAINT "erkhet_stock_runs_status" CHECK ("erkhet_stock_runs"."status" IN ('QUEUED', 'RUNNING', 'DONE', 'FAILED')),
	CONSTRAINT "erkhet_stock_runs_failure" CHECK (("erkhet_stock_runs"."failure" IS NOT NULL) = ("erkhet_stock_runs"."status" = 'FAILED') AND ("erkhet_stock_runs"."failure" IS NULL OR "erkhet_stock_runs"."failure" IN ('NOT_CONFIGURED', 'KEY_UNREADABLE', 'LOGIN_FAILED', 'COMPANY_UNREACHABLE', 'UNREACHABLE', 'TIMEOUT', 'UNEXPECTED_ANSWER', 'UNEXPECTED_FILE', 'INTERRUPTED', 'INTERNAL', 'UNEXPECTED_REPORT', 'NO_POSTER', 'POSTING_REFUSED'))),
	CONSTRAINT "erkhet_stock_runs_slot" CHECK (("erkhet_stock_runs"."active_slot" IS NOT NULL) = ("erkhet_stock_runs"."status" IN ('QUEUED', 'RUNNING')) AND coalesce("erkhet_stock_runs"."active_slot", 1) = 1),
	CONSTRAINT "erkhet_stock_runs_done" CHECK ("erkhet_stock_runs"."status" <> 'DONE' OR ("erkhet_stock_runs"."summary" IS NOT NULL AND "erkhet_stock_runs"."finished_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "erkhet_stock_runs" ADD CONSTRAINT "erkhet_stock_runs_started_by_users_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "erkhet_stock_runs_one_active" ON "erkhet_stock_runs" USING btree ("active_slot");--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON "erkhet_stock_runs" FROM app;
