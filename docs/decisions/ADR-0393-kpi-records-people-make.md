# ADR-0393: the weekly equipment check and who took part in a stocktake

| | |
|---|---|
| Status | Accepted (migration `0244_kpi_records`, additive) |
| Date | 2026-12-23 |
| Decider | Owner, 2026-12-22: the plan of the supermarket's KPI pay, approved 23:27 UB («баталсан»); «Өөрийнхөө саналаар шууд хий» 2026-12-23 |
| Amends | ADR-0385 #7 and ADR-0386 #5 (two more measures of the library), ADR-0271 (a fourth kind of kept photo), ADR-0176 (a count has participants) |

## Context

Two more of the supermarket's KPIs had no record behind them: the camera operator's check of the store's equipment each week, and how people take part in the stocktakes they are called to. The other measures of ADR-0392 read what the work already leaves; these two first need a place where people write it down.

## Decision

1. **The weekly equipment check** (`facility`): whoever holds `facility.equipment.check` answers every active item «Хэвийн» or «Гэмтэлтэй» in the staff app, once a week on any day. A week runs Sunday to Saturday and carries its Saturday's date, as the weekly ratings do. A fault needs a few words and may carry a photo. Each holder sends their own sheet; it can be sent again until somebody confirms it.
2. **The organiser decides**: `facility.checks.record` confirms a sheet or sends it back with a reason, in the app or on «Хүний нөөц → Төхөөрөмжийн шалгалт»; nobody decides their own. The decision can be changed later. A fault found is not a poor check: the KPI pays for checking, not for the equipment.
3. **What is checked is data** (`facility_equipment_items`), kept on the same page; the migration fills in the owner's seven. An item switched off stays in the earlier sheets.
4. **`EQUIPMENT_CHECKS`**: confirmed sheets ÷ the weeks owed, at most four a month (`KPI_WEEKLY_CHECKS`), so a month with five Saturdays still asks for four. A week on which the person never came to work is not owed, nor is one still running. A sheet nobody decided holds the month's approval back.
5. **Participants of a stocktake** (`inventory`): people are called when the count is created, or later on its page, one by one or a whole division at once. Whoever manages stocktakes marks each «Сайн», «Дунд», «Муу» or «Ирээгүй»; «Дунд» and «Муу» say why; nobody marks themselves. The list and the marks may change after the count is approved, until the month's pay is. Being called does not limit who may count.
6. **`STOCK_COUNTS`**: the marks' average (100, 50, 0; «Ирээгүй» 0) over the counts called to in the month, a count belonging to the day it was started. Called to none is a full score; one still unmarked holds the approval back. Lateness has no field of its own: the owner reflects it in the rating.
7. **The employee sees it**: the operator their own sheets and why one came back, a participant «Миний оролцоо» on the app's «Тооллого», and both on the payslip.

## Alternatives considered

| Alternative | Why not |
|---|---|
| One sheet a week for the whole store | Two operators share the work; one of them would be paid for the other's check. |
| Taking whoever counted as the participants | Someone called who never came would leave no trace, and that is what the KPI is about. |
| Scoring by how many products a person counted | The owner rates how they took part; the number of products stands beside the name as help. |
| Using the monthly rating window (ADR-0385) for both | A rating by period cannot say which count or which piece of equipment it is about. |

## Consequences

`store-kpi` reads both through `EquipmentService.weeks` and `StockCountParticipantsService.attendance`. `KPI_SOURCES` has one measure left that is typed by hand on the run: `STOCK_ORDERING`. The phones need a new APK for the check and «Миний оролцоо»; the office's pages work at once. Tests: `facility-equipment.int-spec.ts`, `stock-count-participants.int-spec.ts`, `store-kpi-measures.int-spec.ts`, `packages/shared/src/payroll/measures.test.ts`, the web's `equipment-page.test.tsx` and `stock-count-participants.test.tsx`, the app's `menu.test.ts`.

## Related

ADR-0176, ADR-0271, ADR-0312, ADR-0385, ADR-0386, ADR-0392; `docs/modules/facility.md`, `docs/modules/inventory.md`, `docs/modules/store-kpi.md`, `docs/modules/payroll.md`.
