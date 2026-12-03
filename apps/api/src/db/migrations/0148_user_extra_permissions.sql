-- Rights given to one person on top of their position (ADR-0278): only the staff app's menu rights,
-- ticked by ADMIN on «Апп → Ажилтны аппын цэс». The guard reads them with the roles' rights.

CREATE TABLE "user_extra_permissions" (
	"user_id" bigint NOT NULL,
	"permission_code" text NOT NULL,
	"granted_by" bigint,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_extra_permissions_user_id_permission_code_pk" PRIMARY KEY("user_id","permission_code")
);
--> statement-breakpoint
ALTER TABLE "user_extra_permissions" ADD CONSTRAINT "user_extra_permissions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_extra_permissions" ADD CONSTRAINT "user_extra_permissions_permission_code_permissions_code_fk" FOREIGN KEY ("permission_code") REFERENCES "public"."permissions"("code") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_extra_permissions" ADD CONSTRAINT "user_extra_permissions_granted_by_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_extra_permissions_permission_code_idx" ON "user_extra_permissions" USING btree ("permission_code");