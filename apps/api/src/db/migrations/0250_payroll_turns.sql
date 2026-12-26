-- ADR-0402: a turn's pay. A payroll run is a month's (everybody) or a TURN's (one person, the days from
-- one handover stocktake to the next). Only adds columns; the month's unique index becomes partial,
-- because several turns end in one month. By hand: this comment, and everything after the marker below.
DROP INDEX "payroll_runs_month_key";--> statement-breakpoint
ALTER TABLE "payroll_advances" ADD COLUMN "settled_run_id" bigint;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD COLUMN "kind" text DEFAULT 'MONTH' NOT NULL;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD COLUMN "turn_user_id" bigint;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD COLUMN "turn_from" date;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD COLUMN "turn_to" date;--> statement-breakpoint
ALTER TABLE "payroll_advances" ADD CONSTRAINT "payroll_advances_settled_run_id_payroll_runs_id_fk" FOREIGN KEY ("settled_run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_turn_user_id_users_id_fk" FOREIGN KEY ("turn_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payroll_advances_settled_run_idx" ON "payroll_advances" USING btree ("settled_run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_runs_month_once" ON "payroll_runs" USING btree ("month") WHERE "payroll_runs"."kind" = 'MONTH';--> statement-breakpoint
CREATE INDEX "payroll_runs_turn_user_idx" ON "payroll_runs" USING btree ("turn_user_id","turn_to");--> statement-breakpoint
ALTER TABLE "payroll_advances" ADD CONSTRAINT "payroll_advances_settled" CHECK ("payroll_advances"."settled_run_id" IS NULL OR "payroll_advances"."voided_at" IS NULL);--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_kind" CHECK ("payroll_runs"."kind" IN ('MONTH', 'TURN'));--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_turn" CHECK (("payroll_runs"."kind" = 'TURN') = ("payroll_runs"."turn_user_id" IS NOT NULL) AND ("payroll_runs"."kind" = 'TURN') = ("payroll_runs"."turn_from" IS NOT NULL) AND ("payroll_runs"."kind" = 'TURN') = ("payroll_runs"."turn_to" IS NOT NULL) AND ("payroll_runs"."kind" <> 'TURN' OR ("payroll_runs"."turn_from" <= "payroll_runs"."turn_to" AND "payroll_runs"."month" = to_char("payroll_runs"."turn_to"::timestamp, 'YYYY-MM'))));--> statement-breakpoint
-- By hand. A person's turns never overlap (btree_gist: 0000).
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_turn_overlap"
  EXCLUDE USING gist ("turn_user_id" WITH =, daterange("turn_from", "turn_to", '[]') WITH &&)
  WHERE ("kind" = 'TURN');--> statement-breakpoint
-- A turn opened by mistake is deleted while nobody ever approved it; a month's run never is (0119).
GRANT DELETE ON "payroll_runs" TO app;--> statement-breakpoint
CREATE FUNCTION "payroll_run_keep"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."kind" <> 'TURN' OR OLD."status" = 'APPROVED' OR OLD."reopened_at" IS NOT NULL THEN
    RAISE EXCEPTION 'payroll run % is kept: only a turn never approved is deleted', OLD."id" USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "payroll_runs_keep" BEFORE DELETE ON "payroll_runs"
  FOR EACH ROW EXECUTE FUNCTION "payroll_run_keep"();--> statement-breakpoint
-- The guard of 0211: only a MONTH's approved run closes its month to a source; a turn ending in it does not.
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
    IF NEW.assigned_month IS NOT NULL AND EXISTS (SELECT 1 FROM payroll_runs WHERE kind = 'MONTH' AND month = NEW.assigned_month AND status = 'APPROVED') THEN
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
$$;--> statement-breakpoint
-- The guard of 0212: a turn settles the sources due by the month it is paid in, its own or a later one.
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
       OR source.assigned_month IS NULL
       OR (run.kind = 'MONTH' AND source.assigned_month <> run.month)
       OR (run.kind = 'TURN' AND source.assigned_month > greatest(run.month, to_char(now() AT TIME ZONE 'Asia/Ulaanbaatar', 'YYYY-MM')))
       OR NEW.amount IS DISTINCT FROM source.amount
       OR NOT EXISTS (SELECT 1 FROM payroll_lines WHERE run_id = run.id AND user_id = source.user_id) THEN
      RAISE EXCEPTION 'payroll settlement must match its source and eligible line' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
