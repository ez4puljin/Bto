-- ADR-0432: a received transfer is edited in place. A correction names no pushes of its own any more,
-- and the ledger takes the difference under the transfer's own line, a pair of legs an edit.
ALTER TABLE "sales_transfer_corrections" DROP CONSTRAINT "sales_transfer_corrections_moves";--> statement-breakpoint
-- NOT VALID: the existing rows are not read again, so the ledger is not held while the store works.
ALTER TABLE "stock_ledger" DROP CONSTRAINT "stock_ledger_leg";--> statement-breakpoint
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_leg" CHECK (CASE
    -- 7 and on: TRANSFER_EDIT_LEGS, out on the odd leg and in on the even one after it.
    WHEN "movement_type" = 'TRANSFER_OUT' THEN "leg" BETWEEN 1 AND 205 AND "leg" % 2 = 1
    WHEN "movement_type" = 'TRANSFER_IN' THEN "leg" BETWEEN 2 AND 206 AND "leg" % 2 = 0
    WHEN "movement_type" IN ('PUTAWAY_IN', 'BIN_MOVE_IN', 'PICK_IN', 'DISPATCH_IN') THEN "leg" = 2
    -- A receipt line's goods go out again from each shelf they lie on (ADR-0336).
    WHEN "movement_type" = 'RECEIPT_REVERSAL' THEN "leg" BETWEEN 1 AND 9
    ELSE "leg" = 1 END) NOT VALID;
