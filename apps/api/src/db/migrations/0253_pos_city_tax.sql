CREATE TABLE "pos_sale_line_city_tax" (
	"sale_line_id" bigint PRIMARY KEY NOT NULL,
	"rate_pct" numeric(5, 2) NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	CONSTRAINT "pos_sale_line_city_tax_rate" CHECK ("pos_sale_line_city_tax"."rate_pct" > 0),
	CONSTRAINT "pos_sale_line_city_tax_amount" CHECK ("pos_sale_line_city_tax"."amount" >= 0)
);
--> statement-breakpoint
ALTER TABLE "pos_sale_line_city_tax" ADD CONSTRAINT "pos_sale_line_city_tax_sale_line_id_pos_sale_lines_id_fk" FOREIGN KEY ("sale_line_id") REFERENCES "public"."pos_sale_lines"("id") ON DELETE cascade ON UPDATE no action;