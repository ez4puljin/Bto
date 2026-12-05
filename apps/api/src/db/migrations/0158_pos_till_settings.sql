CREATE TABLE "pos_till_payment_types" (
	"till_id" bigint NOT NULL,
	"payment_type_id" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_till_payment_types_till_id_payment_type_id_pk" PRIMARY KEY("till_id","payment_type_id")
);
--> statement-breakpoint
ALTER TABLE "pos_tills" ADD COLUMN "handover_money_account_id" bigint;--> statement-breakpoint
ALTER TABLE "pos_tills" ADD COLUMN "return_window_days" smallint;--> statement-breakpoint
ALTER TABLE "pos_tills" ADD COLUMN "supervisor_required" boolean;--> statement-breakpoint
ALTER TABLE "pos_tills" ADD COLUMN "receipt_title" text;--> statement-breakpoint
ALTER TABLE "pos_tills" ADD COLUMN "receipt_footer" text;--> statement-breakpoint
ALTER TABLE "pos_tills" ADD COLUMN "ebarimt_district_code" text;--> statement-breakpoint
ALTER TABLE "pos_tills" ADD COLUMN "ebarimt_classification_code" text;--> statement-breakpoint
ALTER TABLE "pos_till_payment_types" ADD CONSTRAINT "pos_till_payment_types_till_id_pos_tills_id_fk" FOREIGN KEY ("till_id") REFERENCES "public"."pos_tills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_till_payment_types" ADD CONSTRAINT "pos_till_payment_types_payment_type_id_pos_payment_types_id_fk" FOREIGN KEY ("payment_type_id") REFERENCES "public"."pos_payment_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pos_till_payment_types_type_idx" ON "pos_till_payment_types" USING btree ("payment_type_id");--> statement-breakpoint
ALTER TABLE "pos_tills" ADD CONSTRAINT "pos_tills_return_window" CHECK ("pos_tills"."return_window_days" IS NULL OR "pos_tills"."return_window_days" BETWEEN 0 AND 365);--> statement-breakpoint
ALTER TABLE "pos_tills" ADD CONSTRAINT "pos_tills_receipt_title" CHECK ("pos_tills"."receipt_title" IS NULL OR length("pos_tills"."receipt_title") BETWEEN 1 AND 200);--> statement-breakpoint
ALTER TABLE "pos_tills" ADD CONSTRAINT "pos_tills_receipt_footer" CHECK ("pos_tills"."receipt_footer" IS NULL OR length("pos_tills"."receipt_footer") BETWEEN 1 AND 200);--> statement-breakpoint
ALTER TABLE "pos_tills" ADD CONSTRAINT "pos_tills_district_code" CHECK ("pos_tills"."ebarimt_district_code" IS NULL OR "pos_tills"."ebarimt_district_code" ~ '^[0-9]{4}$');--> statement-breakpoint
ALTER TABLE "pos_tills" ADD CONSTRAINT "pos_tills_classification_code" CHECK ("pos_tills"."ebarimt_classification_code" IS NULL OR "pos_tills"."ebarimt_classification_code" ~ '^[0-9]{7}$');