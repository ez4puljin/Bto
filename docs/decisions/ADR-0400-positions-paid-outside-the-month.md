# ADR-0400: A position can be paid outside the monthly payroll run

| | |
|---|---|
| Status | Accepted (migration `0249_off_monthly_run`, additive) |
| Date | 2026-12-25 |
| Decider | Owner, 2026-12-25: «архины кассууд тооллого хийснээрээ солигдож цалингаа тооцуулж ээлжилдэг. Сарын цалингийн тооцоонд ордоггүй гэсэн үг»; the switch on the position is Claude's |
| Amends | ADR-0235 #8 and ADR-0359 (a run takes every employed person with active terms), ADR-0378 (the position's pay definition) |

## Context

The liquor till of the supermarket is worked by one cashier at a time, whole days, until a stocktake hands the till to the other; the one who leaves settles their pay then. The monthly run (ADR-0235) took both of them for the whole month, asked a sales plan of the one who was not working, and could not be approved without it.

## Decision

1. **A switch on the position**, «Сарын цалингийн бодолтод орно» (`payroll_position_kpis.monthly_run`, on by default), on «Албан тушаалын KPI». Off: whoever holds the position is on no month's run. It is the position's, not the person's, so the next liquor cashier needs nothing typed; «Цалин бодох» on a person's terms still takes one person off.
2. **The open runs follow the save at once.** The holders' lines leave every run that is not APPROVED (or join it, computed, when the switch comes back on); a run under REVIEW returns to DRAFT like after any edit. Nobody else's terms are read again. An approved month never changes.
3. **Their plan, KPIs and ratings stay.** The plan, «Борлуулалтын биелэлт», «KPI-ийн үнэлгээ» and the staff app's «Миний KPI» work as before: the turn's pay will be worked out from them.
4. **What waits for them keeps waiting.** A stocktake shortage or an expiry loss charged to such a person stays pending («Удахгүй суутгагдах» in their app), because no run settles it; so does an advance.

Not decided here: how a turn's pay is worked out, asked of the owner on 2026-12-25 and decided the same day (ADR-0402).

## Alternatives considered

| Alternative | Why not |
|---|---|
| Switching the two people's terms off by hand | The next person on the till would be on the run again, and nothing would say why these two are not |
| Naming the position in code | Another branch, or another position paid by the turn, would need a release |
| Leaving them on the run with a salary of 0 | Their unscored KPIs would still hold the month's approval back |

## Consequences

**Positive.** The month is approved without a plan or a rating of people it does not pay.

**Negative.** Until the turn's pay is built, it is worked out by hand and nothing in Bto collects their shortages and advances. «Миний KPI» shows their KPIs by the calendar month.

## Related

ADR-0235, ADR-0359, ADR-0378, ADR-0386, ADR-0391, docs/modules/payroll.md.
