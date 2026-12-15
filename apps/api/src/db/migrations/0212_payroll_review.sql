-- ADR-0359 #10: a month is sent for review (REVIEW) before the accountant approves it; who sent it
-- and when are kept until an edit returns it to DRAFT.
ALTER TABLE "payroll_runs" DROP CONSTRAINT "payroll_runs_status";--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD COLUMN "submitted_by" bigint;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD COLUMN "submitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_submitted" CHECK (("payroll_runs"."status" <> 'REVIEW' OR "payroll_runs"."submitted_at" IS NOT NULL) AND ("payroll_runs"."submitted_at" IS NULL) = ("payroll_runs"."submitted_by" IS NULL));--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_status" CHECK ("payroll_runs"."status" IN ('DRAFT', 'REVIEW', 'APPROVED'));--> statement-breakpoint
-- The settlement guard of 0129: approval now settles a run that is under REVIEW (or a DRAFT).
CREATE OR REPLACE FUNCTION payroll_source_settlements_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE source payroll_source_deductions%ROWTYPE;
DECLARE run payroll_runs%ROWTYPE;
BEGIN
  SELECT * INTO run FROM payroll_runs WHERE id = NEW.run_id;
  IF run.status IS NULL OR run.status NOT IN ('DRAFT', 'REVIEW') THEN
    RAISE EXCEPTION 'payroll source settlement requires a draft run' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF ROW(NEW.id, NEW.deduction_id, NEW.run_id, NEW.amount, NEW.created_by, NEW.created_at)
       IS DISTINCT FROM ROW(OLD.id, OLD.deduction_id, OLD.run_id, OLD.amount, OLD.created_by, OLD.created_at)
       OR OLD.released_at IS NOT NULL OR NEW.released_at IS NULL THEN
      RAISE EXCEPTION 'payroll settlement history is immutable except one authorized release' USING ERRCODE = '23514';
    END IF;
  ELSE
    SELECT * INTO source FROM payroll_source_deductions WHERE id = NEW.deduction_id;
    IF NOT FOUND OR NEW.released_at IS NOT NULL OR NEW.released_by IS NOT NULL
       OR source.assigned_month IS DISTINCT FROM run.month OR NEW.amount IS DISTINCT FROM source.amount
       OR NOT EXISTS (SELECT 1 FROM payroll_lines WHERE run_id = run.id AND user_id = source.user_id) THEN
      RAISE EXCEPTION 'payroll settlement must match its source and eligible line' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
