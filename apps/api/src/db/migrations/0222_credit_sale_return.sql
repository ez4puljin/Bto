-- ADR-0364: «Супермаркетын буцаалт» of a sale sold wholly on credit. Mode CREDIT takes the returned
-- goods' money off the customer's debt with a credit note; no money moves and no goods are given.
ALTER TABLE "pos_office_returns" DROP CONSTRAINT "pos_office_returns_mode";--> statement-breakpoint
ALTER TABLE "pos_office_returns" ADD COLUMN "credit_note_id" bigint;--> statement-breakpoint
ALTER TABLE "pos_office_returns" ADD COLUMN "credit_note_number" text;--> statement-breakpoint
ALTER TABLE "pos_office_returns" ADD CONSTRAINT "pos_office_returns_mode" CHECK ("pos_office_returns"."mode" IN ('CASH', 'EXCHANGE', 'CREDIT'));--> statement-breakpoint
ALTER TABLE "pos_office_returns" ADD CONSTRAINT "pos_office_returns_credit" CHECK (("pos_office_returns"."credit_note_id" IS NULL) = ("pos_office_returns"."credit_note_number" IS NULL) AND ("pos_office_returns"."credit_note_id" IS NULL OR "pos_office_returns"."mode" = 'CREDIT') AND ("pos_office_returns"."mode" <> 'CREDIT' OR ("pos_office_returns"."money_account_id" IS NULL AND "pos_office_returns"."payment_id" IS NULL AND "pos_office_returns"."journal_entry_id" IS NULL)));
