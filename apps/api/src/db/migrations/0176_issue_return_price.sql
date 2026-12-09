-- A supplier return's price per line (owner 2026-12-08): the supplier credits it, it starts from the supplier's
-- last receipt price. Adds only (ADR-0298).
ALTER TABLE "goods_issue_lines" ADD COLUMN "return_unit_price" numeric(14, 2);--> statement-breakpoint
ALTER TABLE "goods_issue_lines" ADD COLUMN "return_amount" numeric(14, 2);--> statement-breakpoint
ALTER TABLE "goods_issue_lines" ADD CONSTRAINT "goods_issue_lines_return" CHECK (("goods_issue_lines"."return_unit_price" IS NULL) = ("goods_issue_lines"."return_amount" IS NULL)
        AND ("goods_issue_lines"."return_unit_price" IS NULL OR ("goods_issue_lines"."return_unit_price" >= 0 AND "goods_issue_lines"."return_amount" >= 0)));