CREATE TABLE "phone_agent_lessons" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "phone_agent_lessons_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"text" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"call_id" bigint,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "phone_agent_lessons_text" CHECK (char_length("phone_agent_lessons"."text") BETWEEN 1 AND 300)
);
--> statement-breakpoint
CREATE TABLE "phone_product_aliases" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "phone_product_aliases_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"phrase" text NOT NULL,
	"phrase_key" text NOT NULL,
	"product_id" bigint NOT NULL,
	"status" text NOT NULL,
	"source" text NOT NULL,
	"call_id" bigint,
	"created_by" bigint,
	"decided_by" bigint,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "phone_product_aliases_key" UNIQUE("product_id","phrase_key"),
	CONSTRAINT "phone_product_aliases_status" CHECK ("phone_product_aliases"."status" IN ('ACTIVE', 'SUGGESTED', 'REJECTED')),
	CONSTRAINT "phone_product_aliases_source" CHECK ("phone_product_aliases"."source" IN ('STAFF', 'AI')),
	CONSTRAINT "phone_product_aliases_phrase" CHECK (char_length("phone_product_aliases"."phrase") BETWEEN 1 AND 80 AND char_length("phone_product_aliases"."phrase_key") >= 1),
	CONSTRAINT "phone_product_aliases_origin" CHECK (("phone_product_aliases"."source" = 'STAFF') = ("phone_product_aliases"."created_by" IS NOT NULL) AND ("phone_product_aliases"."source" = 'AI') = ("phone_product_aliases"."call_id" IS NOT NULL)),
	CONSTRAINT "phone_product_aliases_decided" CHECK (("phone_product_aliases"."decided_at" IS NULL) = ("phone_product_aliases"."decided_by" IS NULL) AND ("phone_product_aliases"."status" <> 'SUGGESTED' OR "phone_product_aliases"."decided_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "phone_agent_lessons" ADD CONSTRAINT "phone_agent_lessons_call_id_phone_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."phone_calls"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_agent_lessons" ADD CONSTRAINT "phone_agent_lessons_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_product_aliases" ADD CONSTRAINT "phone_product_aliases_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_product_aliases" ADD CONSTRAINT "phone_product_aliases_call_id_phone_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."phone_calls"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_product_aliases" ADD CONSTRAINT "phone_product_aliases_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_product_aliases" ADD CONSTRAINT "phone_product_aliases_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "phone_product_aliases_status_idx" ON "phone_product_aliases" USING btree ("status","id");--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON "phone_product_aliases", "phone_agent_lessons" FROM app;