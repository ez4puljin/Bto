# ADR-0359: Payroll in one window — salaries kept on the employee, bonus, monthly KPI percent, capped deductions, accountant approval, bank and insurance lists

| | |
|---|---|
| Status | Accepted (built in phases on `feat/payroll-one-window`) |
| Date | 2026-12-14 |
| Decider | Owner, plan «Цалингийн нэг цонх» approved 2026-12-14 14:17 |
| Supersedes | ADR-0243 decision on the position's monthly base salary (rights stay on the position), ADR-0244 (personal overrides) |
| Amends | ADR-0235 (KPI items, approval), ADR-0245 (expiry deductions shown and capped), ADR-0176 #8 (count shortages may go to payroll) |

## Context

The expiry markdowns now charge staff a loss (ADR-0245, ADR-0356) and it already reaches the draft payroll as a deduction, but the payslip, the run table, the Excel and the staff app do not show it, a run must be recomputed by hand to pick up new rows, and nothing stops a deduction from taking the net below zero. The owner wants one «Цалин» window: each employee's salary entered there (not on the position), base + KPI + bonus − deductions, the month calculated and finally approved by the accountant, and the lists for social insurance and for the bank produced from the approved month. Per-employee KPI evaluation criteria do not exist yet for most staff and come later.

## Decision

1. **Salary lives on the employee.** A new table `payroll_salaries` (employee, `effective_month`, `base_salary`, `kpi_amount`, who, when) is the only source of an employee's monthly salary. Monthly total salary = base + KPI amount. Saving asks «Энэ сараас» (this month, refused once this month's run is approved; a draft run's line is recomputed at once) or «Дараа сараас». History rows are never edited.
2. **Positions no longer carry salary.** Migration copies, per employee, the amount in force for 2026-12 (override > position rate > legacy) as a 2026-12 row, and any already scheduled 2027-01 change as a 2027-01 row; KPI amount = the sum of the employee's current KPI item amounts. No amount changes; a before/after comparison per employee must be zero. The position screens lose their salary fields; `hr_position_salaries` and `payroll_salary_overrides` stay as history and are no longer written. Approved runs are untouched.
3. **Social insurance flag and bank account per employee.** `pays_social_insurance` stays on the terms; each employee gets a bank (from a configurable list) and an account number typed by hand (digits 8–20, or an `MN` IBAN) and the holder's name (default the employee's). Accounts are visible only with `hr.payroll.view` and to the employee; the audit records only the last four digits.
4. **KPI now: one amount × a monthly percent.** A run line has `KPI %`, default 100, changed by a holder of `hr.payroll.score` with a note (the scorer still sees no money). KPI pay = KPI amount × %. Base salary is always paid in full. The automatic attendance item is dropped (attendance is shown beside the percent). The per-employee evaluation module (criteria scored by points or by муу/дунд/сайн, achieved ÷ maximum) is a later, separate decision; it will fill this percent, so payroll arithmetic does not change. Old KPI templates and items stay as history.
5. **Bonus.** «Урамшуулал» on a draft line adds an amount with a required description; it is income, so social insurance and PIT apply. Several per line; removable while draft.
6. **Deductions are grouped.** A line's deductions show as expiry losses (one row per markdown: product, units, unit loss, the employee's share), count shortages and other (manual). Payslip order: base + KPI + bonus = gross; − SI − PIT − advance − deductions = net.
7. **Count shortages may go to payroll, never twice.** When a count's shortage is charged to employees, «Цалингаас суутгах» (default on) with a month records a payroll source deduction `STOCK_COUNT` instead of the finance receivable; off keeps today's receivable. One shortage is recorded in exactly one place. Existing receivables are untouched.
8. **Net never below zero; the rest carries over.** When deductions exceed what is left after SI, PIT and advance, they are cut in this order: other, then count, then expiry; the uncut remainder shows as «Дараа сард шилжих» and is written on approval as next month's deduction linked to its source. An advance is always taken; a net below zero caused by the advance alone is flagged.
9. **Recompute before approval.** A run shows how many new source deductions arrived since it was computed; approval recomputes first.
10. **Accountant approval.** New right `hr.payroll.approve` (ADMIN and the accountant role by default). States: draft → «Хянуулахаар илгээх» (manage) → under review → «Батлах» (approve); an edit under review returns it to draft; reopen needs approve and a reason.
11. **Lists from an approved month.** Social insurance report (per insured employee: insured salary, employee share, employer share, total; Excel; Bto does not send it to the insurance system). PIT list. Bank transfer Excel (company pays through Khan Bank): №, name, register number, bank, account, net, description, total row; employees without an account listed apart. The column layout is one template definition so the file can be reshaped to Khan Bank's own format when its sample arrives.
12. **Staff app.** «Миний цалин» shows bonus and grouped deductions so the net is explained, the deductions waiting for the open month, and the employee's own bank account (read only).

## Phases (each approved by the owner before the next; merge to main is a separate approval)

0 this ADR and docs · 1 `payroll_salaries`, bank, migration, staff tab, positions without salary (migration `0209`) · 2 KPI %, bonus, monthly tab · 3 expiry grouping, cap and carry-over, approval warnings · 4 count shortage to payroll · 5 accountant approval · 6 reports and bank Excel · 7 staff app · 8 checks and pull request. Migration numbers after `0209` are taken from the board when each phase starts.

## Consequences

Salary is edited in one place and a position change no longer moves pay. The expiry branch (`feat/expiry-markdowns-plan`, migrations `0207`, `0208`) touches `payroll_source_deductions` too; it should land first and this branch rebase on it. Turning off the receivable for count shortages changes the count's journal; the finance reconcile suites must stay green.
