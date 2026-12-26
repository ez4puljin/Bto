# ADR-0307: Supermarket receiving days, matched per supplier, and a price review for falling or unruled prices

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-09 |
| Deciders | Owner (2026-12-09 «Заалны зохион байгуулагч Бараа хүлээн авалт үүсгэнэ … Худалдагч нар … нийлүүлэгч тус бүрээр бүлэглэгдэн … Тулгасан гэж тэмдэглэнэ … Тулгасан болмогц орлого автоматаар … Үнэ өссөн бол шууд үнэ өснө, буурсан болон үнийн тохиргоогүй бол үнэ хянах цонх руу», card «Бүх орлогод»), Claude (a project thread) |
| Amends | ADR-0272 (store receivings), ADR-0287 (prices from receipts) |

## Context

ADR-0272 lets one seller write one supplier's delivery note in the staff app, submit it with a photo, and the hall organizer approve it. In the store several sellers unload several suppliers at once, the organizer checks each supplier's total against the supplier's own note, and the owner wants to see who receives and who is corrected. ADR-0287 moved every sale price with the receipt, down as well as up.

## Decision

1. **A receiving day** (`store_receiving_batches`, migration 0168): the organizer (`inventory.store_receivings.approve`) opens it on `/pos/receivings` with a date, a supermarket location (any STORE warehouse) and a note. `OPEN → CLOSED | CANCELLED`, never deleted.
2. **Per supplier** a day holds at most one OPEN note (`store_receivings.batch_id`, partial unique index). Sellers open the day in the staff app, choose a supplier (the note is created or joined) and scan lines; every line records who entered it (`entered_by`). Several sellers write the same note at once; a note in a day needs no photo and is not submitted.
3. **«Тулгасан»**: the organizer compares the supplier's total amount and quantity with the paper and presses it; that is ADR-0272's approval, the receipt is posted at the day's location at once.
4. **Corrections**: when anyone but the line's author changes or deletes it, a row goes to `store_receiving_line_corrections` (append-only) and the line's `correction_count` grows.
5. **Daily numbers per person** (`store_receiving_staff_daily`, user × Ulaanbaatar date): lines, quantity and amount matched for each author, lines corrected and corrections, suppliers matched for the organizer; added in the matching transaction. They feed the month's charts on `/pos/receivings` («Гүйцэтгэл») and a later KPI system.
6. **Prices on every receipt** (card «Бүх орлогод»): a supplier rule that raises the sale price applies at once; a price that would fall is not applied (`base_price_events` SKIPPED, reason `PRICE_DECREASE`, proposed price kept), and a product without a rule stays `RULE_NOT_CONFIGURED` as before. Both wait in «Үнэ → Үнэ хянах» (`/pricing/reviews`, `pricing.prices.manage`): accept the proposed price, set another, or keep the current one; the answer is `price_reviews` (one per event, append-only). Only the newest event of a product is pending.
7. A day closes only when no supplier note is still OPEN; cancelling cancels its OPEN notes.

## Consequences

- ADR-0272's single notes stay as they were (photo, submit, return) for notes outside a day.
- Prices no longer fall by themselves; the price clerk must work the review list.

## Amendment 2026-12-09 (owner «Одоо болохоор хүлээн авалт руу ороод нийлүүлэгч сонгож байгаа нь буруу байна. Уншсан бараанууд нь автоматаар нийлүүлэгчээр ангилагдаад явна»)

- #2 changes: the seller does not choose a supplier. In the staff app the day itself is the scan screen; `POST /store-receiving-batches/:id/lines` puts the line under the supplier the product is already under in this day, else its main (active) supplier, else the day's «Нийлүүлэгч тодорхойгүй» goods: a store receiving with `supplier_id` NULL (migration 0173; at most one OPEN per day; only a day's receiving may lack a supplier, and it cannot be matched, `STORE_RECEIVING_NO_SUPPLIER`).
- A line of an OPEN supplier moves to another supplier (`POST /store-receiving-batches/:id/lines/:lineId/move`, sellers and the organizer, app and web); a product with no supplier links at all gets the chosen one as its main supplier, so its next delivery groups by itself. A move is not a correction.

## Amendment 2026-12-26 (ADR-0403)

- #2 changes: a supplier may have several OPEN notes in a day, the organizer moves ticked goods and whole notes, and a hall may be given to positions.
