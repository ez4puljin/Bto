-- ADR-0374: a receipt's NOTE discount may be reckoned on the lines before the chosen products'
-- discounts (a supplier's «Нийт урамшуулал 10%» on the gross); additive, existing rows stay false.
ALTER TABLE "goods_receipt_discounts" ADD COLUMN "on_gross" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "goods_receipt_discounts" ADD CONSTRAINT "goods_receipt_discounts_on_gross" CHECK ("goods_receipt_discounts"."kind" = 'NOTE' OR NOT "goods_receipt_discounts"."on_gross");