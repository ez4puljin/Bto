# ADR-0258: The reorder window's suggestion and decisions (smart ordering, phase 2)

|           |                                                                                  |
| --------- | -------------------------------------------------------------------------------- |
| Status    | Accepted                                                                         |
| Date      | 2026-11-30                                                                       |
| Deciders  | Owner (2026-11-30: the smart-ordering plan, phase 2), Claude                     |
| Relates   | ADR-0257 (the reorder window), ADR-0115, ADR-0118 (the order grid, stale saves)  |

## Context

ADR-0257 gave the buyer a read-only window of what is out or running low. Phase 2 of the owner's
plan lets the buyer act on each row without leaving it: a suggested quantity, and three decisions
— order it, not this time, never again — whose effect reaches the purchase order's grid.

## Decision

1. **The suggestion, over every location.** Goods come into the home warehouse and go on to the
   supermarket by transfer, so the quantity is suggested for the company whatever the page's scope:
   the ACTIVE wholesale and store locations summed.
   - Three named constants in `reorder-control.service.ts`: `REORDER_LEAD_DAYS` = 5 (delivery),
     `REORDER_CYCLE_DAYS` = 15 (to the next order), `REORDER_SAFETY_DAYS` = 7; ADR-0257's 12 days of
     attention is now `REORDER_LEAD_DAYS + REORDER_SAFETY_DAYS`; `REORDER_TARGET_DAYS` = 27.
   - Target = the window's sales (ADR-0257's three full months, transfers between the counted
     locations taken out) ÷ its days × 27; when the summed `product_locations.max_qty` of those
     locations is above 0, the target is that maximum instead.
   - Suggested = target − (available + on the way), never below 0, rounded **up** to whole units of
     the product's default purchase unit (`product_units.is_default_purchase`; the base unit when
     none is marked; read for the whole page in one statement by the catalog's
     `UnitConversionService.defaultPurchaseUnits`) and shown in that unit (column «Санал болгох
     тоо»). On the way counts every open order line, wherever its home.
2. **«Захиалах»** (right `procurement.orders.edit`). A dialog lists the open orders on which the
   product's main supplier stands in an editable status (`PO_EDITABLE_STATUSES`), orders not
   archived, newest first; the quantity starts as the suggestion in the default purchase unit and
   can be changed. Saving calls the order grid's own `saveLines` for the main supplier — the same
   rights, write scope, home, main-supplier and stale checks — sending the line the dialog showed as
   the previous value: a line that exists is shown and replaced, a line changed meanwhile is a
   conflict shown with its current value. `PUT /procurement/reorder/products/:productId/line`.
3. **«Энэ удаа захиалахгүй»** (edit right). The same order picker and a required reason
   («Шалтгаан», 1–300 characters). One row `purchase_order_skips` (order supplier, product, reason,
   who, when) under the grid's rule of who edits the cell, against the line the dialog showed; the
   product's line in that order is removed (audited as an ordered cell set to nothing). While the row
   stands, the grid row is not `editable` and shows «Захиалахгүй: <шалтгаан>»; `saveLines` refuses a
   quantity above 0 for it (refusal `SKIPPED`), and «Захиалах» answers 409 `PO_LINE_SKIPPED`.
   «Буцаах» (edit right, the same cell rule) deletes the row and opens the cell. While its order is
   open — supplier before «Орлого авсан», order not archived — the product leaves «Анхаарах бараа»
   and the «Дууссан» / «Дуусаж буй» views and their counts (the page answers `skipped` apart) and
   shows «Энэ удаа захиалахгүй» in «Бүгд». The history shows SKIPPED / UNSKIPPED with the reason.
4. **«Огт захиалахгүй»** (edit right). A required reason; one row `product_never_order` (product,
   reason, who, when). The product is never suggested and leaves every status view of the window. A
   second tab «Огт захиалахгүй бараа» (`GET /procurement/reorder/never`, read right) lists them with
   the reason, who and when, and every location's on hand, reserved and free with the total.
   «Сэргээх» (edit right) deletes the row.
5. **Deactivation.** «Идэвхгүй болгох» on that tab, for a holder of the edit right **and**
   `catalog.products.manage` (the product page's right), is enabled only when every location's on
   hand is 0. The server refuses with 409 `PRODUCT_HAS_STOCK` (`onHand`, `warehouses`) otherwise.
   The check and the change are one transaction (2026-11-30; first built as two): the catalog's
   `ProductBulkService.setStatusInTx` locks the product row FOR UPDATE as every product writer does,
   the balances of every location are read under that lock, and the same call sets the product
   INACTIVE and audits it (`setStatus` is that call in its own transaction).
   - **Why the product row.** Every stock posting inserts ledger rows (and, where stock first
     arrives, a balance row) that reference the product, so PostgreSQL holds `FOR KEY SHARE` on the
     product from that insert to the posting's commit, and `FOR KEY SHARE` waits for `FOR UPDATE`.
     A posting that inserted first makes the deactivation wait until it commits, and its stock is
     then seen and refused; a posting that comes later waits until the product is INACTIVE.
   - **No balance rows are locked.** A posting locks `warehouse_stock` before its ledger insert
     (architecture §5.3); taking those rows after the product would deadlock with a posting that
     holds them and waits for the product, so the product row alone is the meeting point.
   - **A posting after the deactivation.** `StockPostingService.post` does not check the product's
     status, so a sale return, a transfer, a count or an adjustment posted after the deactivation
     puts its stock on the INACTIVE product: the product page and this tab show the stock, and the
     product is made active again or its stock written off by hand.
   - **A goods receipt refuses an INACTIVE product** (owner 2026-11-30, «Идэвхгүй бараанд орлого
     авахыг хориглох уу?» → «Тийм, хоригло»). A line entered by hand for one, and the posting of a
     receipt whose arrived line (`qty_base` > 0) names one, are refused with 409
     `RECEIPT_PRODUCT_INACTIVE` (`productId`, `sku`, `name`). The posting reads the status under
     FOR SHARE in id order, after the pricing gate and the receipt's header and before the bins and
     stock rows of `StockPostingService.post` (the deactivation holds only the product, so no cycle):
     during a deactivation it waits and then sees INACTIVE; a deactivation during the posting waits
     and then sees its stock. A purchase order's expected line is still made empty; a draft holding
     an INACTIVE product stays editable, and the line marked «Ирээгүй» lets the rest post.
   The row stays on the list (shown «Идэвхгүй»), so a product made active again is still not
   suggested.
6. **Archived orders.** `saveLines` now refuses an archived order (409 `PO_NOT_EDITABLE`,
   `reason: 'ARCHIVED'`), and the grid shows its rows read-only; the skip and its undo refuse it too.
7. **Rights.** Viewing stays `procurement.orders.read` (the window, the dialogs' options, the never
   list); every decision takes `procurement.orders.edit`. Nothing about costs or prices.
8. **Data and audit.** Migration `0131_reorder_decisions` only adds the two tables. Every decision
   is audited in its transaction: `SKIP` / `UNSKIP purchase_order_suppliers` (product, reason),
   `CREATE` / `UPDATE` / `DELETE product_never_order`; the order's `updated_at` moves with a skip, so
   an open order page shows its yellow bar.
9. **The page.** Each row has a menu: «Захиалах», «Энэ удаа захиалахгүй», «Буцаах (<захиалга>)»
   when one stands, «Огт захиалахгүй». A dialog keeps a snapshot of its product outside the rows and
   reads its options once, so the 15-second refresh never sweeps it away.

## Follow-ups (named, not built)

- **Phase 3:** lead time, cycle and safety days per supplier, replacing the three constants.
- **Phase 4:** orders made from the suggestions in bulk (a whole supplier's suggestions at once).
- Whether a posting other than a goods receipt should refuse an INACTIVE product is open; a goods
  receipt does since 2026-11-30 (#5).

## Consequences

The buyer orders, skips or drops a product from the window itself; the order grid shows and
enforces a skip. The window's page reads, for its 100 rows, the balances and levels over every
location once more, and the default purchase units of the rows with a suggestion in one statement.
