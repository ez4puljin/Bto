-- ADR-0355 (owner 2026-12-14): freight classes of products with a transport cost per tonne. Adds only.
CREATE TABLE "freight_classes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "freight_classes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"cost_per_tonne" numeric(14, 2) DEFAULT 0 NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "freight_classes_name_key_key" UNIQUE("name_key"),
	CONSTRAINT "freight_classes_name" CHECK (length("freight_classes"."name") BETWEEN 1 AND 60),
	CONSTRAINT "freight_classes_cost" CHECK ("freight_classes"."cost_per_tonne" >= 0)
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "freight_class_id" bigint;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_freight_class_id_freight_classes_id_fk" FOREIGN KEY ("freight_class_id") REFERENCES "public"."freight_classes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "products_freight_class_idx" ON "products" USING btree ("freight_class_id");--> statement-breakpoint
-- The owner's six classes; the cost per tonne is filled in later on «Бараа → Ачааны ангилал».
INSERT INTO "freight_classes" ("name", "name_key", "position") VALUES
	('Хүнд', 'хүнд', 1),
	('Хөнгөн', 'хөнгөн', 2),
	('Цул', 'цул', 3),
	('Чипс, Сумо', 'чипс сумо', 4),
	('Бэлэн хоол', 'бэлэн хоол', 5),
	('Грийн', 'грийн', 6);
