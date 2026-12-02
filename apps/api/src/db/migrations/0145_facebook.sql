-- The company's Facebook Page (ADR-0276): the connection (one row, its secrets sealed), the
-- Messenger conversations and their messages, and the marketing pictures published to the Page.
-- A message and a post are written once: the app role may not change them, and only a message is
-- ever deleted (a person's request to delete their data, privacy.html).

CREATE TABLE "facebook_conversations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "facebook_conversations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"psid" text NOT NULL,
	"name" text,
	"last_message_at" timestamp with time zone NOT NULL,
	"last_message_text" text,
	"last_incoming_at" timestamp with time zone,
	"unread" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "facebook_conversations_unread" CHECK ("facebook_conversations"."unread" >= 0)
);
--> statement-breakpoint
CREATE TABLE "facebook_messages" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "facebook_messages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"conversation_id" bigint NOT NULL,
	"mid" text,
	"direction" text NOT NULL,
	"body" text,
	"attachments" jsonb,
	"sent_by" bigint,
	"sent_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "facebook_messages_direction" CHECK ("facebook_messages"."direction" IN ('IN', 'OUT')),
	CONSTRAINT "facebook_messages_sent_by" CHECK ("facebook_messages"."sent_by" IS NULL OR "facebook_messages"."direction" = 'OUT'),
	CONSTRAINT "facebook_messages_content" CHECK ("facebook_messages"."body" IS NOT NULL OR jsonb_typeof("facebook_messages"."attachments") = 'array')
);
--> statement-breakpoint
CREATE TABLE "facebook_posts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "facebook_posts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"marketing_image_id" bigint NOT NULL,
	"caption" text,
	"status" text NOT NULL,
	"facebook_post_id" text,
	"failure" text,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "facebook_posts_status" CHECK ("facebook_posts"."status" IN ('PUBLISHED', 'FAILED')),
	CONSTRAINT "facebook_posts_outcome" CHECK (("facebook_posts"."status" = 'PUBLISHED') = ("facebook_posts"."facebook_post_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "facebook_settings" (
	"id" smallint PRIMARY KEY NOT NULL,
	"verify_token" text NOT NULL,
	"page_id" text,
	"page_name" text,
	"app_secret_sealed" text,
	"page_token_sealed" text,
	"last_event_at" timestamp with time zone,
	"last_bad_signature_at" timestamp with time zone,
	"updated_by" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "facebook_settings_single" CHECK ("facebook_settings"."id" = 1),
	CONSTRAINT "facebook_settings_verify_token" CHECK (char_length("facebook_settings"."verify_token") BETWEEN 16 AND 200)
);
--> statement-breakpoint
ALTER TABLE "facebook_messages" ADD CONSTRAINT "facebook_messages_conversation_id_facebook_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."facebook_conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facebook_messages" ADD CONSTRAINT "facebook_messages_sent_by_users_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facebook_posts" ADD CONSTRAINT "facebook_posts_marketing_image_id_marketing_images_id_fk" FOREIGN KEY ("marketing_image_id") REFERENCES "public"."marketing_images"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facebook_posts" ADD CONSTRAINT "facebook_posts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facebook_settings" ADD CONSTRAINT "facebook_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "facebook_conversations_psid_key" ON "facebook_conversations" USING btree ("psid");--> statement-breakpoint
CREATE INDEX "facebook_conversations_last_idx" ON "facebook_conversations" USING btree ("last_message_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "facebook_messages_mid_key" ON "facebook_messages" USING btree ("mid");--> statement-breakpoint
CREATE INDEX "facebook_messages_conversation_idx" ON "facebook_messages" USING btree ("conversation_id","sent_at","id");--> statement-breakpoint
CREATE INDEX "facebook_posts_image_idx" ON "facebook_posts" USING btree ("marketing_image_id");--> statement-breakpoint
REVOKE UPDATE, TRUNCATE ON "facebook_messages" FROM app;--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "facebook_posts" FROM app;
