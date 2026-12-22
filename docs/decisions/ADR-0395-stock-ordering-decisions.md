# ADR-0395: who answers for a hall's outages and overstock

| | |
|---|---|
| Status | Accepted (migration `0245_stock_decisions`, additive) |
| Date | 2026-12-23 |
| Decider | Owner, 2026-12-22: the plan of the supermarket's KPI pay, approved 23:27 UB («баталсан»), and 23:04 UB «За 60 хоногтой борлуулалтаа … Илүү нөөцтэй 60 хоног зарагдаж дуусгааргүй байвал шууд ZB-нийг бүрчлэн шийддэг»; «Өөрийнхөө саналаар шууд хий» 2026-12-23 |
| Amends | ADR-0337 #3, #4, #7 (charges without money, only for peak or late outages), ADR-0386 #5 (the library's last measure) |

## Context

A seller's KPI pays for the hall being stocked: neither empty shelves nor goods that will not sell. ADR-0337 let the floor organiser charge an outage to a person, but without an amount, only when it fell in peak hours or lasted too long, and payroll read nothing from it. Overstock had no page at all.

## Decision

1. **One decision per case** (`pos_stock_decisions`): a hall's outage (hall, product, the moment it emptied) or an overstocked product (hall, product, the last goods in). The floor organiser (`pos.stockouts.charge`) ticks one or several people and types what each loses (`pos_stock_charges`), or closes the case with nobody ticked, «Хариуцлагагүй». Many cases are closed as nobody's at once (500 at most).
2. **Every hall outage may be decided**, not only those in peak hours; «Оргил цаг» and «Хугацаа хэтэрсэн» stay as information. Outages before `payroll_settings.kpi_from` are not decided: those days are earned whole.
3. **Overstock is read, not stored** (`PosOverstockService`): on hand above what the hall sells in 60 days at the pace of its last 30 (`STOCK_ORDERING_RULES`). A product is judged after two weeks in the hall, over the days it was there; one that never sold is over whole. The amount is at the warehouse price, the costliest first. Every product is listed, not only the newly received.
4. **A closed product comes back only after new goods arrive** (`arrival_id`, the ledger row of the last receipt or transfer into the hall): the person who orders again is the next case.
5. **What stands beside a case**: whether an order had been placed before or during an outage and when, and what the home warehouse holds; for overstock the daily pace, the days it lasts and the amount.
6. **`STOCK_ORDERING`**: the item's full amount for the month less the person's charges, down to 0 and never into the base salary; whoever nobody charged earns it whole. A charge counts in the month it was decided in. Only holders of a position with this KPI can be charged; the dialog shows what is left of theirs.
7. **Undecided cases do not hold the month's pay back**: the halls have hundreds, and what is not decided costs nobody anything.
8. **A decision is taken back, not edited**, on «Хариуцлага» while its month's pay is open; the case is then undecided again. Nothing is deleted.

## Alternatives considered

| Alternative | Why not |
|---|---|
| A fixed amount per outage | The owner: the organiser types the amount for each. |
| Charging by itself when an outage was in peak hours | Sixty to a hundred and forty outages a day, most of them the warehouse's or the supplier's; a person has to look. |
| Holding the approval until every case is decided | One unread page would stop everybody's pay. |
| Waiting for the hall's full count before the KPI counts | A person judges each case and sees the figures; a wrong stock figure is closed as nobody's. |
| Keeping a table of overstock | It changes with every sale; the ledger answers in one query. |

## Consequences

`pos_stock_out_charges` is no longer written or read (no row was ever made on the real system); it is dropped later. The routes `/pos/stock-outs/charges` and `/pos/stock-outs/staff`, the report `/reports/stock-outs/charges`, its `unsetHalls` and the errors `STOCK_OUT_NOT_FOUND` and `STOCK_OUT_NOT_LIABLE` are gone; `STOCK_DECISION_STALE` (409) says the case has changed since the page was read. Every source of `KPI_SOURCES` is now built. Tests: `stock-decisions.int-spec.ts`, `packages/shared/src/payroll/measures.test.ts`, the web's `stock-outs-page.test.tsx`.

## Related

ADR-0330, ADR-0334, ADR-0337, ADR-0385, ADR-0386, ADR-0392, ADR-0393; `docs/modules/pos.md` §11, `docs/modules/store-kpi.md`, `docs/modules/payroll.md`, `docs/modules/reporting.md`.
