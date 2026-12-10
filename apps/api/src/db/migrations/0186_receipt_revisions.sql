CREATE TABLE "goods_receipt_revisions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "goods_receipt_revisions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"receipt_id" bigint NOT NULL,
	"revision" integer NOT NULL,
	"changes" jsonb NOT NULL,
	"reason" text,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "goods_receipt_revisions_key" UNIQUE("receipt_id","revision")
);
--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD COLUMN "superseded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD COLUMN "superseded_by" bigint;--> statement-breakpoint
ALTER TABLE "goods_receipt_revisions" ADD CONSTRAINT "goods_receipt_revisions_receipt_id_goods_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."goods_receipts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipt_revisions" ADD CONSTRAINT "goods_receipt_revisions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_superseded_by_users_id_fk" FOREIGN KEY ("superseded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- ADR-0336: the edit history of a posted receipt is written once and never changed.
REVOKE UPDATE, DELETE, TRUNCATE ON "goods_receipt_revisions" FROM app;--> statement-breakpoint
-- The ledger takes a posted receipt's edit: the replaced line goes out again (0006 is hand-written).
-- NOT VALID: the existing rows are not read again, so the ledger is not held while the store works.
ALTER TABLE "stock_ledger" DROP CONSTRAINT "stock_ledger_movement_type";--> statement-breakpoint
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_movement_type" CHECK ("movement_type" IN ('RECEIPT',
  'RECEIPT_REVERSAL', 'PUTAWAY_OUT', 'PUTAWAY_IN', 'BIN_MOVE_OUT', 'BIN_MOVE_IN', 'PICK_OUT', 'PICK_IN',
  'DISPATCH_OUT', 'DISPATCH_IN', 'DELIVERY_ISSUE', 'POS_SALE', 'GOODS_ISSUE', 'GOODS_ISSUE_REVERSAL',
  'TRANSFER_OUT', 'TRANSFER_IN', 'RETURN_IN', 'ADJUSTMENT', 'COUNT_CORRECTION', 'CONVERSION_OUT',
  'CONVERSION_IN')) NOT VALID;--> statement-breakpoint
ALTER TABLE "stock_ledger" DROP CONSTRAINT "stock_ledger_sign";--> statement-breakpoint
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_sign" CHECK (CASE
  WHEN "movement_type" IN ('RECEIPT', 'PUTAWAY_IN', 'BIN_MOVE_IN', 'PICK_IN', 'DISPATCH_IN', 'TRANSFER_IN',
    'RETURN_IN', 'GOODS_ISSUE_REVERSAL', 'CONVERSION_IN') THEN "qty_base" > 0
  WHEN "movement_type" IN ('PUTAWAY_OUT', 'BIN_MOVE_OUT', 'PICK_OUT', 'DISPATCH_OUT', 'DELIVERY_ISSUE',
    'POS_SALE', 'GOODS_ISSUE', 'TRANSFER_OUT', 'CONVERSION_OUT', 'RECEIPT_REVERSAL') THEN "qty_base" < 0
  ELSE true END) NOT VALID;
--> statement-breakpoint
ALTER TABLE "stock_ledger" DROP CONSTRAINT "stock_ledger_leg";--> statement-breakpoint
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_leg" CHECK (CASE
    WHEN "movement_type" = 'TRANSFER_OUT' THEN "leg" IN (1, 3, 5)
    WHEN "movement_type" = 'TRANSFER_IN' THEN "leg" IN (2, 4, 6)
    WHEN "movement_type" IN ('PUTAWAY_IN', 'BIN_MOVE_IN', 'PICK_IN', 'DISPATCH_IN') THEN "leg" = 2
    -- A receipt line's goods go out again from each shelf they lie on (ADR-0336).
    WHEN "movement_type" = 'RECEIPT_REVERSAL' THEN "leg" BETWEEN 1 AND 9
    ELSE "leg" = 1 END) NOT VALID;
