-- ADR-0359 #1, #3: the employee's own salary (base + KPI amount, dated by month) and the salary
-- account. drizzle-kit; added by hand: the copy of today's salaries, the history guard and the
-- REVOKE. Nothing existing is changed: positions' rates, personal overrides and approved runs stay.
CREATE TABLE "payroll_salaries" (
	"user_id" bigint NOT NULL,
	"effective_month" text NOT NULL,
	"base_salary" numeric(14, 2) NOT NULL,
	"kpi_amount" numeric(14, 2) NOT NULL,
	"updated_by" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_salaries_user_id_effective_month_pk" PRIMARY KEY("user_id","effective_month"),
	CONSTRAINT "payroll_salaries_month" CHECK ("payroll_salaries"."effective_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "payroll_salaries_nonnegative" CHECK ("payroll_salaries"."base_salary" >= 0 AND "payroll_salaries"."kpi_amount" >= 0)
);
--> statement-breakpoint
ALTER TABLE "payroll_settings" ADD COLUMN "banks" jsonb;--> statement-breakpoint
ALTER TABLE "payroll_terms" ADD COLUMN "bank_name" text;--> statement-breakpoint
ALTER TABLE "payroll_terms" ADD COLUMN "bank_account" text;--> statement-breakpoint
ALTER TABLE "payroll_terms" ADD COLUMN "bank_holder" text;--> statement-breakpoint
ALTER TABLE "payroll_salaries" ADD CONSTRAINT "payroll_salaries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_salaries" ADD CONSTRAINT "payroll_salaries_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_terms" ADD CONSTRAINT "payroll_terms_bank_account" CHECK ("payroll_terms"."bank_account" IS NULL OR "payroll_terms"."bank_account" ~ '^([0-9]{8,20}|MN[0-9]{10,30})$');--> statement-breakpoint
ALTER TABLE "payroll_terms" ADD CONSTRAINT "payroll_terms_bank_complete" CHECK (("payroll_terms"."bank_name" IS NULL) = ("payroll_terms"."bank_account" IS NULL));
--> statement-breakpoint
-- The copy (ADR-0359 #2): for this month, the next month and every month with a DRAFT run, the
-- salary the old rules gave (personal override > position rate > the terms' own amount), the KPI
-- amount = the sum of the person's KPI items. A month repeating the month before is not copied.
-- test/integration/payroll-salaries.int-spec.ts runs the SELECT between the markers.
INSERT INTO "payroll_salaries" ("user_id", "effective_month", "base_salary", "kpi_amount")
-- copy:select:begin
WITH months AS (
  SELECT DISTINCT m FROM (
    SELECT to_char(timezone('Asia/Ulaanbaatar', now()), 'YYYY-MM') AS m
    UNION ALL SELECT to_char(timezone('Asia/Ulaanbaatar', now()) + interval '1 month', 'YYYY-MM')
    UNION ALL SELECT r.month FROM payroll_runs r WHERE r.status = 'DRAFT'
  ) wanted
),
resolved AS (
  SELECT e.user_id, mo.m,
    (SELECT s.base_salary
       FROM hr_employee_position_assignments a
       JOIN hr_position_salaries s ON s.position_id = a.position_id AND s.effective_month <= mo.m
      WHERE a.user_id = e.user_id
        AND a.effective_month = (SELECT max(a2.effective_month)
                                   FROM hr_employee_position_assignments a2
                                  WHERE a2.user_id = e.user_id AND a2.effective_month <= mo.m)
      ORDER BY s.effective_month DESC LIMIT 1) AS position_salary,
    (SELECT o.base_salary FROM payroll_salary_overrides o
      WHERE o.user_id = e.user_id AND o.effective_month <= mo.m
      ORDER BY o.effective_month DESC LIMIT 1) AS personal_salary,
    e.position_id,
    t.user_id IS NOT NULL AS has_terms,
    t.base_salary AS terms_salary,
    t.position_legacy_salary,
    COALESCE((SELECT sum((item->>'amount')::numeric) FROM jsonb_array_elements(t.items) item), 0)
      AS kpi_amount
  FROM hr_employees e
  CROSS JOIN months mo
  LEFT JOIN payroll_terms t ON t.user_id = e.user_id
),
amounts AS (
  SELECT user_id, m,
         COALESCE(personal_salary, position_salary, terms_salary) AS base_salary,
         round(kpi_amount, 2) AS kpi_amount
    FROM resolved
   WHERE (has_terms OR position_salary IS NOT NULL)
     AND NOT (position_salary IS NULL AND position_id IS NOT NULL
              AND (NOT has_terms OR position_legacy_salary IS FALSE))
),
ordered AS (
  SELECT a.*,
         lag(base_salary) OVER w AS before_salary,
         lag(kpi_amount) OVER w AS before_kpi
    FROM amounts a
  WINDOW w AS (PARTITION BY user_id ORDER BY m)
)
SELECT user_id, m AS effective_month, base_salary, kpi_amount
  FROM ordered
 WHERE base_salary IS NOT NULL
   AND (before_salary IS NULL OR before_salary <> base_salary OR before_kpi <> kpi_amount)
-- copy:select:end
;--> statement-breakpoint
-- From here on salary history is only added to, and never for a month whose payroll left DRAFT.
-- Which month a change may name (this or the next payroll month) is the service's rule.
CREATE FUNCTION payroll_salary_history_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'salary history cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.user_id <> OLD.user_id OR NEW.effective_month <> OLD.effective_month) THEN
    RAISE EXCEPTION 'salary history keys cannot change' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM payroll_runs r WHERE r.month = NEW.effective_month AND r.status <> 'DRAFT') THEN
    RAISE EXCEPTION 'the payroll of % is approved', NEW.effective_month USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER payroll_salary_history_guard BEFORE INSERT OR UPDATE OR DELETE ON payroll_salaries
FOR EACH ROW EXECUTE FUNCTION payroll_salary_history_guard();--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON payroll_salaries FROM app;--> statement-breakpoint
-- Positions carry no salary any more (ADR-0359 #2): their dated rates stay as read-only history.
REVOKE INSERT, UPDATE ON hr_position_salaries FROM app;
