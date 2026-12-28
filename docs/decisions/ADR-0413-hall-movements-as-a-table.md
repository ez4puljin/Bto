# ADR-0413: the hall movements are a table of warehouses, and end by themselves

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-28 |
| Decider | Owner (2026-12-28 «Хөдөлгөөний самбар дээр хүн захиалга гараар зөөдөг ийм загвар бараг хэрэггүй юм шиг санагдаж байна. Чи хамгийн шилдэг саналыг гаргаж хий»; «барааг бэлтгэсэн тоогоор баталсан бол тухайн агуулахын принтерээс шууд эцсийн хөдөлгөөний баримт хэвлэгддэг, бусад агуулахын барааг хүлээхгүй»; «Үндсэн ачилтаар илгээсэн захиалгыг агуулах ахлах ачилт болгон хэвлэх … 80мм бол тухайн агуулах printer дээр … эсвэл өөрийн А4 Printer»; «захиалга өгсөн хүн хүнээр барааг ангилагдсан байдлаар хэвлэгддэг»); where the final document prints, one batch per hall and every waiting order ticked are Claude's defaults |
| Migration | `0259_transfer_paper_batches` (only adds) |
| Amends | ADR-0411 #3 (where the movement document prints), #7 (the last move is a person's press no more); ADR-0399 #2 (a TRANSFER stage is entered by itself here); ADR-0280 (a batch's movement document) |

## Context

- On a transfer board a person moved cards over stages: gather a batch, print, move, wait for every warehouse, move into «Шилжүүлэх», print. The stock itself already goes to the hall per warehouse when that warehouse confirms its count (ADR-0376), so the last moves carried nothing but the card.
- What the lead needs to see is a matrix: which movement, which warehouse, how far. A column of stages hides it inside cards.
- A batch printed one movement document per order and warehouse: ten orders, forty papers.

## Decision

1. **The board of a TRANSFER pipeline is a table.** A row is an urgent order or a batch («Ачилт №N»), a column a warehouse with its printer's state, a cell how that warehouse stands: pick list printed or not and why, being prepared, moved. Nothing is dragged. `GET /sales-boards/transfers` answers every TRANSFER pipeline the caller sees at once; the web narrows it to a hall, a person, a number. The list view, and the boards of sales, stay as they were. Since 2026-12-28 (owner: urgent orders and the load are run in separate windows) the web shows it as two windows, «Ачилт» and «Яаралтай», each with its own address.
2. **One press sends the main load.** The orders no warehouse has yet wait beside the table, all ticked. «Ачилт болгож хэвлэх» (`POST /sales-boards/transfers/dispatch`) in one transaction confirms the drafts, makes one batch a hall (an order alone, and an urgent one, goes without a batch; over fifty orders of a hall make several), puts the cards on the printed stage and asks for every warehouse's pick list: at the warehouse's 80 mm printer, or on the lead's A4 printer. All or none; an order already sent is refused with `TRANSFER_SENT_ALREADY`. The caller needs the right to move into the stages it passes.
3. **A warehouse's movement document prints where its pick list printed**, the moment the warehouse confirms, without waiting for the others. An urgent order's always prints at the warehouse. What a printer does not print falls to the lead as before (ADR-0411 #5).
4. **A batch leaves a warehouse on one document**, its goods grouped by the person who ordered them (`movementByOrderer`, shared by the api and the web). The door lock's barcode is the first of its orders' numbers. The pick list stays summed per product (ADR-0280).
5. **A movement ends by itself.** When the last warehouse of an order (or of a batch) is done, the same transaction makes the order DELIVERED and puts its card on the pipeline's next TRANSFER stage, marked `auto`. A batch ends as one. A movement that was ready before this decision shows «Дуусгах».

## Consequences

- Goods confirmed wrongly are corrected with «Хөдөлгөөний засвар» (ADR-0314): there is no moment between the last count and the end in which the card stands ready. Before, a part already in the hall could not be reopened either (ADR-0376).
- A hall may order a product again as soon as the last count is in (ADR-0330 counts open orders only).
- A pipeline without a TRANSFER stage ahead does not end by itself; its card stays, as before.
- `transfer_papers.batch_id` names a batch's paper; `order_id` stays filled (the first order), so an earlier version of the api still reads the row.
- Automatic orders have no person: their group is «Автомат захиалга».

## Related

ADR-0280, ADR-0376, ADR-0381, ADR-0399, ADR-0410, ADR-0411; `docs/modules/sales.md`, `docs/modules/printing.md`.
