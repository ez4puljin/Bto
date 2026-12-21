-- ADR-0378: a position's pay definition (base salary + KPI items), what a payslip's KPI item keeps of it
-- (threshold, evaluator, frequency, rule) and the employee's direct manager. Only adds; hand-added: the REVOKE.
CREATE TABLE "payroll_position_kpis" (
	"position_id" bigint PRIMARY KEY NOT NULL,
	"base_salary" numeric(14, 2) DEFAULT 0 NOT NULL,
	"items" jsonb NOT NULL,
	"updated_by" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_position_kpis_salary" CHECK ("payroll_position_kpis"."base_salary" >= 0),
	CONSTRAINT "payroll_position_kpis_items_array" CHECK (jsonb_typeof("payroll_position_kpis"."items") = 'array')
);
--> statement-breakpoint
ALTER TABLE "hr_employees" ADD COLUMN "manager_user_id" bigint;--> statement-breakpoint
ALTER TABLE "payroll_line_items" ADD COLUMN "threshold_percent" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "payroll_line_items" ADD COLUMN "evaluator_kind" text;--> statement-breakpoint
ALTER TABLE "payroll_line_items" ADD COLUMN "evaluator_user_id" bigint;--> statement-breakpoint
ALTER TABLE "payroll_line_items" ADD COLUMN "frequency" text DEFAULT 'MONTHLY' NOT NULL;--> statement-breakpoint
ALTER TABLE "payroll_line_items" ADD COLUMN "rule" text DEFAULT 'SCORE' NOT NULL;--> statement-breakpoint
ALTER TABLE "payroll_position_kpis" ADD CONSTRAINT "payroll_position_kpis_position_id_hr_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."hr_positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_position_kpis" ADD CONSTRAINT "payroll_position_kpis_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_employees" ADD CONSTRAINT "hr_employees_manager_user_id_users_id_fk" FOREIGN KEY ("manager_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_line_items" ADD CONSTRAINT "payroll_line_items_evaluator_user_id_users_id_fk" FOREIGN KEY ("evaluator_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_employees" ADD CONSTRAINT "hr_employees_manager_not_self" CHECK ("hr_employees"."manager_user_id" IS NULL OR "hr_employees"."manager_user_id" <> "hr_employees"."user_id");--> statement-breakpoint
ALTER TABLE "payroll_line_items" ADD CONSTRAINT "payroll_line_items_threshold" CHECK ("payroll_line_items"."threshold_percent" IS NULL OR "payroll_line_items"."threshold_percent" BETWEEN 0 AND 100);--> statement-breakpoint
ALTER TABLE "payroll_line_items" ADD CONSTRAINT "payroll_line_items_evaluator" CHECK ("payroll_line_items"."evaluator_kind" IS NULL OR "payroll_line_items"."evaluator_kind" IN ('MANAGER', 'USER', 'AUTO'));--> statement-breakpoint
ALTER TABLE "payroll_line_items" ADD CONSTRAINT "payroll_line_items_frequency" CHECK ("payroll_line_items"."frequency" IN ('MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY'));--> statement-breakpoint
ALTER TABLE "payroll_line_items" ADD CONSTRAINT "payroll_line_items_rule" CHECK ("payroll_line_items"."rule" IN ('SCORE'));--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON payroll_position_kpis FROM app;
