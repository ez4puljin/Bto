-- ADR-0400: a position whose holders are on no month's payroll run (the liquor till's cashiers settle
-- when they hand over). Only adds; every position stays on the run until HR unticks it. Hand-added:
-- this comment.
ALTER TABLE "payroll_position_kpis" ADD COLUMN "monthly_run" boolean DEFAULT true NOT NULL;
