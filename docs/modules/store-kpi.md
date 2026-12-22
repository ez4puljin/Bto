# store-kpi — the supermarket's plans and measures for the KPI pay (ADR-0386)

`apps/api/src/modules/store-kpi`. Reads the tills, answers payroll. Depends on identity, hr, pos and payroll; nobody imports it. The composition root (`app.module.ts`, `worker.module.ts`) loads it, and it binds payroll's `KPI_MEASURES`.

## Owned tables (migration `0240_store_sales_plans`)

- `store_sales_plan_places`: `till_id` (PK), `mode` NULL / PLACE / PERSON, `position_ids`: how a till is planned and whose KPI that is. A position stands at one till only (checked on save).
- `store_sales_plans`: unique (`month`, `till_id`, `user_id`; NULL = the whole till), `from_date` / `to_date` inside the month, `amount` > 0, `status` DRAFT / APPROVED with `approved_by` / `approved_at`, `history` jsonb (each earlier state with who, when and why).
- `REVOKE DELETE, TRUNCATE` on both.

## Services

- `SalesPlansService`: `month(month)` (the page: every active till with its entries), `save(ctx, input)`, `savePlaces(ctx, places)`, `series({ tillId, userId, unit, month })`, `approved(month)` (`planOf(userId, positionId)` for the measures). A plan's save refuses a month whose payroll is approved (409 `DOC_STATE_INVALID`); every write audits (`store_sales_plan`, `store_sales_plan_place`) and the month's open run is computed again (`PayrollRunsService.scoresChanged`).
- `SalesProgressService` (ADR-0394): `view(ctx, period)`, `products(period, tillId)`, `concerned(ctx)` for «Борлуулалтын биелэлт»; approved plans only.
- `StoreKpiMeasuresService` implements `KpiMeasures`: `SALES_PLAN` and `SALES_RACE`.
- The arithmetic is in `@tugeel/shared/payroll` (`measures.ts`): `planFulfilment`, `planTarget`, `planMet`, `kpiPersonScore`, `raceResults`, `projectedSales`, `suggestedPlan`; the sales in `PosSalesFiguresService.byDay` (module pos).

## REST (`/api/v1/store-kpi`)

| Route | Right |
|---|---|
| `GET /sales-plans?month=` → `SalesPlanMonth` | `pos.plans.view` or `pos.plans.manage` |
| `GET /sales-plans/series?month=&tillId=&userId=&unit=DAY\|MONTH\|YEAR` → `{ points: { period, net, plan }[] }` | the same |
| `PUT /sales-plans` `{ month, tillId, userId?, from, to, amount, status, reason? }` | `pos.plans.manage` |
| `PUT /sales-plans/places?month=` `{ places: { tillId, mode, positionIds }[] }` | `pos.plans.manage` |

«Борлуулалтын биелэлт» (ADR-0394) answers any signed-in staff member under `/api/v1/reports/sales-progress`, on the reports' replica and through its gate:

| Route | Answer |
|---|---|
| `GET /?period=TODAY\|WEEK\|MONTH\|LAST_MONTH` → `SalesProgress` | the plans' progress and each till's sales by hour or day |
| `GET /products?period=&tillId=` → `{ byAmount, byQty }` | the twenty best sellers by money and by count |
| `GET /status` → `{ concerned }` (not gated) | whether a plan concerns the caller: the staff app's menu entry |

## Rules worth knowing

- A new plan's first day is `max(the month's first day, payroll_settings.kpi_from)`; the days are editable.
- Changing an approved plan (its days, amount or status) needs a reason (422).
- In `PERSON` mode the entries are the people whose position today is one of the till's, plus anyone who already has a plan of the month.
- The plan's sales are those of its own days at its own till; the race's are a person's sales at every till over the month's counted days.
- The chart's daily plan is the amount divided evenly over the plan's days; its monthly and yearly plans are the approved amounts' sums.

## Screens

«Супермаркет → Борлуулалтын биелэлт» (`/pos/progress`, `progress-page.tsx`, `progress-chart.tsx`, `progress-api.ts`), everyone's; in the staff app `/sales-progress` (`src/progress/*`).

«Супермаркет → Борлуулалтын төлөвлөгөө» (`/pos/plans`, `apps/web/src/features/pos/plans-page.tsx`, `plans-chart.tsx`, `plans-api.ts`). The race's prizes are typed on «Албан тушаалын KPI»; the run's line window and the staff app's payslip say the plan, what was sold and the place.

## Tests

`apps/api/test/integration/store-kpi.int-spec.ts`, `packages/shared/src/payroll/measures.test.ts`, `apps/web/src/features/pos/plans-page.test.tsx`, `progress-page.test.tsx`, `apps/api/src/modules/store-kpi/plan-figures.spec.ts`, `apps/mobile/src/progress/logic.test.ts`.

## Next

The roster and swaps, then the other measures of the library (till voids, receiving accuracy, shelf reviews, stock ordering, stock counts, receipt edits, camera and equipment checks) through the same port.
