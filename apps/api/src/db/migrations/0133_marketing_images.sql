CREATE TABLE "marketing_image_settings" (
	"id" smallint PRIMARY KEY NOT NULL,
	"api_key_sealed" text,
	"api_key_hint" text,
	"model" text DEFAULT 'gpt-image-1' NOT NULL,
	"quality" text DEFAULT 'medium' NOT NULL,
	"updated_by" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "marketing_image_settings_single" CHECK ("marketing_image_settings"."id" = 1),
	CONSTRAINT "marketing_image_settings_key" CHECK (("marketing_image_settings"."api_key_sealed" IS NULL) = ("marketing_image_settings"."api_key_hint" IS NULL)),
	CONSTRAINT "marketing_image_settings_quality" CHECK ("marketing_image_settings"."quality" IN ('low', 'medium', 'high')),
	CONSTRAINT "marketing_image_settings_model" CHECK (length("marketing_image_settings"."model") BETWEEN 1 AND 80)
);
--> statement-breakpoint
ALTER TABLE "marketing_image_settings" ADD CONSTRAINT "marketing_image_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Hand-written (ADR-0261): the row of image settings is never deleted, like ai_picture_settings.
REVOKE DELETE, TRUNCATE ON "marketing_image_settings" FROM app;
