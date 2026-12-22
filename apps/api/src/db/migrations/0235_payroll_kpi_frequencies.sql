-- Payroll: a KPI item may be scored daily, weekly or every two weeks (ADR-0378 #2). Only widens the
-- list a payslip item's frequency is checked against; written by hand (the generator has no ALTER for a check).
ALTER TABLE "payroll_line_items" DROP CONSTRAINT "payroll_line_items_frequency";--> statement-breakpoint
ALTER TABLE "payroll_line_items" ADD CONSTRAINT "payroll_line_items_frequency" CHECK ("payroll_line_items"."frequency" IN ('DAILY', 'WEEKLY', 'BIWEEKLY', 'MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY'));
