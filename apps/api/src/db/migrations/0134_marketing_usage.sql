CREATE TABLE "marketing_images" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "marketing_images_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" bigint,
	"skill_id" text NOT NULL,
	"model" text NOT NULL,
	"quality" text NOT NULL,
	"size" text NOT NULL,
	"with_photo" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"failure_reason" text,
	"provider_code" text,
	"input_tokens" integer,
	"output_tokens" integer,
	"cost_usd" numeric(14, 6),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "marketing_images_status" CHECK ("marketing_images"."status" IN ('PENDING', 'DONE', 'FAILED')),
	CONSTRAINT "marketing_images_counts" CHECK (coalesce("marketing_images"."input_tokens", 0) >= 0 AND coalesce("marketing_images"."output_tokens", 0) >= 0 AND coalesce("marketing_images"."cost_usd", 0) >= 0)
);
--> statement-breakpoint
ALTER TABLE "marketing_images" ADD CONSTRAINT "marketing_images_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "marketing_images_created_idx" ON "marketing_images" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "marketing_images_user_idx" ON "marketing_images" USING btree ("user_id","created_at");--> statement-breakpoint
-- Hand-written (ADR-0262): the usage record is never deleted by the app.
REVOKE DELETE, TRUNCATE ON "marketing_images" FROM app;
