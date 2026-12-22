# ADR-0378: A position's pay definition — base salary and KPI items with their own threshold, evaluator and frequency

| | |
|---|---|
| Status | Accepted (built on `task/kpi-position`, migration `0232_payroll_position_kpis`) |
| Date | 2026-12-21 |
| Decider | Owner, 2026-12-20 «Албан тушаалын үндсэн цалин болон kpi мэдээллийг оруулдаг болго», plan approved 2026-12-21 «ADR-0359-ийг хэвээр үлдээгээд … эхэл» |
| Amends | ADR-0359 #4 (the evaluation criteria it left for later), ADR-0235 #3 (what a KPI item earns, the item limit) |

## Context

ADR-0359 moved the salary onto the employee (`payroll_salaries`: base + one KPI amount) and left «the per-employee evaluation module» for a later decision. The owner now wants the first step of a KPI system: for every position its base salary and any number of KPI items, each with a name, an amount, its own threshold (below it the item pays nothing), who scores it (the direct manager, another employee, or Bto from its own data) and how often; a score never above 100 %, pay = amount × score; nothing hard-coded; and a model that the sales plan (Заал and Заалны архи apart: met = 100 %, else 0) and the ranked pools (two senior cashiers, the better seller takes the whole amount; four cashiers share 400,000 as 200,000 / 100,000 / 50,000 / 50,000, whatever the plan) can join later. The owner chose to keep ADR-0359: the employee stays the source of a salary.

## Decision

1. **A position has a pay definition.** `payroll_position_kpis` (payroll's table; one row per `hr_positions.id`): `base_salary` and `items` jsonb. Kept on «Цалин → Албан тушаалын KPI» with `hr.payroll.view` / `hr.payroll.manage`. Rewritten whole on a save, audited without amounts, never deleted.
2. **A KPI item** = `{ key, name, source, amount, sort, thresholdPercent, evaluatorKind, evaluatorUserId, frequency, rule }`. `key` is stable for the life of the item and is the key of the payslip's item (`payroll_line_items.key`), so a refresh keeps a score. `evaluatorKind` is `MANAGER` (the employee's «Шууд дарга»), `USER` (one named employee) or `AUTO` (an automatic `source`; today only `ATTENDANCE`); a person scores only a `MANUAL` item. `frequency` is `MONTHLY`, `QUARTERLY`, `HALF_YEARLY` or `YEARLY`. `rule` is `SCORE` today.
3. **What an item earns** (`kpiEarned` in `@tugeel/shared/payroll`): nothing while the score is below its threshold; from the threshold up, amount × score, the score held to 0–100 %. An item without a threshold (every item before this decision) earns amount × score as before.
4. **The employee stays the source of the money (ADR-0359 #1).** Saving a definition changes nobody's pay. «Ажилтнуудад хэрэглэх» gives every current holder of the position its amounts through the ordinary salary save («энэ сарын цалингаас» or «дараа сараас»): base salary = the position's, KPI amount = the sum of its **monthly** items. A position without a base salary is refused, and one without a monthly item leaves each holder's own KPI amount. An item is worth an amount above zero, and an automatic item is monthly. On a run, a person whose position has monthly items gets one payslip item per position item instead of the single `kpi` item of ADR-0359 #4: the person's own KPI amount is split over them by their defined amounts (`splitKpiAmount`), so the parts always add up to that amount — exactly the defined amounts when the salary was taken from the position, in proportion when HR gave this person another KPI amount. An item of a longer period is on the run of the month that closes the period (`kpiDueInMonth`: March, June, September and December close a quarter), at its defined amount, on top of the monthly KPI amount. A position without items changes nothing: the single `kpi` item stays, scored 100 % until changed.
5. **«Шууд дарга» is a field of the employee's card** (`hr_employees.manager_user_id`): another employee, never the person themselves and never someone who reports to them. A run's item keeps who scores it (`evaluator_kind`, `evaluator_user_id`) as it stood when the line was built.
6. **No limit on the number of items.** `PAYROLL_LIMITS.maxItems` (30) is removed.
7. **A manual item of a position starts without a score** and blocks approval until it is scored (ADR-0235 #4); only the single `kpi` item starts at 100 %.

## Not in this step

- Who may score what: every holder of `hr.payroll.score` still scores every manual item; the item already carries its evaluator, the scoring screens show it, and limiting the screen to the evaluator's own items is the next step.
- The sales plan and the ranked pools: `rule` and `source` are where they join (`PLAN` with an automatic source per hall; `RANK_POOL` with its own pool definition). Nothing of them is built.
- The position a person held in a past month: a run reads the card's current position for its KPI items (the payslip's position label still follows the month, ADR-0243).
- The staff app's screens show the new items by name, amount and score as before; the threshold is not shown there yet.

## Alternatives considered

| Alternative | Why not |
|---|---|
| The position as the source of the salary again | It would undo ADR-0359 #1–#2 a week after its migration; a position change would move pay again. The owner chose to keep it. |
| Position items paid at their defined amounts beside the employee's KPI amount | Every employee already holds a KPI amount: defining a position's items would pay the KPI twice until HR zeroed each person by hand. |
| Extending the old per-person sheets and templates (`payroll_terms.items`) | They are history since ADR-0359; the migration summed them into the KPI amount. |
| Items as rows of a table | Like the old sheets they are configuration rewritten whole on a save; the money that is paid lives in `payroll_line_items`. |

## Consequences

`payroll_line_items` gains `threshold_percent`, `evaluator_kind`, `evaluator_user_id`, `frequency`, `rule` (only added; old rows read as no threshold, monthly, `SCORE`). A DRAFT run follows a changed definition through «Дахин бодох» with the terms refreshed; an APPROVED run never changes. `apps/api/test/integration/payroll-position-kpis.int-spec.ts` covers the rights, the item checks, more than 30 items, the manager field, the split, the threshold, a quarterly item, a refresh keeping a score, and applying the position to its holders.

## Related

ADR-0235, ADR-0243, ADR-0275, ADR-0359; `docs/modules/payroll.md`, `docs/modules/hr-positions.md`.
