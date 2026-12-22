# ADR-0386: The tills' monthly sales plans, and the first measures Bto scores by itself

| | |
|---|---|
| Status | Accepted (migration `0240_store_sales_plans`, additive) |
| Date | 2026-12-23 |
| Decider | Owner, 2026-12-22: «супермаркетын борлуулалтын сарын төлөвлөгөө … ПОС тус бүрээр»; the plan of the supermarket's KPI pay approved 23:27 UB («баталсан») |
| Amends | ADR-0385 #7 (two measures of the library are built), ADR-0378 (a race's item carries its prizes) |

## Context

The supermarket sells at two tills. The owner wants a sales plan for each every month: the hall's till as a whole, whose plan is a KPI of the sellers, the cashiers, the senior cashiers and the hall organiser, and the liquor till, where each cashier has a plan of their own. Management types and approves the plan; Bto may only suggest. A plan that is met pays its KPI whole, one that is not met pays nothing (99.9 % is not met). The cashiers and the senior cashiers also run a race: whoever sells the most of the position takes the largest prize, whether the plan is met or not.

## Decision

1. **How a till is planned** (`store_sales_plan_places`): not at all, as a whole (`PLACE`), or each of its cashiers (`PERSON`), and the positions whose KPI that plan is. A position is measured at one till only. This is data: another branch chooses its own.
2. **A plan** (`store_sales_plans`): one per month and till, or per month, till and cashier: its days inside the month, the amount, `DRAFT` or `APPROVED`, and who approved it. Changing an approved plan takes a reason; what it said before stays in `history`. After the month's payroll is approved nothing about its plans changes (409).
3. **What was sold** is read from the tills when asked, never stored: the receipts' totals less the returns, a return taken off the cashier who made the sale on the day of the return (`PosSalesFiguresService`). A deleted sale is simply gone.
4. **The suggestion** is the pace of up to 60 past days, weekday by weekday, over the plan's days, on whole hundred thousands; none from less than seven days. It is a button beside the field, never a plan by itself. A plan under way also shows where it ends at that pace and what each day left must bring.
5. **Measures by port.** Payroll keeps depending on identity and hr only: it publishes `KPI_MEASURES`, and the new module `store-kpi` (identity, hr, pos, payroll) answers for `SALES_PLAN` and `SALES_RACE`. Without a binding those items are scored by hand as before.
6. **The plan's score**: 100 when the sales of the plan's days reach the plan (or the part of it the item's threshold names), 0 when the last day has passed short of it, unknown until then, so the month cannot be approved early. Days before `kpi_from` count whole, as in ADR-0385 #5. Someone who joined or left inside the month gets the plan's KPI × planned workdays employed ÷ planned workdays of the month. A position without an approved plan has no score: the run waits for one.
7. **The race's score**: the item holds the prizes by place (`prizes`, the first not smaller than the next). The people of one position who carry the same item race by what they sold at every till over the counted days; equal sales share the prizes of their places; no sales, no prize. The score is the prize against the item's own amount, so it may pass 100 % (up to 999.99 for this source only). It is final when the month has ended.
8. **By hand over a measure**: payroll may still type a score over either, with a note, as over the ratings. The payslip keeps what the score was made of (`basis`): the plan, what was sold, the place in the race.
9. **Rights**: `pos.plans.view` and `pos.plans.manage` (enter, approve, choose the tills), held by no role but the administrator's until ticked on a position. Page «Супермаркет → Борлуулалтын төлөвлөгөө» with the tills' sales by day, month and year against the plan.

## Alternatives considered

| Alternative | Why not |
|---|---|
| The plan inside `modules/pos` | Payroll's measures would then make pos know payroll; the supermarket's coming measures (voids, receivings, shelf reviews) read inventory and facility too. |
| Payroll reads the tills | Payroll imports identity and hr only; every measure would widen it. |
| Pay by the share of the plan met | The owner's rule: met or nothing. The position's threshold can lower the bar without new code. |
| Sales stored by day for the charts | A deleted or late sale would leave the copy wrong; the indexed read of a month is small. |

## Consequences

`payroll_line_items.score_percent` may pass 100 for `SALES_RACE` only (the CHECK is replaced by a wider one). Saving a plan recomputes the month's open run; a run under review returns to draft. The next measures of the library bind through the same port. Tests: `packages/shared/src/payroll/measures.test.ts`, `store-kpi.int-spec.ts`, `payroll-kpi-ratings.int-spec.ts`, the web's `plans-page.test.tsx`, `position-kpis-page.test.tsx` and `position-kpi-file.test.ts`.

## Related

ADR-0063, ADR-0235, ADR-0350, ADR-0378, ADR-0385; `docs/modules/store-kpi.md`, `docs/modules/payroll.md`, `docs/modules/pos.md`.
