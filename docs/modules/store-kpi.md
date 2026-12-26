# store-kpi — the supermarket's plans and measures for the KPI pay (ADR-0386, ADR-0392, ADR-0393, ADR-0395)

`apps/api/src/modules/store-kpi`. Reads the tills, the receivings, the stocktakes, the counters and the equipment checks, answers payroll. Depends on identity, hr, pos, inventory, facility and payroll; nobody imports it. The composition root (`app.module.ts`, `worker.module.ts`) loads it, and it binds payroll's `KPI_MEASURES`.

## Owned tables (migration `0240_store_sales_plans`)

- `store_sales_plan_places`: `till_id` (PK), `mode` NULL / PLACE / PERSON, `position_ids`: how a till is planned and whose KPI that is. A position stands at one till only (checked on save).
- `store_sales_plans`: unique (`month`, `till_id`, `user_id`; NULL = the whole till), `from_date` / `to_date` inside the month, `amount` > 0, `status` DRAFT / APPROVED with `approved_by` / `approved_at`, `history` jsonb (each earlier state with who, when and why).
- `REVOKE DELETE, TRUNCATE` on both.

## Services

- `SalesPlansService`: `month(month)` (the page: every active till with its entries), `save(ctx, input)`, `savePlaces(ctx, places)`, `series({ tillId, userId, unit, month })`, `approved(month)` (`planOf(userId, positionId)` for the measures). A plan's save refuses a month whose payroll is approved (409 `DOC_STATE_INVALID`); every write audits (`store_sales_plan`, `store_sales_plan_place`) and the month's open run is computed again (`PayrollRunsService.scoresChanged`).
- `SalesProgressService` (ADR-0394): `view(ctx, period)`, `products(period, tillId)`, `concerned(ctx)` for «Борлуулалтын биелэлт»; approved plans only.
- `StoreKpiMeasuresService` implements `KpiMeasures`: `SALES_PLAN` and `SALES_RACE` itself, the eight below through `RecordMeasuresService`. For a turn's pay (ADR-0402) `measureTurn(turn, requests)` judges a plan by the turn's share of each approved plan's days (`turnPlanTarget`; no score while a day has no plan; a race is left to HR), and `handoverCounts(turn)` finds the product counts begun on the turn's last day or the day after at the halls whose tills the person sold at.
- `StockDecisionsService` (ADR-0395): `decide`, `cancel`, `people`, `month`: payroll's side of the organiser's decisions kept by pos. A charge counts in the month it is made in: refused (409 `DOC_STATE_INVALID`) once that month's pay is approved, and the open run is computed again.
- `RecordMeasuresService.measure(requests)` (ADR-0392, ADR-0393, ADR-0395) answers `RECORD_SOURCES`, each range read once however many people ask.
- The arithmetic is in `@tugeel/shared/payroll` (`measures.ts`): `planFulfilment`, `planTarget`, `planMet`, `kpiPersonScore`, `raceResults`, `projectedSales`, `suggestedPlan`; the sales in `PosSalesFiguresService.byDay` (module pos).

## REST (`/api/v1/store-kpi`)

| Route | Right |
|---|---|
| `GET /sales-plans?month=` → `SalesPlanMonth` | `pos.plans.view` or `pos.plans.manage` |
| `GET /sales-plans/series?month=&tillId=&userId=&unit=DAY\|MONTH\|YEAR` → `{ points: { period, net, plan }[] }` | the same |
| `PUT /sales-plans` `{ month, tillId, userId?, from, to, amount, status, reason? }` | `pos.plans.manage` |
| `PUT /sales-plans/places?month=` `{ places: { tillId, mode, positionIds }[] }` | `pos.plans.manage` |
| `POST /stock-decisions` `{ kind: OUTAGE\|OVERSTOCK, items: { warehouseId, productId, outAt? }[], charges: { userId, amount }[], note? }` → `{ skipped }`; idempotent | `pos.stockouts.charge` |
| `POST /stock-decisions/:id/cancel` | the same |
| `GET /stock-decisions?month=&charged=` → the month's decisions and each person's total | the same |
| `GET /stock-decisions/mine?month=` → what the caller was charged, nobody else's name or amount | signed in |
| `GET /stock-decisions/people` → who may be charged, with what is left of their KPI | the same |
| `GET /api/v1/reports/overstock?warehouseId=&q=&decided=` → `OverstockReport` | the same |

«Борлуулалтын биелэлт» (ADR-0394) answers any signed-in staff member under `/api/v1/reports/sales-progress`, on the reports' replica and through its gate:

| Route | Answer |
|---|---|
| `GET /?period=TODAY\|WEEK\|MONTH\|LAST_MONTH` → `SalesProgress` | the plans' progress, each till's sales by hour or day and its cashiers by what they sold (`senior`: holds `pos.approval.codes`) |
| `GET /products?period=&tillId=` → `{ byAmount, byQty }` | the twenty best sellers by money and by count |
| `GET /status` → `{ concerned }` (not gated) | whether a plan concerns the caller: the staff app's menu entry |

## Rules worth knowing

- A new plan's first day is `max(the month's first day, payroll_settings.kpi_from)`; the days are editable.
- Changing an approved plan (its days, amount or status) needs a reason (422).
- In `PERSON` mode the entries are the people whose position today is one of the till's, plus anyone who already has a plan of the month.
- The plan's sales are those of its own days at its own till; the race's are a person's sales at every till over the month's counted days.
- The chart's daily plan is the amount divided evenly over the plan's days; its monthly and yearly plans are the approved amounts' sums.

## Measures read from the records (ADR-0392, ADR-0393, ADR-0395)

Only the counted days are read; `kpiPersonScore` blends them with the days earned whole and with the share of someone who joined or left.

| Source | Read from | Score of the counted days |
|---|---|---|
| `TILL_VOIDS` | `PosCheckFiguresService.voids` (pos) | the item's `unitCut` × voids somebody approved for this cashier, off what the counted days are worth, down to 0 |
| `RECEIPT_EDITS` | `ReceivingFiguresService.receiptEdits` (inventory) | the same per product edited later on a receipt this person booked, once per receipt and product; notes do not count |
| `RECEIVING_ACCURACY` | `ReceivingFiguresService.sellerLines` (inventory) | lines nobody corrected ÷ (lines + lines deleted as `SELLER_ERROR`); 100 without a receiving |
| `SHELF_REVIEW` | `CounterFiguresService.days` (facility) and the punches | the average of the handover review (criteria `in_kpi`) and the videos; a worked day without a video is 0; unrated videos are `basis.missing` and hold the approval back; never reviewed: no score |
| `CAMERA_CHECKS` | `PosCheckFiguresService.cameraDays` (pos) and the punches | the operator's worked days whose quota of receipts and every void were checked, by whichever operator; a day is due once the next one has passed |
| `EQUIPMENT_CHECKS` | `EquipmentService.weeks` (facility) and the punches | the person's confirmed sheets ÷ the weeks owed, four a month at most (`KPI_WEEKLY_CHECKS`); a week belongs to its Saturday's month; one without a punch, or still running, is not owed; a sheet nobody decided is `basis.missing` |
| `STOCK_COUNTS` | `StockCountParticipantsService.attendance` (inventory) | the average of the marks (100, 50, 0; «Ирээгүй» 0) over the counts started on a counted day; called to none is 100; an unmarked one is `basis.missing` |
| `STOCK_ORDERING` | `PosStockDecisionsService.charges` (pos) | the item's amount for the counted days less what the floor organiser charged the person in them, down to 0; charged nothing is 100; undecided cases hold nothing back |

An amount taken off is read against the person's own KPI amount for the item (`PayrollTermsService.kpiItemAmounts`, the split of ADR-0378 #4), not the position's, so what was typed is what is lost. An item without its `unitCut` (defined before ADR-0392) has no score until somebody types the amount. `basis.kind` is UNIT_CUTS (`cuts`), ACCURACY (`accuracy`), SHELF (`shelf`), DAYS_DONE (`days`), WEEKS_DONE (`weeks`), COUNTS (`counts` beside `good` / `fair` / `poor`) or CHARGES (`charges`, their sum), kept on the run's line for the screens.

## Screens

«Супермаркет → Борлуулалтын биелэлт» (`/pos/progress`, `progress-page.tsx`, `progress-chart.tsx`, `progress-api.ts`), everyone's; in the staff app `/sales-progress` (`src/progress/*`).

«Супермаркет → Борлуулалтын төлөвлөгөө» (`/pos/plans`, `apps/web/src/features/pos/plans-page.tsx`, `plans-chart.tsx`, `plans-api.ts`). The race's prizes are typed on «Албан тушаалын KPI»; the run's line window and the staff app's payslip say the plan, what was sold and the place.

«Агуулах → Тасарсан бараа» (`/inventory/stock-outs`, `apps/web/src/features/inventory/stock-outs-page.tsx`): «Шийдэх» on a hall's outage, «Илүү нөөц» and «Хариуцлага» for `pos.stockouts.charge` (`stock-decision-dialog.tsx`, `overstock-list.tsx`, `stock-decisions-list.tsx`).

## Tests

`apps/api/test/integration/store-kpi.int-spec.ts`, `store-kpi-measures.int-spec.ts`, `stock-decisions.int-spec.ts`, `packages/shared/src/payroll/measures.test.ts`, `apps/web/src/features/pos/plans-page.test.tsx`, `progress-page.test.tsx`, `apps/api/src/modules/store-kpi/plan-figures.spec.ts`, `apps/mobile/src/progress/logic.test.ts`.
