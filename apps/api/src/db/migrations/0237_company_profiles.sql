CREATE TABLE "company_profiles" (
	"company_code" text PRIMARY KEY NOT NULL,
	"address" text,
	"phone" text,
	"email" text,
	"city" text,
	"director_title" text,
	"director_name" text,
	"accountant_name" text,
	"updated_by" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "company_profiles_values" CHECK (("company_profiles"."address" IS NULL OR length("company_profiles"."address") BETWEEN 1 AND 300) AND ("company_profiles"."phone" IS NULL OR length("company_profiles"."phone") BETWEEN 1 AND 100) AND ("company_profiles"."email" IS NULL OR length("company_profiles"."email") BETWEEN 1 AND 200) AND ("company_profiles"."city" IS NULL OR length("company_profiles"."city") BETWEEN 1 AND 100) AND ("company_profiles"."director_title" IS NULL OR length("company_profiles"."director_title") BETWEEN 1 AND 100) AND ("company_profiles"."director_name" IS NULL OR length("company_profiles"."director_name") BETWEEN 1 AND 100) AND ("company_profiles"."accountant_name" IS NULL OR length("company_profiles"."accountant_name") BETWEEN 1 AND 100))
);
--> statement-breakpoint
ALTER TABLE "company_profiles" ADD CONSTRAINT "company_profiles_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;