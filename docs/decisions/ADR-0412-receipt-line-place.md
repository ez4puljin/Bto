# ADR-0412: A receipt line's place is chosen by hand; free goods from the first line

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-28 |
| Amends | ADR-0033 #2 and ADR-0099 #1 (a receipt line always went to its product's home), ADR-0103 and ADR-0156 (free goods only in the discounts' sheet), ADR-0401 #2 |

## Context

The owner, on «Шинэ орлого»: «орлого авахдаа дурын байршил сонгож авах боломжтой байна. бараа сонгоход үндсэн байршил автоматаар бөглөгдөнө гэхдээ гараар өөр байршил сонгох боломжтой байна». Until now the place was text, and goods that went elsewhere were posted to the home and moved afterwards with «Засах» (ADR-0336 #6). The same day, on a receipt of free goods only: the sheet that adds them opens only once a bought line exists, «шууд эхний барааг сонгохдоо л урамшууллын барааг авдаг болгох».

## Decision

1. **A line starts at its product's home and may name any active warehouse or store hall.** The choice is the line's alone: the home stays. A product without a home still takes the named place as its home. TRANSIT and vehicles are refused (`WAREHOUSE_KIND_NOT_ALLOWED`).
2. **A draft's line can be moved the same way** (`PATCH /receipt-lines/:id` `warehouseId`), neither out of nor into a warehouse whose keeper has confirmed. Its quantity, price and check stay.
3. **The posting no longer compares a line with the home**, so `PRODUCT_NOT_IN_WAREHOUSE` never comes from a receipt. In its place (Claude's choice) a line away from its home is coloured on the draft, and «Батлах» lists those lines before it goes on: this also shows a home changed since the line was entered.
4. **«Урамшуулал» is a tick on the line entry**, for cost holders, from the first line of a new receipt on. It is off again for the next product, so that a bought one is never costed at zero unseen (Claude's choice). Free goods stand among the draft's lines with their mark and still in the discounts' sheet.
5. Transfers, moves and adjustments keep the home rule. Every keeper still confirms only their own warehouses, so a line sent to a hall waits for whoever may write there.

## Consequences

No migration, no new right. Orders and the apps still sell a product from its home: goods received elsewhere are not sold from there until they are moved. The photo reading, the import and a purchase order's receipt name no place and keep going to the home. Tests: `receipt-line-location.int-spec.ts`, `receipts.int-spec.ts`, `receipts-pages.test.tsx`.

## Related

ADR-0033, ADR-0099, ADR-0103, ADR-0115, ADR-0156, ADR-0336, ADR-0401.
