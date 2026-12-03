# ADR-0280: «Ачилтаар бэлдэх» — orders of a stage picked and moved together as a batch

|           |                                                                                       |
| --------- | ------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                              |
| Date      | 2026-12-03                                                                            |
| Deciders  | Owner (2026-12-03: «… 10 захиалга орж ирэхэд Бараануудыг нэгтгэж байгаад Агуулах тус бүрт 1 захиалга бэлдэх … самбар дээр 10 захиалга нэгтгэсэн бол Цул нэг захиалга шиг харагддаг. Дотроо Захиалга № тус бүрээр байдаг … Хөдөлгөөний анх захиалга устдаггүй … олон захиалга нэгтгэж А4 цаасаар бэлдэхийг Ачилтаар бэлдэх гэж нэрлэ … Нэг бараа олон байвал А4 цаас нэг л мөр … Үндсэн гүйлгээ хийдэг stage дээр очиход доторхи захиалга тус бүрээр үндсэн борлуулалт нь хийгддэг»), Claude |
| Relates   | ADR-0056 (stages and actions), ADR-0125 (the TRANSFER stage), ADR-0126 (picking by warehouse), ADR-0129 (one stage at a time), ADR-0132 (the staff app's picking) |

## Context

The supermarket's sellers each send their section's transfer order. A keeper opens one order whose
goods lie in several warehouses and waits for the others; with ten orders the same product is
picked ten times. The owner wants the orders gathered, each warehouse picking its goods of all of
them at once from one A4 sheet, the gathered orders shown and moved on the board as one card, and
the stock posting still made per order. The reserving stage the owner asks for already exists: a
stage with the CONFIRM action («Нөөцлөнө») in a transfer pipeline reserves stock.

## Decision

1. Table `sales_pick_batches` (migration `0150_sales_pick_batches`): pipeline, creator, created,
   `dissolved_at` / `dissolved_by`; `REVOKE DELETE, TRUNCATE`. `sales_orders.batch_id` names the
   batch an order belongs to (null alone). The batch's number on screen is its id («Ачилт №12»).
2. A batch is made of 2 … 50 orders (`BATCH_LIMITS`) the caller sees, of one pipeline and one
   stage, not archived, in `BATCH_STATUSES` (DRAFT, CONFIRMED, PICKING, PACKED) and in no other
   batch; the caller needs the stage's MOVE right. Orders of the stage may be added later; an order
   may be taken out; a batch left with one order, or moved to a CANCEL stage, is dissolved. The
   orders are never deleted or merged: each keeps its lines, number, edits and history.
3. A batched order does not move alone (`ORDER_IN_BATCH`, 409), except to a CANCEL stage, and a
   cancel always takes the order out of its batch. `POST /sales-batches/:id/move` moves every
   order through the orders' own move (`SalesOrdersService.moveInTx`, one stage at a time as
   ADR-0129) in one transaction: the stage's action runs per order — CONFIRM reserves each, SALE
   issues each order's stock and invoice, TRANSFER moves each order's goods — and one refusal moves
   none; the problem's `params.orderNumber` names the order that stopped it.
4. Picking: `POST /sales-batches/:id/picks/:warehouseId/take` takes every order's part in that
   warehouse (a lead takes over another picker's); `…/pick` takes every line of those parts once
   (each orderer's share of a product) and picks each order's part through `pickInTx` — each
   order's goods into STAGING under its own document, its reservations consumed; an order is
   PACKED when it was its last part. `GET /sales-batches/:id` shows per warehouse each product once
   with the total and the shares; `GET /sales-batches/work` is the keeper's list in the staff app,
   where `GET /sales-picks` now carries `batchId` so a batched order is not shown alone.
5. The board shows a batch as one card (its orders inside, each opening its own panel, the
   warehouses' progress over all of them, the total), dragged or moved as one; the stage's «⋯»
   menu has «Ачилтаар бэлдэх». The A4 sheet (`/sales/batches/:id/print`, one page per warehouse)
   names the warehouse and who prepares it, numbers the orderers («1. А тасаг — Энхбаяр»), lists
   each product once in shelf order with the total and, under it, each orderer's share by number,
   an empty «Бэлдсэн» column and the signatures.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Merge the orders into one new order | The owner wants the originals kept and the posting per order; a merged order loses who ordered what |
| A batch-level pick document | Picking per order part already holds reservations, shelves and reopen; the batch only drives it |

## Consequences

A batch is a view and a driver over the orders: no stock or money row names it. The staff app
needs a new APK for the batch screen; until it is installed a keeper still sees each batched
order's part on its own and may pick it as before.

## Related

docs/modules/sales.md, ADR-0056, ADR-0125, ADR-0126, ADR-0129, ADR-0132.
