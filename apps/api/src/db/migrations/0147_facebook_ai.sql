-- Facebook replies by the model (owner 2026-12-03, ADR-0276): the Page's mode, DRAFT (the model
-- drafts, a person sends) or AUTO (it sends itself), and which messages it sent on its own.

ALTER TABLE "facebook_messages" ADD COLUMN "by_ai" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "facebook_settings" ADD COLUMN "ai_mode" text DEFAULT 'DRAFT' NOT NULL;--> statement-breakpoint
ALTER TABLE "facebook_messages" ADD CONSTRAINT "facebook_messages_by_ai" CHECK (NOT "facebook_messages"."by_ai" OR ("facebook_messages"."direction" = 'OUT' AND "facebook_messages"."sent_by" IS NULL));--> statement-breakpoint
ALTER TABLE "facebook_settings" ADD CONSTRAINT "facebook_settings_ai_mode" CHECK ("facebook_settings"."ai_mode" IN ('DRAFT', 'AUTO'));
