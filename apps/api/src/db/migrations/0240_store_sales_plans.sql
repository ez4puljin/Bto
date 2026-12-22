-- ADR-0386: «Борлуулалтын төлөвлөгөө» (how each till is planned, and its plans by month), and a race's
-- prize worth more than the item's own amount. Only adds and widens; hand-added: this comment and the
-- REVOKEs.
CREATE TABLE "store_sales_plan_places" (
	"till_id" bigint PRIMARY KEY NOT NULL,
	"mode" text,
	"position_ids" bigint[] DEFAULT '{}'::bigint[] NOT NULL,
	"updated_by" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_sales_plan_places_mode" CHECK ("store_sales_plan_places"."mode" IS NULL OR "store_sales_plan_places"."mode" IN ('PLACE', 'PERSON'))
);
--> statement-breakpoint
CREATE TABLE "store_sales_plans" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "store_sales_plans_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"month" text NOT NULL,
	"till_id" bigint NOT NULL,
	"user_id" bigint,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"status" text NOT NULL,
	"approved_by" bigint,
	"approved_at" timestamp with time zone,
	"history" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_sales_plans_key" UNIQUE NULLS NOT DISTINCT("month","till_id","user_id"),
	CONSTRAINT "store_sales_plans_month" CHECK ("store_sales_plans"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "store_sales_plans_days" CHECK ("store_sales_plans"."from_date" <= "store_sales_plans"."to_date" AND to_char("store_sales_plans"."from_date", 'YYYY-MM') = "store_sales_plans"."month" AND to_char("store_sales_plans"."to_date", 'YYYY-MM') = "store_sales_plans"."month"),
	CONSTRAINT "store_sales_plans_amount" CHECK ("store_sales_plans"."amount" > 0),
	CONSTRAINT "store_sales_plans_status" CHECK ("store_sales_plans"."status" IN ('DRAFT', 'APPROVED')),
	CONSTRAINT "store_sales_plans_approved" CHECK (("store_sales_plans"."status" = 'APPROVED') = ("store_sales_plans"."approved_by" IS NOT NULL) AND ("store_sales_plans"."approved_by" IS NULL) = ("store_sales_plans"."approved_at" IS NULL)),
	CONSTRAINT "store_sales_plans_history" CHECK (jsonb_typeof("store_sales_plans"."history") = 'array')
);
--> statement-breakpoint
ALTER TABLE "payroll_line_items" DROP CONSTRAINT "payroll_line_items_score";--> statement-breakpoint
ALTER TABLE "store_sales_plan_places" ADD CONSTRAINT "store_sales_plan_places_till_id_pos_tills_id_fk" FOREIGN KEY ("till_id") REFERENCES "public"."pos_tills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_sales_plan_places" ADD CONSTRAINT "store_sales_plan_places_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_sales_plans" ADD CONSTRAINT "store_sales_plans_till_id_pos_tills_id_fk" FOREIGN KEY ("till_id") REFERENCES "public"."pos_tills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_sales_plans" ADD CONSTRAINT "store_sales_plans_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_sales_plans" ADD CONSTRAINT "store_sales_plans_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_sales_plans" ADD CONSTRAINT "store_sales_plans_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_line_items" ADD CONSTRAINT "payroll_line_items_score" CHECK ("payroll_line_items"."score_percent" IS NULL OR "payroll_line_items"."score_percent" BETWEEN 0 AND CASE WHEN "payroll_line_items"."source" = 'SALES_RACE' THEN 999.99 ELSE 100 END);--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON store_sales_plan_places FROM app;--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON store_sales_plans FROM app;
