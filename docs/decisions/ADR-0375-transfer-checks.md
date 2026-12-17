# ADR-0375: The hall checks every transfer order's goods by barcode

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-17 |
| Decider | Owner (2026-12-17, thread «Хөдөлгөөний барааг худалдагчаар тулгуулж авах», and their answers the same day); the rest are Claude's defaults, told to the owner |
| Builds on | ADR-0125/0126 (transfer pipelines), ADR-0280 (pick batches), ADR-0314 (transfer corrections) |

## Context

Each department's seller sends transfer orders; the warehouses pick them in loads and carry each warehouse's goods to the hall, where several departments receive them. Until now the TRANSFER stage booked what the keeper prepared as arrived, and a shortfall was found later, if at all, and fixed with «Хөдөлгөөний засвар».

## Decision

1. Every part of a DELIVERED transfer order, one per source warehouse, delivered from `TRANSFER_CHECKS_FROM` (2026-12-17) on, is checked by the hall (`sales_transfer_checks`, migration 0228, one row per order and warehouse; `sales_transfer_check_lines` per product). A part prepared as nothing, and a line prepared as 0, need no check.
2. Any holder of `sales.transfers.check` with the hall in scope counts (owner: any seller of the hall). The staff app's «Цэс → Хөдөлгөөн тулгах» takes a finger Bluetooth scanner (keyboard input, the soft keyboard off): the first scan marks the sent quantity as arrived, a second opens the number to lower it or mark «Ирээгүй».
3. A count never passes what was sent (owner: no surplus), and a product the warehouse did not send is never counted (`TRANSFER_CHECK_NOT_ON_ORDER`): the screen says so, the keeper takes it back and brings the ordered one. An unknown barcode only says «олдоогүй».
4. «Батлах» turns every product not scanned into 0 («ирээгүй»). An equal count closes the part (DONE) and moves nothing. A shortfall waits (COUNTED) for the source warehouse's keeper (`sales.transfers.check` or `sales.orders.pick`, the warehouse in scope): «Зөрүүг батлах» posts it through `SalesTransferCorrectionsService.postInTx` (ADR-0314), the missing quantity going back to the warehouse's stock as a return push, and closes the part; «Дахин тулгуулах» sends it back to the hall with a reason (RETURNED).
5. Nothing is blocked by an unchecked part (owner): the web list «Агуулах → Хөдөлгөөний тулгалт» shows every open part, a part older than its day in red, and the floor organiser (FLOOR_ORGANIZER holds the right) follows it there.
6. `sales.transfers.check` goes to SELLER, WAREHOUSE, POS_CASHIER, POS_SUPERVISOR and FLOOR_ORGANIZER; positions not built on those roles get it ticked by the admin.

## Open

- The owner pointed out that one warehouse's load cannot go to the hall while the others of the same order are still picking (the TRANSFER stage needs the whole order PACKED). Whether each warehouse's part moves by itself is asked on a card; it is a separate change to the TRANSFER stage.
