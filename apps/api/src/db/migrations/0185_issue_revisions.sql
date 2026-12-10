CREATE TABLE "goods_issue_revisions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "goods_issue_revisions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"issue_id" bigint NOT NULL,
	"revision" integer NOT NULL,
	"changes" jsonb NOT NULL,
	"reason" text,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "goods_issue_revisions_key" UNIQUE("issue_id","revision")
);
--> statement-breakpoint
ALTER TABLE "goods_issue_confirmations" ADD COLUMN "book_revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "goods_issue_lines" ADD COLUMN "superseded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "goods_issue_lines" ADD COLUMN "superseded_by" bigint;--> statement-breakpoint
ALTER TABLE "goods_issue_revisions" ADD CONSTRAINT "goods_issue_revisions_issue_id_goods_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."goods_issues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_issue_revisions" ADD CONSTRAINT "goods_issue_revisions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_issue_lines" ADD CONSTRAINT "goods_issue_lines_superseded_by_users_id_fk" FOREIGN KEY ("superseded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- ADR-0335: the edit history of a posted issue is written once and never changed.
REVOKE UPDATE, DELETE, TRUNCATE ON "goods_issue_revisions" FROM app;
