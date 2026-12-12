# ADR-0347: A goods receipt's payable is its lines'; the delivery note's amount is no longer typed or checked

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-12 |
| Decider | Owner (2026-12-12, on R-20261210-0084, offered «make it optional» or «remove it»: «Бүр авч хаях») |
| Supersedes | ADR-0115 #6 and #7 for the note's amount (the 1₮ check against `note_total_amount`) |

## Context

ADR-0115 made every receipt carry the delivery note's pieces and amount, and refused the
accountant's price check when the payable (Σ line amounts less discounts) lay more than 1₮ from the
typed amount (`RECEIPT_NOTE_AMOUNT_MISMATCH`). In use the typed amount was a second figure beside the
lines that people misread (R-20261211-0008: typed before a 3% note discount; R-20261210-0084: typed
250,003,900₮ against lines of 246,868,300₮) and it blocked «Үнэ батлах». The owner chose to remove
it altogether.

## Decision

1. **No note amount on screen.** The receipt window's «Падааны дүн» field, the price check's
   «Падааны нийт дүн» field with its match badge, and the purchase order's per-supplier
   «Падааны дүн» field are gone. The price check shows «Өглөг» as typed now (lines less discounts,
   with the gross and the discount when there is one).
2. **No check.** Posting requires only the note's pieces (`RECEIPT_NOTE_MISSING` names
   `noteTotalQty` only; the pieces check stays). The price check never refuses on the amount: the
   costing sets `note_total_amount` to the payable it books, so the column stays coherent for old
   readers. `RECEIPT_NOTE_AMOUNT_MISMATCH` is no longer raised (the code stays in the list).
3. **Lists and reports.** A posted receipt still waiting for its price check counts at its lines'
   typed amounts (the receipts list already did; the payables by day, ADR-0168/0170, now do too),
   never at a typed note amount.
4. **No migration.** `goods_receipts.note_total_amount` stays; the API still accepts
   `noteTotalAmount` on create, update and costs and ignores it in the check. Existing receipts that
   hold a typed amount (R-20261210-0084) are approved on their lines.

## Consequences

- A wrong price or a missed line on a large note is no longer caught by a typed total: the
  accountant compares the lines with the paper.
- Dropping the column and the request field is a later two-step change (ADR-0298), not needed now.

## Related

ADR-0115, ADR-0103, ADR-0168, ADR-0170, ADR-0336.
