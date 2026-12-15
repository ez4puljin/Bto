-- ADR-0359 #6–#8: deductions by group on the payslip, a count shortage as a payroll source
-- (STOCK_COUNT), and what the pay did not cover carried to the next month (CARRY_OVER).
ALTER TABLE "payroll_source_deductions" DROP CONSTRAINT "payroll_source_deductions_kind";--> statement-breakpoint
ALTER TABLE "payroll_source_deductions" DROP CONSTRAINT "payroll_source_deductions_signed";--> statement-breakpoint
ALTER TABLE "payroll_lines" ADD COLUMN "deductions_expiry" numeric(14, 2) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payroll_lines" ADD COLUMN "deductions_count" numeric(14, 2) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payroll_lines" ADD COLUMN "deductions_other" numeric(14, 2) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payroll_lines" ADD COLUMN "carried" numeric(14, 2) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payroll_source_deductions" ADD COLUMN "carried_group" text;--> statement-breakpoint
ALTER TABLE "payroll_source_deductions" ADD COLUMN "carried_from_id" bigint;--> statement-breakpoint
ALTER TABLE "payroll_source_deductions" ADD COLUMN "carried_by_run_id" bigint;--> statement-breakpoint
ALTER TABLE "payroll_source_deductions" ADD CONSTRAINT "payroll_source_deductions_carried_from_id_payroll_source_deductions_id_fk" FOREIGN KEY ("carried_from_id") REFERENCES "public"."payroll_source_deductions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_source_deductions" ADD CONSTRAINT "payroll_source_deductions_carried_by_run_id_payroll_runs_id_fk" FOREIGN KEY ("carried_by_run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payroll_source_deductions_carried_run_idx" ON "payroll_source_deductions" USING btree ("carried_by_run_id");--> statement-breakpoint
ALTER TABLE "payroll_source_deductions" ADD CONSTRAINT "payroll_source_deductions_carry" CHECK (("payroll_source_deductions"."source_kind" = 'CARRY_OVER') = ("payroll_source_deductions"."carried_group" IS NOT NULL AND "payroll_source_deductions"."carried_by_run_id" IS NOT NULL) AND ("payroll_source_deductions"."carried_group" IS NULL OR "payroll_source_deductions"."carried_group" IN ('EXPIRY', 'STOCK_COUNT', 'OTHER')) AND ("payroll_source_deductions"."carried_from_id" IS NULL OR "payroll_source_deductions"."source_kind" = 'CARRY_OVER'));--> statement-breakpoint
ALTER TABLE "payroll_source_deductions" ADD CONSTRAINT "payroll_source_deductions_kind" CHECK ("payroll_source_deductions"."source_kind" IN ('EXPIRY_SALE', 'EXPIRY_RETURN', 'STOCK_COUNT', 'CARRY_OVER'));--> statement-breakpoint
ALTER TABLE "payroll_source_deductions" ADD CONSTRAINT "payroll_source_deductions_signed" CHECK ("payroll_source_deductions"."amount" <> 'NaN'::numeric AND (("payroll_source_deductions"."source_kind" IN ('EXPIRY_SALE', 'STOCK_COUNT') AND "payroll_source_deductions"."amount" >= 0 AND "payroll_source_deductions"."reverses_id" IS NULL) OR ("payroll_source_deductions"."source_kind" = 'EXPIRY_RETURN' AND "payroll_source_deductions"."amount" <= 0 AND "payroll_source_deductions"."reverses_id" IS NOT NULL) OR ("payroll_source_deductions"."source_kind" = 'CARRY_OVER' AND (("payroll_source_deductions"."amount" > 0 AND "payroll_source_deductions"."reverses_id" IS NULL) OR ("payroll_source_deductions"."amount" < 0 AND "payroll_source_deductions"."reverses_id" IS NOT NULL)))));--> statement-breakpoint
-- The guard of 0129, now with the carry columns immutable and a carry reversal checked like a return.
CREATE OR REPLACE FUNCTION payroll_source_deductions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE original payroll_source_deductions%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF ROW(NEW.id, NEW.source_kind, NEW.source_key, NEW.source_reference, NEW.user_id, NEW.amount, NEW.requested_month, NEW.reverses_id, NEW.created_by, NEW.created_at, NEW.carried_group, NEW.carried_from_id, NEW.carried_by_run_id)
       IS DISTINCT FROM ROW(OLD.id, OLD.source_kind, OLD.source_key, OLD.source_reference, OLD.user_id, OLD.amount, OLD.requested_month, OLD.reverses_id, OLD.created_by, OLD.created_at, OLD.carried_group, OLD.carried_from_id, OLD.carried_by_run_id) THEN
      RAISE EXCEPTION 'payroll source identity and allocation are immutable' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM payroll_source_settlements WHERE deduction_id = OLD.id AND released_at IS NULL) THEN
      RAISE EXCEPTION 'a settled payroll source is immutable' USING ERRCODE = '23514';
    END IF;
    IF NEW.assigned_month IS NOT NULL AND EXISTS (SELECT 1 FROM payroll_runs WHERE month = NEW.assigned_month AND status = 'APPROVED') THEN
      RAISE EXCEPTION 'an approved payroll month cannot receive a source assignment' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.reverses_id IS NOT NULL THEN
    SELECT * INTO original FROM payroll_source_deductions WHERE id = NEW.reverses_id FOR UPDATE;
    IF NOT FOUND OR original.user_id <> NEW.user_id
       OR NOT ((NEW.source_kind = 'EXPIRY_RETURN' AND original.source_kind = 'EXPIRY_SALE')
            OR (NEW.source_kind = 'CARRY_OVER' AND original.source_kind = 'CARRY_OVER' AND original.reverses_id IS NULL
                AND original.carried_group = NEW.carried_group AND original.carried_by_run_id = NEW.carried_by_run_id)) THEN
      RAISE EXCEPTION 'a return must reverse its original employee allocation' USING ERRCODE = '23514';
    END IF;
    IF original.amount + COALESCE((SELECT sum(amount) FROM payroll_source_deductions WHERE reverses_id = original.id), 0) + NEW.amount < 0 THEN
      RAISE EXCEPTION 'a source allocation cannot be over-reversed' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
