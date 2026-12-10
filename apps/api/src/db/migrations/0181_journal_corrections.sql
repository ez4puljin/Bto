CREATE TABLE "journal_corrections" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "journal_corrections_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"original_entry_id" bigint NOT NULL,
	"original_number" text NOT NULL,
	"reversal_entry_id" bigint NOT NULL,
	"reversal_number" text NOT NULL,
	"new_entry_id" bigint NOT NULL,
	"new_number" text NOT NULL,
	"reason" text NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "journal_corrections_reason" CHECK (length("journal_corrections"."reason") BETWEEN 1 AND 500),
	CONSTRAINT "journal_corrections_entries" CHECK ("journal_corrections"."original_entry_id" <> "journal_corrections"."reversal_entry_id" AND "journal_corrections"."original_entry_id" <> "journal_corrections"."new_entry_id" AND "journal_corrections"."reversal_entry_id" <> "journal_corrections"."new_entry_id")
);
--> statement-breakpoint
ALTER TABLE "journal_corrections" ADD CONSTRAINT "journal_corrections_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "journal_corrections_original_key" ON "journal_corrections" USING btree ("original_entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "journal_corrections_reversal_key" ON "journal_corrections" USING btree ("reversal_entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "journal_corrections_new_key" ON "journal_corrections" USING btree ("new_entry_id");--> statement-breakpoint
-- Written once, never changed or removed (ADR-0323).
REVOKE UPDATE, DELETE, TRUNCATE ON "journal_corrections" FROM app;
