-- ADR-0403: a supplier may bring several delivery notes into one receiving day, so one OPEN note per
-- supplier is no longer unique; a finished day goes into the archive; the positions that receive at a
-- supermarket place. Only adds, besides the dropped index. Hand-added: this comment.
CREATE TABLE "store_receiving_hall_roles" (
	"warehouse_id" bigint NOT NULL,
	"role_id" bigint NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_receiving_hall_roles_warehouse_id_role_id_pk" PRIMARY KEY("warehouse_id","role_id")
);
--> statement-breakpoint
DROP INDEX "store_receivings_batch_open_supplier";--> statement-breakpoint
ALTER TABLE "store_receiving_batches" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "store_receiving_batches" ADD COLUMN "archived_by" bigint;--> statement-breakpoint
ALTER TABLE "store_receiving_hall_roles" ADD CONSTRAINT "store_receiving_hall_roles_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receiving_hall_roles" ADD CONSTRAINT "store_receiving_hall_roles_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receiving_hall_roles" ADD CONSTRAINT "store_receiving_hall_roles_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "store_receiving_hall_roles_role_idx" ON "store_receiving_hall_roles" USING btree ("role_id");--> statement-breakpoint
ALTER TABLE "store_receiving_batches" ADD CONSTRAINT "store_receiving_batches_archived_by_users_id_fk" FOREIGN KEY ("archived_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receiving_batches" ADD CONSTRAINT "store_receiving_batches_archived" CHECK ("store_receiving_batches"."archived_at" IS NULL OR "store_receiving_batches"."status" <> 'OPEN');