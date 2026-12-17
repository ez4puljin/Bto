# ADR-0376: A transfer order's warehouse part goes into the hall when it is done

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-17 |
| Decider | Owner (2026-12-17, card «Нэг агуулахын ачилт дуусмагц бараа нь зааланд шилжих үү?» → «Агуулах бүр тусдаа шилжинэ», after «Нярав ачилтаа зөөх гэхэд бусад агуулахын ачилт дуусаагүй байдаг»); the rest are Claude's defaults |
| Amends | ADR-0125/0126 (the TRANSFER stage moves the whole PACKED order), ADR-0375 |

## Context

A transfer order's lines ship from several warehouses. The TRANSFER stage needs the whole order PACKED, so a warehouse that finished its load could not hand its goods to the hall, and the hall could not check them, until every other warehouse finished.

## Decision

1. When a warehouse's part of an order of a TRANSFER pipeline is confirmed (DONE), its picked goods leave that warehouse's STAGING into the pipeline's hall at once, in one received push noted with the order's number (as the stage does), its lines' `qty_delivered` take the picked counts, and the part keeps the push (`sales_order_picks.transfer_id`, `transferred_at`, migration `0229_transfer_part_push`, additive). A part that sent nothing pushes nothing.
2. The order's status is unchanged by it (PICKING, then PACKED when the last part is done); moving the card to the TRANSFER stage pushes only parts without a push (orders picked before this change) and marks the order DELIVERED, leaving the pushed lines' delivered counts as they are (a correction may have changed them).
3. A pushed part is in the hall: reopening it, an edit of its lines and cancelling the order are refused (`PICK_PART_TRANSFERRED`); a difference is corrected by the hall's check (ADR-0375) or «Хөдөлгөөний засвар» (ADR-0314), which now accept an order whose parts arrived before it was DELIVERED.
4. The hall's check list shows a part from the moment it arrived (`transferred_at`, else the order's `delivered_at`); a part not yet arrived is not listed.
