-- ADR-0343 (owner 2026-12-12): «Касс камер хяналт» — the camera operator's check of a till's sale against the
-- cameras, once per sale, never changed. Adds only (ADR-0298).
CREATE TABLE "pos_sale_reviews" (
	"sale_id" bigint PRIMARY KEY NOT NULL,
	"reviewed_by" bigint NOT NULL,
	"reviewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"outcome" text NOT NULL,
	"note" text NOT NULL,
	CONSTRAINT "pos_sale_reviews_outcome" CHECK ("pos_sale_reviews"."outcome" IN ('ISSUE', 'OK')),
	CONSTRAINT "pos_sale_reviews_note" CHECK (length(btrim("pos_sale_reviews"."note")) BETWEEN 1 AND 500)
);
--> statement-breakpoint
ALTER TABLE "pos_sale_reviews" ADD CONSTRAINT "pos_sale_reviews_sale_id_pos_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "public"."pos_sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_sale_reviews" ADD CONSTRAINT "pos_sale_reviews_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pos_sale_reviews_reviewed_idx" ON "pos_sale_reviews" USING btree ("reviewed_at");--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "pos_sale_reviews" FROM app;
