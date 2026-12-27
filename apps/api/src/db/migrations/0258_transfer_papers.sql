-- 0258_transfer_papers: a hall movement's papers that print by themselves (ADR-0411). Only adds
-- (ADR-0298): one row per paper asked for, updated as it is printed; never deleted (the REVOKE is
-- added by hand).
CREATE TABLE "transfer_papers" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "transfer_papers_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"order_id" bigint NOT NULL,
	"warehouse_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"target" text NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claimed_at" timestamp with time zone,
	"job_id" bigint,
	"miss" text,
	"taken_at" timestamp with time zone,
	"taken_by" bigint,
	CONSTRAINT "transfer_papers_kind" CHECK ("transfer_papers"."kind" IN ('PICK_LIST', 'MOVEMENT')),
	CONSTRAINT "transfer_papers_target" CHECK ("transfer_papers"."target" IN ('WAREHOUSE', 'LEAD')),
	CONSTRAINT "transfer_papers_miss" CHECK ("transfer_papers"."miss" IS NULL OR ("transfer_papers"."miss" IN ('NO_PRINTER', 'NOT_READY') AND "transfer_papers"."job_id" IS NULL)),
	CONSTRAINT "transfer_papers_taken" CHECK (("transfer_papers"."taken_at" IS NULL) = ("transfer_papers"."taken_by" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "transfer_papers" ADD CONSTRAINT "transfer_papers_order_id_sales_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."sales_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_papers" ADD CONSTRAINT "transfer_papers_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_papers" ADD CONSTRAINT "transfer_papers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_papers" ADD CONSTRAINT "transfer_papers_job_id_print_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."print_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_papers" ADD CONSTRAINT "transfer_papers_taken_by_users_id_fk" FOREIGN KEY ("taken_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "transfer_papers_order_idx" ON "transfer_papers" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "transfer_papers_created_idx" ON "transfer_papers" USING btree ("created_at");--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON "transfer_papers" FROM app;
