-- ADR-0369: a count's difference borne by several employees by percent. The shares are written at
-- approval; the count keeps the month whose pay takes them and the shortage and surplus at the selling price.
CREATE TABLE "stock_count_shares" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "stock_count_shares_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"stocktake_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"user_name" text NOT NULL,
	"percent" numeric(5, 2) NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_count_shares_key" UNIQUE("stocktake_id","user_id"),
	CONSTRAINT "stock_count_shares_values" CHECK ("stock_count_shares"."percent" > 0 AND "stock_count_shares"."percent" <= 100 AND "stock_count_shares"."amount" >= 0
        AND "stock_count_shares"."amount" = round("stock_count_shares"."amount") AND length("stock_count_shares"."user_name") BETWEEN 1 AND 200)
);
--> statement-breakpoint
ALTER TABLE "stocktakes" ADD COLUMN "share_month" text;--> statement-breakpoint
ALTER TABLE "stocktakes" ADD COLUMN "share_shortage" numeric(14, 2);--> statement-breakpoint
ALTER TABLE "stocktakes" ADD COLUMN "share_surplus" numeric(14, 2);--> statement-breakpoint
ALTER TABLE "stock_count_shares" ADD CONSTRAINT "stock_count_shares_stocktake_id_stocktakes_id_fk" FOREIGN KEY ("stocktake_id") REFERENCES "public"."stocktakes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_shares" ADD CONSTRAINT "stock_count_shares_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stocktakes" ADD CONSTRAINT "stocktakes_share" CHECK (("stocktakes"."share_month" IS NULL) = ("stocktakes"."share_shortage" IS NULL)
        AND ("stocktakes"."share_month" IS NULL) = ("stocktakes"."share_surplus" IS NULL)
        AND ("stocktakes"."share_month" IS NULL OR "stocktakes"."share_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
        AND ("stocktakes"."share_shortage" IS NULL OR "stocktakes"."share_shortage" >= 0)
        AND ("stocktakes"."share_surplus" IS NULL OR "stocktakes"."share_surplus" >= 0));