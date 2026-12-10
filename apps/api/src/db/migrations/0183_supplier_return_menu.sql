CREATE TABLE "supplier_return_locations" (
	"user_id" bigint PRIMARY KEY NOT NULL,
	"warehouse_id" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "goods_issue_lines" ADD COLUMN "created_by" bigint;--> statement-breakpoint
ALTER TABLE "supplier_return_locations" ADD CONSTRAINT "supplier_return_locations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_return_locations" ADD CONSTRAINT "supplier_return_locations_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_issue_lines" ADD CONSTRAINT "goods_issue_lines_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;-- ADR-0328: who entered each goods-issue line; the location each person's supplier-return lines leave from.
