CREATE TABLE "door_access_log" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "door_access_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"device_id" bigint,
	"code" text NOT NULL,
	"doc_kind" text,
	"doc_number" text,
	"ok" boolean NOT NULL,
	"reason" text,
	"ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "door_access_log_values" CHECK (length("door_access_log"."code") <= 100
        AND ("door_access_log"."doc_kind" IS NULL OR "door_access_log"."doc_kind" IN ('TR', 'MV', 'ORDER'))
        AND (NOT "door_access_log"."ok" OR ("door_access_log"."device_id" IS NOT NULL AND "door_access_log"."doc_number" IS NOT NULL))
        AND ("door_access_log"."reason" IS NULL OR length("door_access_log"."reason") <= 200)
        AND ("door_access_log"."ip" IS NULL OR length("door_access_log"."ip") <= 64))
);
--> statement-breakpoint
CREATE TABLE "door_devices" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "door_devices_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"warehouse_id" bigint NOT NULL,
	"token_hash" text NOT NULL,
	"token_hint" text NOT NULL,
	"token_issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"valid_hours" integer DEFAULT 24 NOT NULL,
	"open_seconds" integer DEFAULT 5 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"last_seen_at" timestamp with time zone,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "door_devices_values" CHECK (length("door_devices"."name") BETWEEN 1 AND 60
        AND "door_devices"."valid_hours" BETWEEN 1 AND 720
        AND "door_devices"."open_seconds" BETWEEN 1 AND 60
        AND length("door_devices"."token_hash") = 64)
);
--> statement-breakpoint
ALTER TABLE "door_access_log" ADD CONSTRAINT "door_access_log_device_id_door_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."door_devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "door_devices" ADD CONSTRAINT "door_devices_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "door_devices" ADD CONSTRAINT "door_devices_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "door_access_log_device_idx" ON "door_access_log" USING btree ("device_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "door_access_log_once" ON "door_access_log" USING btree ("device_id","doc_number") WHERE "door_access_log"."ok";--> statement-breakpoint
CREATE UNIQUE INDEX "door_devices_token_hash" ON "door_devices" USING btree ("token_hash");--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "door_access_log" FROM app;--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON "door_devices" FROM app;
