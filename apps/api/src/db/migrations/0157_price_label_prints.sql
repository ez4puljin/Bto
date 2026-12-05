CREATE TABLE "price_label_prints" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "price_label_prints_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"product_id" bigint NOT NULL,
	"till_id" bigint NOT NULL,
	"job_id" bigint,
	"price" numeric(14, 2) NOT NULL,
	"copies" integer NOT NULL,
	"printed_by" bigint NOT NULL,
	"printed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_label_prints_copies" CHECK ("price_label_prints"."copies" BETWEEN 1 AND 20),
	CONSTRAINT "price_label_prints_price" CHECK ("price_label_prints"."price" >= 0 AND "price_label_prints"."price" < 'Infinity'::numeric)
);
--> statement-breakpoint
ALTER TABLE "price_label_prints" ADD CONSTRAINT "price_label_prints_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_label_prints" ADD CONSTRAINT "price_label_prints_till_id_pos_tills_id_fk" FOREIGN KEY ("till_id") REFERENCES "public"."pos_tills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_label_prints" ADD CONSTRAINT "price_label_prints_job_id_print_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."print_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_label_prints" ADD CONSTRAINT "price_label_prints_printed_by_users_id_fk" FOREIGN KEY ("printed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "price_label_prints_product_idx" ON "price_label_prints" USING btree ("product_id","printed_at");--> statement-breakpoint
-- A label print is a fact (ADR-0288 #2): app adds rows and reads them, nothing else.
REVOKE UPDATE, DELETE, TRUNCATE ON "price_label_prints" FROM app;
