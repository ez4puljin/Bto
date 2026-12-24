ALTER TABLE "sales_pipelines" ADD COLUMN "printed_stage_id" bigint;--> statement-breakpoint
ALTER TABLE "sales_pipelines" ADD COLUMN "picking_stage_id" bigint;--> statement-breakpoint
ALTER TABLE "sales_pipelines" ADD COLUMN "prepared_stage_id" bigint;--> statement-breakpoint
ALTER TABLE "sales_stage_moves" ADD COLUMN "auto" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sales_pipelines" ADD CONSTRAINT "sales_pipelines_printed_stage_fk" FOREIGN KEY ("id","printed_stage_id") REFERENCES "public"."sales_stages"("pipeline_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_pipelines" ADD CONSTRAINT "sales_pipelines_picking_stage_fk" FOREIGN KEY ("id","picking_stage_id") REFERENCES "public"."sales_stages"("pipeline_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_pipelines" ADD CONSTRAINT "sales_pipelines_prepared_stage_fk" FOREIGN KEY ("id","prepared_stage_id") REFERENCES "public"."sales_stages"("pipeline_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- ADR-0399: the stages of the boards in use, by what they are today: the one that prints the pick
-- list, «Бэлдэж буй…» and «Бэлдсэн…». A board without one of them keeps that step by hand; the admin
-- changes them in the pipeline's dialog.
UPDATE "sales_pipelines" p SET "printed_stage_id" = s."id"
FROM (
  SELECT DISTINCT ON ("pipeline_id") "pipeline_id", "id"
  FROM "sales_stages"
  WHERE "archived_at" IS NULL AND "action" IN ('NONE', 'PICK') AND "print_pick_list"
  ORDER BY "pipeline_id", "position", "id"
) s
WHERE s."pipeline_id" = p."id";--> statement-breakpoint
UPDATE "sales_pipelines" p SET "picking_stage_id" = s."id"
FROM (
  SELECT DISTINCT ON ("pipeline_id") "pipeline_id", "id"
  FROM "sales_stages"
  WHERE "archived_at" IS NULL AND "action" IN ('NONE', 'PICK') AND "name" ILIKE 'Бэлдэж буй%'
  ORDER BY "pipeline_id", "position", "id"
) s
WHERE s."pipeline_id" = p."id";--> statement-breakpoint
UPDATE "sales_pipelines" p SET "prepared_stage_id" = s."id"
FROM (
  SELECT DISTINCT ON ("pipeline_id") "pipeline_id", "id"
  FROM "sales_stages"
  WHERE "archived_at" IS NULL AND "action" IN ('NONE', 'PICK') AND "name" ILIKE 'Бэлдсэн%'
  ORDER BY "pipeline_id", "position", "id"
) s
WHERE s."pipeline_id" = p."id";
