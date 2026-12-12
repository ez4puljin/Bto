# ADR-0346: A till's shift closes once a day, by the system at the day's end; each cashier counts their own cash, the floor organiser confirms it

|           |   |
| --------- | - |
| Status    | Accepted (amends ADR-0064 #2, ADR-0331 #4, ADR-0339 #3; builds on ADR-0111, ADR-0310) |
| Date      | 2026-12-12 |
| Deciders  | Owner (2026-12-12 16:06 UB «Касс нэг өдөр нэг л удаа ээлж хаадаг байна. Хэрэв тухайн өдөрт ээлж хаагүй өдөр дуусвал систем автомааар ээлж хаана. Тушаасан бэлэн мөнгө хоосон ороогүй гэж ээлж хаагдана. Заалны зохион байгуулагч гараар оруулж баталж болдог байна.»; 16:14 UB «Касс ээлж хаахдаа өөрийн тушааж буй бэлэн мөнгөө дэвсгэрт бүрийн тоогоор оруулна. ЗБ пос борлуулалт цонх дээр тушаасан бэлэн мөнгө дээр кассын тушааж буй дүн харагдана. Хэрэв өгсөн мөнгө дүн таарч байвал шууд батлах, өөр байвал Зб гараар оруулж баталдаг байна.»), Claude |

## Context

On live (2026-12-10, К1 Пос1) three cashiers sold at once on one till, all under the shift whoever signed in first had opened (a shift opens by itself, float 0). Each cashier then «closed the shift» to hand in their own drawer, and the next sign-in opened a new shift: Пос1 closed 5 times on 12-10 and 6 on 12-11. A close's count stood on the opener's name (Э3's 595,150 was another cashier's cash) and each close booked the whole shift's expected cash against one cashier's count.

## Decision

1. **The cashier's «Ээлж хаах» counts, it does not close.** At the till the screen shows the signed-in cashier's own figures (the edge's session summary is filtered by cashier) and takes their banknotes; the count goes to the centre as the existing DAY_COUNT document (ADR-0111, `pos_day_counts`, one row per count) for that cashier, till and day, and the slip prints as before. No change is kept (the float is 0). The till's shift stays open for the next cashier.
2. **The system closes the shift at the day's end.** The edge looks every minute (`SyncRunner` loop `day-end`, `EdgeShiftsService.closeStale`) for a shift opened on an earlier Ulaanbaatar day; once its till has sold nothing for 10 minutes (a cart paid across midnight is finished first) it closes it at the last second of its day (or at its last sale, if later) with no count, and sends SHIFT_CLOSED with `autoClosed: true`. The centre books the close with the cash as expected (no variance, as a close at the centre, ADR-0140), stores that as its count (the closed-shift CHECK holds) and marks it `pos_shifts.auto_closed` (migration `0196`, additive); such a shift carries no cash in the hand-in and refuses the shift «Батлах». A till that finds its shift from an earlier day waits on «… ээлжийг систем автоматаар хааж байна» instead of the forced close of ADR-0331 #4. A till's own close route stays for the test till and older clients.
3. **The hand-in shows each cashier's count; the organiser confirms it.** On «Тушаасан Бэлэн мөнгө» every cashier of the till-day shows their latest till count (amount, time, notes); it stands as their handed-in cash until confirmed. «Батлах» posts it through ADR-0339's typed cash (`PUT /pos/handins/cash`, the voucher at once); another amount is typed and confirmed the same way. A cashier with no count shows «Оруулаагүй». Only shifts closed with a count (before this change) still carry cash and their own «Батлах». The right `pos.handins.cash` is added to FLOOR_ORGANIZER.

## Consequences

- The till's books close once a day, just after midnight; until then the till party's cash account holds the confirmed vouchers without the day's close entry.
- A cashier who counts twice: the latest count is the one shown (every count is kept).
- Each cashier's slip shows only their own sales; the whole till's Z for the day is not printed at the till.

## 6. Whose cash an old counted shift is (owner 2026-12-12)

Before one shift a day, cashiers sharing a till closed the shift another had opened to hand in their own drawer, so the count stood under the opener (12-10 К1: К1-261210-Э3's 595,150 was another cashier's). `pos_shifts.cash_owner_user_id` (migration 0196, nullable; null = the shift's cashier) names whose cash a counted shift is; the floor organiser sets it in «Тушаасан бэлэн мөнгө» (`PUT /pos/handins/shifts/:id/cashier`, right `pos.handins.confirm`) to a cashier who sold at that till that day or back to the opener. No money moves and an existing hand-over voucher stays; only the per-cashier hand-in follows it.

## 7. The floor organiser posts the hand-in voucher

The hand-in voucher (a shift's «Батлах», a cashier's cash typed or confirmed) is posted for the floor organiser, who holds no finance right: `FinBooks.handinRecorder` lends `finance.payments.record` for that one call (and the void of a voucher it replaces), after the route has asked for `pos.handins.confirm` or `pos.handins.cash` — the same lending as ADR-0323 and ADR-0327.
