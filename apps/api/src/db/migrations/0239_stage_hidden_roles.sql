ALTER TABLE "sales_stage_roles" DROP CONSTRAINT "sales_stage_roles_right";--> statement-breakpoint
ALTER TABLE "sales_pipelines" ADD COLUMN "keeper_warehouse_id" bigint;--> statement-breakpoint
ALTER TABLE "sales_pipelines" ADD CONSTRAINT "sales_pipelines_keeper_warehouse_id_warehouses_id_fk" FOREIGN KEY ("keeper_warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_stage_roles" ADD CONSTRAINT "sales_stage_roles_right" CHECK ("sales_stage_roles"."right" IN ('VIEW', 'EDIT', 'MOVE', 'HIDE'));