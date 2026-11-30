-- ADR-0265: the company name written on every marketing picture.
ALTER TABLE "marketing_image_settings" ADD COLUMN "brand_name" text;--> statement-breakpoint
ALTER TABLE "marketing_image_settings" ADD CONSTRAINT "marketing_image_settings_brand" CHECK ("marketing_image_settings"."brand_name" IS NULL OR length(btrim("marketing_image_settings"."brand_name")) BETWEEN 1 AND 80);--> statement-breakpoint
-- Hand-written: this installation's store (CLAUDE.md, ADR-0084); the settings card changes it.
UPDATE "marketing_image_settings" SET "brand_name" = 'Оргил бөөний төв' WHERE "id" = 1 AND "brand_name" IS NULL;
