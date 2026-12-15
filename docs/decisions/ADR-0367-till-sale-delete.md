# ADR-0367: a till's sale is deleted at the office with a reason, for «Архив», nothing reversed

| | |
|---|---|
| Status | Accepted (owner 2026-12-15 chose to land it together with ADR-0362) |
| Date | 2026-12-15 |
| Decider | Owner (2026-12-15: «Кассын баримт устгал хийх боломжтой болго. Шалтгаан бичиж оруулдаг байна. Устгахад архив орж посын тулгалт дээр харагдахгүй болж, барааны үлдэгдэл ч өөрчлөлт ороогүй байна.»); the conditions below are Claude's defaults, told to the owner |
| Amends | ADR-0362 (a third kind in «Архив»), ADR-0063 (a posted till sale is immutable), ADR-0300 (a shift's close booked once) |

## Context

A till receipt rung up by mistake (twice, the wrong customer, a test) stayed in the day's sales, the hand-in comparison and the stock. A return books a second document. The owner wants the receipt gone, as ADR-0362 does for goods receipts: archived, absent from the till reconciliation, and the stock as if the sale had never happened (read as: the goods back where they were, with no movement row either way).

## Decision

1. **Right `pos.sales.delete`**, held by no role: the admin has it, and may tick it onto a position. `POST /pos/sales/:id/delete` with a `reason` (1–500 characters). «Устгах» on the sale's panel in «Супермаркет → Кассын баримт».
2. **One transaction, nothing reversed** (`PosSaleDeletionsService`):
   - The sale, its lines, tenders, points rows, shortfall rows and camera check leave their tables; its `stock_ledger` rows are deleted by `purge_pos_sale(id)` (SECURITY DEFINER, migration `0220_till_sale_delete`; `pos_tenders` and `pos_loyalty_entries` now use `forbid_update_delete_unless_purged`). The balances get the pieces back and a FIFO layer worth exactly what the sale took off (`source 'POS'`, the sale's id); a balance that was negative fills only its hole, as arriving stock does (ADR-0341).
   - The stock value document `STOCK/POS:<id>:…` leaves the books through `FinPurge`.
   - A member's points: the balance and lifetime spend lose what the sale earned and get back what it spent.
   - A QPay invoice it used is freed (`used_by_sale_id` NULL).
3. **A closed shift is booked again.** Its close document (`POS_SHIFT/<shift>`) is purged and booked again from the sales that stay, on the same day; the shift's stored totals, expected cash and variance follow. The counted cash stays (an automatic close counts the new expected), so a hand-over or hand-in already made still matches the drawer and the deleted sale's cash shows as a surplus; a receipt rung up by mistake whose money never came in turns the shortage it caused into nothing. Refused with `POS_SALE_HANDIN_SETTLED` only when the books paired the close's item with another document, `POS_SALE_PERIOD_CLOSED` in a closed month, `POS_SALE_DELETE_SHIFT_BOOKED` for a close booked through the journal façade (no till party).
4. **e-Barimt.** A receipt the tax office confirmed is added to `ebarimt_receipts` (source `POS_SALE/<id>`) with a cancellation PENDING; the store edge relays it as a wholesale cancellation (`DELETE /rest/receipt`, ADR-0185). A receipt confirmed after the deletion is cancelled when the edge reports it. Nothing else is sent anywhere.
5. **Money is not moved.** Card, QPay and transfer money stays paid; the dialog says so. Cash simply leaves the shift's expected cash.
6. **The edge never brings it back.** `pos_sale_tombstones` keeps the edge's key, the number and the receipt facts; a replay of that sale is answered as already accepted. The till's own history on the edge still lists it.
7. **«Архив»** gets kind `POS_SALE` with the whole copy (`payload.sale`, `payload.books`); deleting it there removes it for good, as ADR-0362 #3. `audit_log` keeps one `DELETE` line on `pos_sales`.
8. **Refused** (409) for what the delete would leave pointing at nothing or cannot take back by itself: a return (`POS_SALE_DELETE_RETURN`), a credit sale (`…_CREDIT`), vouchers (`…_VOUCHER`), a sale with returns (`…_RETURNED`), an expiry markdown line (`…_EXPIRY`), a shortfall adjusted in before ADR-0341 (`…_SHORTFALL`).

## Consequences

- Day reports, the hand-in comparison («Кассын тайлан») and the camera quota of that day change with no entry that says why; «Архив» and the audit line do.
- The number leaves a gap in the till's sequence.
- A sale's points that a member already spent elsewhere can leave the member's balance below zero.
