-- ADR-0393: what people record for the KPIs. The camera operator's weekly equipment check with the
-- floor organiser's decision, and who was called to a stocktake and how they took part. Only adds
-- and widens; hand-added: this comment, the REVOKEs and the owner's equipment list.
CREATE TABLE "facility_equipment_answers" (
	"check_id" bigint NOT NULL,
	"item_id" bigint NOT NULL,
	"state" text NOT NULL,
	"note" text,
	"photo_id" bigint,
	CONSTRAINT "facility_equipment_answers_check_id_item_id_pk" PRIMARY KEY("check_id","item_id"),
	CONSTRAINT "facility_equipment_answers_photo" UNIQUE("photo_id"),
	CONSTRAINT "facility_equipment_answers_state" CHECK ("facility_equipment_answers"."state" IN ('OK', 'FAULTY')),
	CONSTRAINT "facility_equipment_answers_note" CHECK (("facility_equipment_answers"."note" IS NULL OR length(btrim("facility_equipment_answers"."note")) BETWEEN 1 AND 300)
        AND ("facility_equipment_answers"."state" = 'OK' OR "facility_equipment_answers"."note" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "facility_equipment_checks" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "facility_equipment_checks_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"week_date" date NOT NULL,
	"user_id" bigint NOT NULL,
	"status" text DEFAULT 'SENT' NOT NULL,
	"note" text,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" bigint,
	"decision_note" text,
	CONSTRAINT "facility_equipment_checks_week" UNIQUE("week_date","user_id"),
	CONSTRAINT "facility_equipment_checks_saturday" CHECK (extract(isodow FROM "facility_equipment_checks"."week_date") = 6),
	CONSTRAINT "facility_equipment_checks_status" CHECK ("facility_equipment_checks"."status" IN ('SENT', 'CONFIRMED', 'RETURNED')),
	CONSTRAINT "facility_equipment_checks_decided" CHECK (("facility_equipment_checks"."status" = 'SENT') = ("facility_equipment_checks"."decided_at" IS NULL)
        AND ("facility_equipment_checks"."decided_at" IS NULL) = ("facility_equipment_checks"."decided_by" IS NULL)
        AND ("facility_equipment_checks"."status" <> 'RETURNED' OR "facility_equipment_checks"."decision_note" IS NOT NULL)
        AND ("facility_equipment_checks"."decided_by" IS NULL OR "facility_equipment_checks"."decided_by" <> "facility_equipment_checks"."user_id")),
	CONSTRAINT "facility_equipment_checks_notes" CHECK (("facility_equipment_checks"."note" IS NULL OR length("facility_equipment_checks"."note") <= 300)
        AND ("facility_equipment_checks"."decision_note" IS NULL OR length("facility_equipment_checks"."decision_note") <= 300))
);
--> statement-breakpoint
CREATE TABLE "facility_equipment_items" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "facility_equipment_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "facility_equipment_items_name" CHECK (length(btrim("facility_equipment_items"."name")) BETWEEN 1 AND 60)
);
--> statement-breakpoint
CREATE TABLE "stock_count_participants" (
	"stocktake_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"came" boolean,
	"rating" text,
	"note" text,
	"marked_at" timestamp with time zone,
	"marked_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_count_participants_stocktake_id_user_id_pk" PRIMARY KEY("stocktake_id","user_id"),
	CONSTRAINT "stock_count_participants_mark" CHECK (("stock_count_participants"."came" IS NULL) = ("stock_count_participants"."marked_at" IS NULL)
        AND ("stock_count_participants"."marked_at" IS NULL) = ("stock_count_participants"."marked_by" IS NULL)
        AND ("stock_count_participants"."came" IS TRUE) = ("stock_count_participants"."rating" IS NOT NULL)
        AND ("stock_count_participants"."rating" IS NULL OR "stock_count_participants"."rating" IN ('GOOD', 'FAIR', 'POOR'))
        AND ("stock_count_participants"."marked_by" IS NULL OR "stock_count_participants"."marked_by" <> "stock_count_participants"."user_id")),
	CONSTRAINT "stock_count_participants_note" CHECK (("stock_count_participants"."note" IS NULL OR length(btrim("stock_count_participants"."note")) BETWEEN 1 AND 300)
        AND ("stock_count_participants"."rating" IS NULL OR "stock_count_participants"."rating" = 'GOOD' OR "stock_count_participants"."note" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "facility_photos" DROP CONSTRAINT "facility_photos_kind";--> statement-breakpoint
ALTER TABLE "facility_equipment_answers" ADD CONSTRAINT "facility_equipment_answers_check_id_facility_equipment_checks_id_fk" FOREIGN KEY ("check_id") REFERENCES "public"."facility_equipment_checks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facility_equipment_answers" ADD CONSTRAINT "facility_equipment_answers_item_id_facility_equipment_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."facility_equipment_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facility_equipment_answers" ADD CONSTRAINT "facility_equipment_answers_photo_id_facility_photos_id_fk" FOREIGN KEY ("photo_id") REFERENCES "public"."facility_photos"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facility_equipment_checks" ADD CONSTRAINT "facility_equipment_checks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facility_equipment_checks" ADD CONSTRAINT "facility_equipment_checks_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_participants" ADD CONSTRAINT "stock_count_participants_stocktake_id_stocktakes_id_fk" FOREIGN KEY ("stocktake_id") REFERENCES "public"."stocktakes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_participants" ADD CONSTRAINT "stock_count_participants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_participants" ADD CONSTRAINT "stock_count_participants_marked_by_users_id_fk" FOREIGN KEY ("marked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "facility_equipment_checks_user_idx" ON "facility_equipment_checks" USING btree ("user_id","week_date");--> statement-breakpoint
CREATE INDEX "stock_count_participants_user_idx" ON "stock_count_participants" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "facility_photos" ADD CONSTRAINT "facility_photos_kind" CHECK ("facility_photos"."kind" IN ('CLEANING', 'SHELF', 'REVIEW', 'EQUIPMENT'));--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON facility_equipment_items, facility_equipment_checks FROM app;--> statement-breakpoint
-- A check sent again replaces its answers, and someone may be taken off a count's list: DELETE stays.
REVOKE TRUNCATE ON facility_equipment_answers, stock_count_participants FROM app;--> statement-breakpoint
-- The owner's list (2026-12-22), changed on «Төхөөрөмжийн шалгалт».
INSERT INTO "facility_equipment_items" ("name", "sort_order") VALUES
  ('Галын дохиолол', 1),
  ('Гэрэл, цахилгаан', 2),
  ('Камер', 3),
  ('Компьютер', 4),
  ('Принтер', 5),
  ('Хөргөгч', 6),
  ('Хөлдөөгч', 7);
