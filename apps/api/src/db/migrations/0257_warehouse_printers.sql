-- 0257_warehouse_printers: each warehouse's own 80 mm printer for its picking slips (ADR-0410). Only
-- adds (ADR-0298): which printer serves a warehouse, how the bridge finds its printer, and what a
-- print job carries. The rows of print_station_warehouses are settings, replaced as the office sets
-- them, so app keeps its DELETE.
CREATE TABLE "print_station_warehouses" (
	"warehouse_id" bigint PRIMARY KEY NOT NULL,
	"station_id" bigint NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "print_jobs" ADD COLUMN "kind" text DEFAULT 'LABEL' NOT NULL;--> statement-breakpoint
ALTER TABLE "print_jobs" ADD COLUMN "warehouse_id" bigint;--> statement-breakpoint
ALTER TABLE "print_stations" ADD COLUMN "printer_state" text;--> statement-breakpoint
ALTER TABLE "print_station_warehouses" ADD CONSTRAINT "print_station_warehouses_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "print_station_warehouses" ADD CONSTRAINT "print_station_warehouses_station_id_print_stations_id_fk" FOREIGN KEY ("station_id") REFERENCES "public"."print_stations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "print_station_warehouses" ADD CONSTRAINT "print_station_warehouses_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "print_station_warehouses_station_idx" ON "print_station_warehouses" USING btree ("station_id");--> statement-breakpoint
ALTER TABLE "print_jobs" ADD CONSTRAINT "print_jobs_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "print_jobs_warehouse_idx" ON "print_jobs" USING btree ("warehouse_id","created_at") WHERE "print_jobs"."warehouse_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "print_jobs" ADD CONSTRAINT "print_jobs_kind" CHECK ("print_jobs"."kind" IN ('LABEL', 'PICK_LIST'));--> statement-breakpoint
ALTER TABLE "print_jobs" ADD CONSTRAINT "print_jobs_warehouse" CHECK (("print_jobs"."kind" = 'PICK_LIST') = ("print_jobs"."warehouse_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "print_stations" ADD CONSTRAINT "print_stations_printer_state" CHECK ("print_stations"."printer_state" IS NULL OR "print_stations"."printer_state" IN ('OK', 'OFFLINE', 'NO_PAPER', 'ERROR', 'MISSING'));
