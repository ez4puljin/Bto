# ADR-0357: An order's lines move to their product's new home warehouse

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-14 |
| Decider | Owner (2026-12-14, «20261214_0071 анх захиалга орж ирэхдээ тухайн барааны байршил жижиглэн архи байсан. Энэ нь буруу байсныг Барааны бүртгэл рүү орж байршил Архи ус ундаа болгосон. Одоо захиалга дээр бэлдэх байршилыг барааны шинэчлэгдсэн байршлаас бэлдэх боломжтой байдаг болго») |
| Builds on | ADR-0055 #3 (a line ships from its product's home), ADR-0175 (line edits), ADR-0316 (whole-order reservation) |

## Context

A line takes its product's home warehouse when the order is written. When a home is found wrong
and corrected on the product, the open orders keep the old warehouse: the wrong keeper sees the
line and the reservation stays there. Until now the only way out was the admin's whole-order save
(`PUT /sales-orders/:id`), which also prices the order again at today's prices.

## Decision

1. `POST /sales-orders/:id/rehome` `{ expectedUpdatedAt, lineIds }` moves the lines whose
   product's current home differs from the line's warehouse (all of them when `lineIds` is empty)
   to that home. Quantity, first quantity, unit and frozen prices stay; the order's total does not
   move. Nothing waiting answers 422 `lineIds/rehome`; a stale read 409 `ORDER_CHANGED`.
2. Only while the order is reserved or picked (`LINE_EDIT_STATUSES`), by the office
   (`sales.orders.manage` / `sales.boards.manage`) or a warehouse lead (`sales.orders.pickLead`).
   A plain keeper may not: it moves work to another warehouse.
3. A confirmed (DONE) part of the old or the new warehouse is unpicked first (goods back on their
   shelves, the UNPICKED version as before); a moved line loses its picked counts. Reservations are
   replaced for every part not confirmed, so the reservation moves with the line; the parts follow
   the lines (`syncInTx`, an emptied part goes), the order settles.
4. The move is one version of the order's history with `kind: 'MOVED'`, `fromWarehouseId` →
   `warehouseId` per line («… бэлдэх байршил Жижиглэн Архи → Архи ус ундаа»), and an audit row.
5. Nothing moves by itself when a product's home changes: the office sees «N барааны байршил
   өөрчлөгдсөн» with the button «Шинэ байршлаас бэлдэх» on the order's «Бараа» tab and in the
   board's «Засвар», and chooses. A draft still takes the current home at submit.

## Consequences

- No migration; the staff app needs no new build (it reads the moved line like any other).
- A keeper of the old warehouse no longer sees the line; one of the new warehouse does.
