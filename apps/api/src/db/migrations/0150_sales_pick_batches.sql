-- «Ачилтаар бэлдэх» (owner 2026-12-03, ADR-0280): several orders of one stage gathered into a
-- batch, picked per warehouse on one sheet and moved over the stages as one card. The orders stay
-- whole (sales_orders.batch_id); a batch is never deleted, it is dissolved.

CREATE TABLE "sales_pick_batches" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sales_pick_batches_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"pipeline_id" bigint NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"dissolved_at" timestamp with time zone,
	"dissolved_by" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_pick_batches_dissolved" CHECK (("sales_pick_batches"."dissolved_at" IS NULL) = ("sales_pick_batches"."dissolved_by" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "sales_orders" ADD COLUMN "batch_id" bigint;--> statement-breakpoint
ALTER TABLE "sales_pick_batches" ADD CONSTRAINT "sales_pick_batches_pipeline_id_sales_pipelines_id_fk" FOREIGN KEY ("pipeline_id") REFERENCES "public"."sales_pipelines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_pick_batches" ADD CONSTRAINT "sales_pick_batches_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_pick_batches" ADD CONSTRAINT "sales_pick_batches_dissolved_by_users_id_fk" FOREIGN KEY ("dissolved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sales_pick_batches_pipeline_idx" ON "sales_pick_batches" USING btree ("pipeline_id","id");--> statement-breakpoint
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_batch_id_sales_pick_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."sales_pick_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sales_orders_batch_idx" ON "sales_orders" USING btree ("batch_id","id") WHERE "sales_orders"."batch_id" IS NOT NULL;--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON "sales_pick_batches" FROM app;