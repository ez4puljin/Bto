CREATE TABLE "erkhet_last_receipt_prices" (
	"product_id" bigint PRIMARY KEY NOT NULL,
	"erkhet_code" text NOT NULL,
	"unit_price" numeric(14, 4) NOT NULL,
	"receipt_date" date NOT NULL,
	"doc_number" text NOT NULL,
	"partner_code" text,
	"partner_name" text,
	"location_code" text,
	"location_name" text,
	"source" text NOT NULL,
	"loaded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "erkhet_last_receipt_prices_price" CHECK ("erkhet_last_receipt_prices"."unit_price" > 0 AND "erkhet_last_receipt_prices"."unit_price" <> 'NaN'::numeric AND "erkhet_last_receipt_prices"."unit_price" < 'Infinity'::numeric)
);
--> statement-breakpoint
ALTER TABLE "erkhet_last_receipt_prices" ADD CONSTRAINT "erkhet_last_receipt_prices_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint

-- ADR-0353: a reference price only. The api reads it; only the loader (tools/erkhet-last-receipts,
-- as migrator, the owner) writes it.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON "erkhet_last_receipt_prices" FROM app;
