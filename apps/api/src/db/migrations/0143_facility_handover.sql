-- The sellers' evening shelf photos and the floor organiser's 16:00 handover review (ADR-0273):
-- a photo now has a kind (CLEANING, SHELF, REVIEW); the review rates a seller on the owner's
-- criteria, one review per seller and day.

CREATE TABLE "facility_review_criteria" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "facility_review_criteria_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "facility_review_criteria_name" CHECK (length(btrim("facility_review_criteria"."name")) BETWEEN 1 AND 60)
);
--> statement-breakpoint
CREATE TABLE "facility_shift_review_scores" (
	"review_id" bigint NOT NULL,
	"criterion_id" bigint NOT NULL,
	"rating" text NOT NULL,
	CONSTRAINT "facility_shift_review_scores_review_id_criterion_id_pk" PRIMARY KEY("review_id","criterion_id"),
	CONSTRAINT "facility_shift_review_scores_rating" CHECK ("facility_shift_review_scores"."rating" IN ('GOOD', 'FAIR', 'POOR'))
);
--> statement-breakpoint
CREATE TABLE "facility_shift_reviews" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "facility_shift_reviews_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"review_date" date NOT NULL,
	"seller_id" bigint NOT NULL,
	"note" text,
	"reviewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_by" bigint NOT NULL,
	CONSTRAINT "facility_shift_reviews_day" UNIQUE("review_date","seller_id"),
	CONSTRAINT "facility_shift_reviews_note" CHECK ("facility_shift_reviews"."note" IS NULL OR length("facility_shift_reviews"."note") <= 300)
);
--> statement-breakpoint
ALTER TABLE "facility_photos" ALTER COLUMN "task_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "facility_photos" ADD COLUMN "kind" text DEFAULT 'CLEANING' NOT NULL;--> statement-breakpoint
ALTER TABLE "facility_photos" ADD COLUMN "review_id" bigint;--> statement-breakpoint
ALTER TABLE "facility_shift_review_scores" ADD CONSTRAINT "facility_shift_review_scores_review_id_facility_shift_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."facility_shift_reviews"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facility_shift_review_scores" ADD CONSTRAINT "facility_shift_review_scores_criterion_id_facility_review_criteria_id_fk" FOREIGN KEY ("criterion_id") REFERENCES "public"."facility_review_criteria"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facility_shift_reviews" ADD CONSTRAINT "facility_shift_reviews_seller_id_users_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facility_shift_reviews" ADD CONSTRAINT "facility_shift_reviews_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "facility_shift_reviews_seller_idx" ON "facility_shift_reviews" USING btree ("seller_id","review_date");--> statement-breakpoint
ALTER TABLE "facility_photos" ADD CONSTRAINT "facility_photos_review_id_facility_shift_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."facility_shift_reviews"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "facility_photos_review_idx" ON "facility_photos" USING btree ("review_id");--> statement-breakpoint
ALTER TABLE "facility_photos" ADD CONSTRAINT "facility_photos_kind" CHECK ("facility_photos"."kind" IN ('CLEANING', 'SHELF', 'REVIEW'));--> statement-breakpoint
ALTER TABLE "facility_photos" ADD CONSTRAINT "facility_photos_task" CHECK (("facility_photos"."kind" = 'CLEANING') = ("facility_photos"."task_id" IS NOT NULL) AND ("facility_photos"."kind" = 'REVIEW' OR "facility_photos"."review_id" IS NULL));;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON "facility_review_criteria", "facility_shift_reviews" FROM app;
--> statement-breakpoint
-- A score is replaced when the same day's review is saved again: the app deletes and writes the
-- review's scores in one transaction, so DELETE stays granted on this table alone.
REVOKE TRUNCATE ON "facility_shift_review_scores" FROM app;
--> statement-breakpoint
-- The owner's list (2026-12-02): «… гэх мэт зүйлс дээр үнэлгээ өгдөг», changed in the settings.
INSERT INTO "facility_review_criteria" ("name", "sort_order") VALUES
  ('Барааны өрөлт', 1),
  ('Барааны дүүргэлт', 2),
  ('Зөв захиалга хийсэн эсэх', 3),
  ('Нөөц', 4),
  ('Харилцаа хандлага', 5),
  ('Хувцаслалт', 6),
  ('Үнийн шошго бүрэн зөв', 7),
  ('Тасгийн цэвэр цэмцгэр байдал', 8);
