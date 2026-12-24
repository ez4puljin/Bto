# ADR-0402: The pay of a turn is a payroll run of one person

| | |
|---|---|
| Status | Accepted (migration `0250_payroll_turns`, additive) |
| Date | 2026-12-25 |
| Decider | Owner, 2026-12-25, on the card «Архины кассын нэг ээлжийн цалинг яаж бодох вэ?»: «Ээлж бүрд бүтэн дүн» (a turn pays the whole salary and the whole KPI amount, however many days it had). The rest is Claude's |
| Amends | ADR-0235 #8 (one run a month), ADR-0359 #6, #7, #10, #11 (deductions, stocktake shortages, review and approval, the month's lists), ADR-0400 (positions paid outside the month) |

## Context

The people of ADR-0400 hand their till over with a stocktake and settle their pay then. The card stated what holds under any rule: the KPIs are judged on the turn's own days, the shortage of the handover stocktake and the advances come off, the accountant approves, and then the employee sees the pay in the staff app.

## Decision

1. **A turn's pay is a payroll run of one person** (`payroll_runs.kind = 'TURN'`, `turn_user_id`, `turn_from`, `turn_to`), so the scoring, the free lines, the deduction groups, the review, the approval, the payslip, the Excel and the bank list are the month's own. `month` is the month the last day is in. Two turns of one person never share a day (exclusion constraint); a turn is at most 62 days and never ends in the future.
2. **Whole, whatever its length.** The salary is not split by days and missed hours cost nothing; the KPI amount is the position's monthly one, also when two turns end in the same month.
3. **The KPIs are judged on the turn's days.** Ratings, voids, the counter and the rest read those days alone; the days before «KPI тооцож эхлэх өдөр» count whole, by their share of the turn. A sales plan is taken by the turn's share of its days, over as many months as the turn touches; a day without an approved plan leaves the item for HR to score. A race is a month's contest and has no place in a turn: HR scores it.
4. **What is owed comes off the turn that is paid.** A turn takes every advance, stocktake shortage and expiry loss not settled yet that is due by the month it is paid in, also one dated in an earlier month. An advance a turn took is marked with the run and cannot be voided until the turn is reopened.
5. **The handover stocktake holds the approval.** Bto looks for the counts begun on the turn's last day or the day after it, at the halls whose tills the person sold at. While one of them is not finished, the pay is neither sent nor approved, because its shortage is not known. Where none is found the page says so and nothing is held back.
6. **Tax and insurance stay a month's.** Several payslips of one person in a month share one insurance ceiling and one tax credit: the later one is charged what the month owes less what the earlier ones took. The НДШ and ХХОАТ lists of a month add the turns approved in it, one line a person; a turn has only its bank list.
7. **«Ээлжийн тооцоо»** («Хүний нөөц → Цалин») lists the turns and, above them, the ones the punches show with no pay yet: worked days with at most four empty days between them, up to 60 days back. HR opens the pay with those days filled in and may change them until the approval. A turn opened by mistake is deleted while it has never been approved, the only run that can be.
8. The staff app shows an approved turn among the payslips, named by its days.

## Alternatives considered

| Alternative | Why not |
|---|---|
| By the day (salary ÷ workdays × days), or two shifts a day | Offered on the card; the owner chose the whole amount |
| A table of its own for turns | Scoring, review, approval, payslips and exports would be built twice |
| Opening a turn from the stocktake by itself | The handover count is an ordinary one that nothing marks, and a hall is counted for other reasons too |
| Taking the turn's days from the roster | Nobody types one for these people yet; the punches are there |

## Consequences

**Positive.** The liquor cashiers' shortages and advances are collected, and their pay is reviewed like everyone's.

**Negative.** A turn pays the same for five days as for thirty; that is the owner's rule. «Миний KPI» in the staff app still shows the calendar month, not the turn. Someone with only the scoring right does not see turns; HR scores their hand-scored items.

## Related

ADR-0235, ADR-0359, ADR-0385, ADR-0386, ADR-0392, ADR-0400, docs/modules/payroll.md, docs/modules/store-kpi.md.
