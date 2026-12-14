-- ADR-0343 addendum (owner 2026-12-14): «Касс камер хяналт»'s daily quota and the high-amount
-- boundary are set by the admin on «Посын тохиргоо». Only adds columns with defaults (ADR-0298).
ALTER TABLE "pos_settings" ADD COLUMN "sale_review_high_from" numeric(14, 2) DEFAULT 100000 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos_settings" ADD COLUMN "sale_review_high_daily" smallint DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos_settings" ADD COLUMN "sale_review_low_daily" smallint DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos_settings" ADD CONSTRAINT "pos_settings_sale_review" CHECK ("pos_settings"."sale_review_high_from" > 0 AND "pos_settings"."sale_review_high_from" = trunc("pos_settings"."sale_review_high_from") AND "pos_settings"."sale_review_high_daily" BETWEEN 0 AND 500 AND "pos_settings"."sale_review_low_daily" BETWEEN 0 AND 500);