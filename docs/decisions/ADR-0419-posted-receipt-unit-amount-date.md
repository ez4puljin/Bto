# ADR-0419: a posted receipt's unit, amount and date are corrected in place, and every edit says why

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-28 |
| Decider | Owner (2026-12-28 «хайрцаг нэгжээр авсан орлогыг нэгжийг ширхэг болгож засах боломжтой болго. Мөн ямар ч өртөг баталсан орлогоны огноо засах өөрчлөх боломжтой болго»; «нийт дүн энд харагддаг байх. Мөн барааны мөр дээр тоо ширхэг болон нийт дүнг оруулахад нэгж үнэ шууд бодогддог байх»; «засварын шалтгаан заавал бичдэг болгох»); #2, #5 and #6 are Claude's defaults |
| Migration | `0263_receipt_redated` (functions only; nothing in the data changes) |
| Amends | ADR-0336 (an edit kept the line's unit, its reason was optional), ADR-0326 (posted entries never change: their day now may, for a receipt's own documents) |

## Context

«Засах» on a posted receipt (ADR-0336) changed the count, the price and the place of a line, never its
unit, though a delivery typed in boxes is sold and counted in pieces, and some receipts hold pieces
typed as boxes. The date could change only before the prices were confirmed, because the supplier's
bill is booked by it. The accountant types a note's line as a count and an amount, and the editor had
only the price per unit.

## Decision

1. A line may be written in any current unit of its product. The API returns them (`units`).
2. Another unit means one of two things, and the editor says which: the same goods counted otherwise
   (20 boxes are 600 pieces: the count is converted, the default), or only the unit was wrong (3,960
   boxes were 3,960 pieces: the number stays, the stock changes). In both the line's amount stays; for
   any other count the price per base unit stays.
3. The same goods at the same amount in the same place change on the line's own row: no ledger row, no
   cost, no booking, no price review. The history says `UNIT`. Anything else goes the way of ADR-0336.
4. A line takes its whole amount (`amount`, cost holders) instead of a price: it is kept to the tugrik
   and the price per unit is its rounded share. Both at once are refused.
5. The date changes after the prices are confirmed too. The bill and its re-costings move with it
   (`FinRedate`, `fin.redate_documents`): document, entry, period, open item and due date; amounts,
   accounts, numbers, payments and pairings stay, nothing is reversed. The entries take the new day
   when its month is open and its rules name the accounts they stand on, else the receipt's own day
   (as the first booking does), else they stay. The stock's own dates do not move.
6. No day after today; and nothing moves while one of the documents lies in a closed month
   (`RECEIPT_DATE_PERIOD_CLOSED`): the month is reopened first.
7. The reason is required for every edit, in the API and on the screen.
8. The editor's foot shows the count, the amount, the discount and the payable as they are typed.

## Consequences

The journal is still append-only for amounts and accounts; the guard lets the date columns change only
inside `fin.redate_documents`. The company's VAT rate is read again only when it differs between the
two dates; the receipt is then costed again.
