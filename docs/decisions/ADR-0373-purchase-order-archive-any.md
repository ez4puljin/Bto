# ADR-0373: Any purchase order may be archived

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-17 |
| Decider | Owner (2026-12-17, on «Худалдан авах захиалга»: «Захиалга архив хийх боломжтой болго», and the «Нийлүүлэгчид» column «хэрэггүй»); the rest are Claude's defaults, told to the owner |
| Amends | ADR-0118 #7 (only a received order, or one with nothing ordered, could be archived) |

## Context

The list holds test orders and orders that will never go further (left in «Бэлдэж», partly received). ADR-0118 #7 let a manager archive only an order received in full or with no line, and the button showed only then, so the owner found no way to archive the orders they wanted gone. The «Архив» filter on the list already existed.

## Decision

1. A holder of `procurement.orders.manage` archives any order not archived yet, in any status (`canArchive = manage && archivedAt IS NULL`); `PO_NOT_ARCHIVABLE` is no longer raised. «Архиваас гаргах» brings it back as it was.
2. Archiving deletes nothing and moves no stock, receipt or book: it sets `archived_at` / `archived_by` and writes an `ARCHIVE` audit row. A receipt already made from the order stays where it is.
3. An archived order is read-only (as before) and stops counting as ordered everywhere that reads open orders (reorder window, suggestions, the plan, stock-outs: all already filter `archived_at IS NULL`). So what it still owed is suggested again instead of being lost; if its goods arrive after all, they are received by hand or the order is brought back first.
4. Both directions ask in a small dialog on the order's page (`/procurement/orders/:id`) and on its detail table; the archive dialog says what the order stops doing.
5. The list drops the «Нийлүүлэгчид» column; the order's page still lists the suppliers, and search by number is unchanged.
