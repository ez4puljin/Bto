ALTER TABLE "goods_issues" ADD COLUMN "account_code" text;--> statement-breakpoint
ALTER TABLE "goods_issues" ADD CONSTRAINT "goods_issues_account_code" CHECK ("goods_issues"."account_code" IS NULL OR length("goods_issues"."account_code") BETWEEN 1 AND 20);
-- ADR-0327: the account a goods issue books to, chosen on the issue; null keeps the expense type's.
