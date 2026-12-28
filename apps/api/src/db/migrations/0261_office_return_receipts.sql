-- ADR-0417: a till's sale of every kind is returned at the office, and its VAT receipt is corrected
-- by itself. Only adds (ADR-0298): the return's split (debt, points, the card's changes) and the
-- receipt that corrects the sale's, and on that receipt the ДДТД it replaces. The two checks are
-- made wider: every row that stands passes them.
ALTER TABLE "pos_office_returns" DROP CONSTRAINT "pos_office_returns_receipt_state";--> statement-breakpoint
ALTER TABLE "pos_office_returns" DROP CONSTRAINT "pos_office_returns_credit";--> statement-breakpoint
ALTER TABLE "ebarimt_receipts" ADD COLUMN "inactive_id" text;--> statement-breakpoint
ALTER TABLE "pos_office_returns" ADD COLUMN "credit_total" numeric(14, 2) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos_office_returns" ADD COLUMN "points_total" numeric(14, 2) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos_office_returns" ADD COLUMN "points_clawback" numeric(14, 2) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos_office_returns" ADD COLUMN "spend_back" numeric(14, 2) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pos_office_returns" ADD COLUMN "receipt_id" bigint;--> statement-breakpoint
CREATE INDEX "pos_office_returns_receipt_idx" ON "pos_office_returns" USING btree ("id") WHERE "pos_office_returns"."receipt_state" IN ('QUEUED', 'REQUESTED');--> statement-breakpoint
ALTER TABLE "ebarimt_receipts" ADD CONSTRAINT "ebarimt_receipts_inactive_id" CHECK ("ebarimt_receipts"."inactive_id" IS NULL OR "ebarimt_receipts"."inactive_id" ~ '^[0-9]{20,40}$');--> statement-breakpoint
ALTER TABLE "pos_office_returns" ADD CONSTRAINT "pos_office_returns_split" CHECK ("pos_office_returns"."credit_total" >= 0 AND "pos_office_returns"."points_total" >= 0 AND "pos_office_returns"."points_clawback" >= 0 AND "pos_office_returns"."spend_back" >= 0 AND "pos_office_returns"."credit_total" + "pos_office_returns"."points_total" <= "pos_office_returns"."returned_total" AND "pos_office_returns"."points_total" = trunc("pos_office_returns"."points_total") AND "pos_office_returns"."points_clawback" = trunc("pos_office_returns"."points_clawback") AND ("pos_office_returns"."mode" = 'CASH' OR ("pos_office_returns"."credit_total" = 0 AND "pos_office_returns"."points_total" = 0 AND "pos_office_returns"."points_clawback" = 0 AND "pos_office_returns"."spend_back" = 0)));--> statement-breakpoint
ALTER TABLE "pos_office_returns" ADD CONSTRAINT "pos_office_returns_receipt_state" CHECK ("pos_office_returns"."receipt_state" IN ('NONE', 'PENDING', 'DONE', 'ERROR', 'QUEUED', 'REQUESTED'));--> statement-breakpoint
ALTER TABLE "pos_office_returns" ADD CONSTRAINT "pos_office_returns_credit" CHECK (("pos_office_returns"."credit_note_id" IS NULL) = ("pos_office_returns"."credit_note_number" IS NULL) AND ("pos_office_returns"."credit_note_id" IS NULL OR "pos_office_returns"."mode" = 'CREDIT' OR ("pos_office_returns"."mode" = 'CASH' AND "pos_office_returns"."credit_total" > 0)) AND ("pos_office_returns"."mode" <> 'CREDIT' OR ("pos_office_returns"."money_account_id" IS NULL AND "pos_office_returns"."payment_id" IS NULL AND "pos_office_returns"."journal_entry_id" IS NULL)));
