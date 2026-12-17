# Module `procurement` — contract

Status: **built** as slice 1 (ADR-0115, migration `0052_procurement`, 2026-10-29) and slice 1b (ADR-0118, migration `0055_po_detail`, 2026-10-29, branch `claude/slice1b-order-detail`) of the approved order of work (`docs/workflows.md` §3, §4 and §7). It brings delivery 8 forward in part:
- **Built:** purchase orders by supplier with seven statuses, the order's detail page as in Butenorgil (every supplier's products in one table, every stage's columns side by side), receiving against the order, the price check, the history screen, the order's Excel, archiving.
- **Built 2026-11-30 (ADR-0257):** «Захиалах барааны хяналт», the buyer's reorder window over every location (smart ordering, phase 1).
- **Built 2026-11-30 (ADR-0258, migration `0131_reorder_decisions`):** the window's suggested quantity and its three decisions — «Захиалах», «Энэ удаа захиалахгүй», «Огт захиалахгүй» — reaching the order grid (smart ordering, phase 2).
- **Built 2026-11-30 (ADR-0260, no migration):** smart ordering phase 4 — «Анхааруулга» on the reorder window (sold out, late deliveries, a sudden rise of sales, too much stock, a supermarket short of what a wholesale location has free, and the suppliers over their plan for price readers), computed live, with the menu's badge; «Саналыг захиалгад нэмэх», a supplier's suggestions into one open order in one request through the grid's save.
- **Built 2026-11-30 (ADR-0266, migration `0137_supplier_order_rules`, `0169_po_buyers_and_trips`):** a smarter reorder window — a rolling 90 days divided by the days in stock, a recent trend and last year's season, each supplier's learned lead, cycle and safety, «Дуусаж буй» counting what is on the way, sales before the maximum, a supplier's minimum order and the money in the bulk add, the alert «Нийлүүлэгчгүй бараа».
- **Built 2026-11-30 (ADR-0259, migration `0132_delivery_and_plans`):** smart ordering phase 3 — «Хүргэх огноо, цаг» per supplier of an order with «Хоцорсон», the truck chosen with it and the truck's weight for the day, each supplier's lead days learned from its deliveries feeding the reorder window, and «Худалдан авалтын төлөвлөгөө» (a monthly plan per supplier with its fulfilment).
- **Not built yet:** smart ordering phase 4 (bulk orders from the suggestions), supplier price history.

The work is walked by the owner on the development environment only; no real business transaction enters Bto during the trial.

**Code.**
- API: `apps/api/src/modules/procurement/`; the statuses, column groups, history kinds and box arithmetic in `packages/shared/src/procurement`.
- Web: `apps/web/src/features/procurement/` (`orders-pages.tsx` the list, the create dialog and the print; `order-detail-page.tsx`, `order-table.tsx`, `order-header.tsx`, `order-edits.ts` the detail page; `order-history-page.tsx`). The keeper's scanner screen and the receipt window belong to inventory (`apps/web/src/features/inventory/receipt-receive-page.tsx`, `receipt-form.tsx`).

**Dependencies.** procurement depends on `identity`, `partners`, `catalog` and `inventory`, each through its `index.ts` (MODULE_DEPS). Only `ebarimt-check` imports procurement, for `SupplierOrderersService.changes` (ADR-0170); inventory declares the `RECEIPT_PROGRESS` hook and procurement binds it. Counts and prices typed on the order page go through inventory's own services (`ReceiptsService.countLineInTx`, `PUT /receipts/:id/costs`); the history reads identity's `AuditQueryService`.

## 1. Owner's answers behind the design

The scope is in `docs/workflows.md` §4 (slice 1, four question rounds of 2026-10-29) and §7 (slice 1b, the owner's guide of Butenorgil's menu compared with slice 1, every item decided 2026-10-29). In short:

**Ordering.** Orders are grouped by **supplier**; one order holds **several suppliers**, each with its own status (the order shows the lowest); each supplier has **one orderer**; the grid lists the supplier's **main** products; the sales columns count **every outflow from the warehouse** (sales less returns plus transfers to supermarkets).

**Statuses and editing.** Бэлдэж → Илгээсэн → **Ачигдаж байна** → Замд → Ирсэн are moved by the orderer or a manager; «Ирсэн» makes the draft receipt; the keepers' confirmation sets «Нягтлан шалгаж»; the accountant's price confirmation sets «Орлого авсан». The **shipped quantities** are typed at «Ачигдаж байна»; receiving then expects the shipped quantity (the ordered one where none was typed). Quantities change until «Ирсэн» for the orderer and managers; keepers only in «Бэлдэж», only their warehouse's products. Partial arrival **closes** the line (no backorders).

**Receiving and checks.** The note's **pieces** are checked at the keeper's confirmation and its **amount** at the accountant's, within 1₮; goods not on the order are **added** as lines; **each warehouse's keeper confirms their own lines** (one receipt, one number, one payable; stock in at the last confirmation); the arrived quantity **starts empty**, typed as **boxes × loose pieces** with a **note** on a difference.

**The page.** The list opens the detail page directly; header with the statuses as circles, «Хадгалах», «Хэвлэх», «Түүх», «Excel», one step back; a yellow bar when another user changed the order (never an automatic refresh while typing); filters supplier / warehouse / search / «Захиалах ёстой» / «Зөвхөн захиалсан» / «Багана»; a history screen; the order's Excel; archiving. Not in: the dashboard, trucks, the «Ороогүй бараа» basket, a supervisor role, other suppliers' products in a group, store orders from suppliers.

**Menu.** A «Татан авалт» group inside «Агуулах».

## 2. Owned tables (migrations `0052_procurement`, `0055_po_detail`, `0056_po_loads`, `0057_po_load_lines`, `0131_reorder_decisions`, `0132_delivery_and_plans`, `0137_supplier_order_rules`)

| Table | What | Guards |
|---|---|---|
| `purchase_orders` | One order, numbered at creation `PO-YYYY-NNNNNN` (`NumberingService`, scope `PO`, Ulaanbaatar year). Holds `order_date`, `note`, `status` (the lowest supplier status, refreshed in every transaction that moves a supplier), `archived_at` / `archived_by` (ADR-0118 #5). | Number unique; status CHECK (seven values); note ≤ 500; index `(archived_at, id)`; `REVOKE DELETE, TRUNCATE` |
| `purchase_order_suppliers` | A supplier inside an order: `status`, `receipt_id` (the draft or posted goods receipt from «Ирсэн» on) and `status_changed_at/by`; `expected_delivery_at` («Хүргэх огноо, цаг», ADR-0259); `sent_at` / `arrived_at` (stamped by the moves into «Илгээсэн» / «Ирсэн», cleared by the step back; the lead time). | (order, supplier) unique; `receipt_id` unique; CHECK `receipt_id IS NOT NULL ⇔ status ∈ {ARRIVED, ACCOUNTING, RECEIVED}`; deleted only by `removeSupplier` in «Бэлдэж» |
| `purchase_order_lines` | An ordered product: `product_unit_id`, `qty`, `factor_snapshot`, `qty_base`, `shipped_qty` (in the line's unit; NULL until typed, 0 = not shipped), `updated_by/at`. | (order supplier, product) unique; qty > 0 (a zero deletes the row); `shipped_qty IS NULL OR ≥ 0` |
| `supplier_orderers` | The orderer of a supplier, by user. | Primary key on the supplier; index on the user |
| `supplier_orderer_history` | Every change of a supplier's orderer with its date (ADR-0170, migration `0086_ebarimt_review`); user NULL: none. Those standing at the migration are its first rows, dated 2000-01-01. Append-only: role app holds no UPDATE or DELETE (`0087_ebarimt_history_guard`). | Index on supplier, date, id |
| `trucks` | A company truck (ADR-0121): `name`, `plate`, `capacity_kg`, `is_active`. Kept by managers on «Машинууд» (`/procurement/trucks`, ADR-0122) and from the order's «Шинэ машин…» dialog; a deactivated truck keeps its name on the loads it carries. | Name unique and 1–80; plate NULL or 1–20; capacity NULL or > 0 |
| `purchase_order_loads` | A truck named on an order (ADR-0121): `order_id`, `truck_id`, `trip` (ADR-0308: the same truck again is its next trip), `note`, `created_by`. Removing one deletes its load lines (what rode on it is unassigned again). | (order, truck, trip) unique; trip 1–20; note NULL or 1–300 |
| `procurement_buyers` | «Захиалагчид» (ADR-0308): `user_id`, `created_by`, `created_at`; the people a supplier's orderer is chosen from (empty: every holder of the edit right). | Primary key on the user |
| `purchase_order_load_lines` | A quantity of one order line on one load (ADR-0122), in the line's own unit: `load_id`, `line_id`, `qty`, `created_by`. The sum over a line's loads never exceeds its ordered quantity (checked by `OrderLoadsService.setLines`, `PO_LOAD_OVER`). | (load, line) unique; qty > 0; index on the line |
| `purchase_order_skips` | «Энэ удаа захиалахгүй» (ADR-0258): `order_supplier_id`, `product_id`, `reason`, `created_by`, `created_at`. While it stands the product's line there is empty and its cell locked; deleted by «Буцаах» and with its supplier by `removeSupplier`. | Primary key (order supplier, product); reason 1–300; index on the product |
| `purchase_plans` | «Худалдан авалтын төлөвлөгөө» (ADR-0259): `supplier_id`, `month` (`YYYY-MM`), `amount`, `created_by/at`, `updated_by/at`. | Primary key (supplier, month); month CHECK; amount ≥ 0; index on the month |
| `supplier_order_rules` | A supplier's smallest order (ADR-0266): `supplier_id`, `min_order_amount`, `created_by/at`, `updated_by/at`; typed in «Худалдан авалтын төлөвлөгөө»'s «Доод захиалга», any month. | Primary key on the supplier; amount ≥ 0; a removal deletes the row |
| `product_never_order` | «Огт захиалахгүй» (ADR-0258): `product_id`, `reason`, `created_by`, `created_at`; the product leaves the reorder window. Deleted by «Сэргээх». | Primary key on the product; reason 1–300 |
| `purchase_order_invoice_checks` | The AI's reading of a supplier's invoice photo (ADR-0122): `order_supplier_id`, `file_id` (identity's `files`, kind `procurement.invoice_image`, private), `status` PENDING / DONE / FAILED, `model`, `invoice_total`, `ordered_total` (the order's estimate for the supplier at the time), `result` (the structured comparison), `error_reason`, `created_by`, `finished_at`. The prompt and the raw answer are never stored. | status CHECK; index on the supplier row |

A supplier rides on zero, one or several loads by its lines (ADR-0122; ADR-0121's `purchase_order_suppliers.load_id` went with `0057`): the detail's supplier carries `loadIds[]` and `loadedBoxes`.

Inventory's side of the same migrations is listed in `docs/modules/inventory.md`: the receipt lines' `expected_qty`, `checked_at` and `note`; the receipts' note totals, photo and origin; `goods_receipt_confirmations`.

## 3. Public API (`modules/procurement/index.ts`)

| Export | Use |
|---|---|
| `ProcurementModule` | The services below. Binds inventory's `RECEIPT_PROGRESS` to `OrderProgressService`, so a supplier follows its receipt in the receipt's transaction. |
| `ProcurementHttpModule` | The controllers (api only). |
| `SupplierOrderersService`, `SupplierOrdererChange` | `changes`, for `ebarimt-check` (ADR-0170). |

Services (the rest are not exported beyond the module):

**`PurchaseOrdersService`**
- `create`, `update` (the note), `addSuppliers`, `removeSupplier`;
- `move` (one step forward or back);
- `archive`, `unarchive`: any order not archived yet, in any status (ADR-0373); an archived order is read-only and stops counting as ordered;
- `get`, `list`, `version`;
- `refreshStatus(tx, orderId)`.

**`PurchaseOrderGridService`**
- `rows`: a supplier's page of the detail table, a keyset page of 200 over its main products by name, with the sales months, the receipt line and the caller's rights;
- `saveLines`: the changed ordered (`ORDERED`) and shipped (`SHIPPED`) cells, against the values they had when the page opened; an archived order is refused, a skipped product's quantity above 0 is refused `SKIPPED` (ADR-0258);
- `saveArrivals`: the counts typed on the page, through `ReceiptsService.countLineInTx`;
- `sheets`: the print; `exportLines`: the order's Excel rows.

**`OrderHistoryService`**
- `list`: the order's history over the audit rows; `workbook`: the same as one sheet.

**`SupplierOrderersService`**
- `get`, `candidates` (active holders of `procurement.orders.edit`), `set` (notes a change in `supplier_orderer_history`), `changes` (every change, oldest first; read by `ebarimt-check`).

**`ReorderControlService`** (ADR-0257)
- `window`: the window over a scope before its status filter and paging — every product's figures, its raw cells per location, homes, main suppliers, skips, leads (ADR-0260: the alerts and the bulk add read it); `list`: that window filtered, ordered (`byAttention`) and paged by 100, with the per-location breakdown; `productIds` limits it to an alert line's products;
- sales from inventory's `StockQueryService.outflowWithTransfersOf`; over several locations a transfer whose source and destination are both in the scope is taken out (the store's till sale counts it), one location keeps its own outflow;
- `onTheWay`: Σ base quantity per product on open purchase orders (PREPARING … IN_TRANSIT, not archived; shipped × factor once typed at SHIPPING / IN_TRANSIT);
- the sales window (ADR-0266): `salesWindow(now)` — the last `REORDER_SALES_DAYS` = 90 business days ending yesterday, the recent `REORDER_RECENT_DAYS` = 28, the same 90 days a year ago and the 30 after them; inventory's `stockedDaysOf` gives the days in stock; `salesRateOf` divides by max(days in stock, 14) and multiplies by trend (recent vs whole, weight 0.5) × season (last year's next 30 days vs its window, with ≥ 10 sold), each within 0.5 … 3 (`rate` on the row);
- each product takes its main supplier's learned lead, cycle and safety (ADR-0266; defaults 5, 15, 7): `attentionDaysOf(lead)` = lead + safety for `reorderFigures` (the status rule, on available + on the way; `daysWithIncoming`), `targetDaysOf(lead)` = lead + cycle + safety for `reorderNeed` (the suggestion: sales over the target days, never below the minimum; the maximum caps only a product without sales, else `overMax`); `wholeUnitsUp`;
- `arrivalsOf`: the earliest expected delivery of the goods on the way per product, late when passed (ADR-0259);
- `companyFigures`: available, on the way, sales and the summed maximum over every location of the window, whatever the scope; `suggestionsOf` / `purchaseUnitsOf`: the suggestion in whole default purchase units (the base unit when none), the units in one statement through catalog's `UnitConversionService.defaultPurchaseUnits`;
- `neverOrdered`, `openSkips`: the decisions the window leaves out or marks.

**`ReorderDecisionsService`** (ADR-0258)
- `options`: the dialogs' units, default purchase unit, suggestion and the open orders of the main supplier (editable status, not archived) with the product's line, skip and `canEdit` there;
- `order`: through `PurchaseOrderGridService.saveLines` for the main supplier (`PO_LINE_SKIPPED` for a skipped product);
- `skip` / `unskip`: «Энэ удаа захиалахгүй» and «Буцаах» under the grid's cell rule, the order locked as the grid locks it, against the line the dialog showed;
- `neverOrder`, `restore`, `neverList`; `deactivate`: the catalog's right; one transaction through `ProductBulkService.setStatusInTx(INACTIVE)`: the product row locked FOR UPDATE (a posting's ledger insert holds its key-share lock until commit), on hand read under that lock, 0 everywhere or `PRODUCT_HAS_STOCK` (ADR-0258 #5).

**`ReorderAlertsService`** (ADR-0260)
- `alerts(ctx, {categoryId?, maxAgeMs?})`: the seven lines — `OUT` (without anything on the way, ADR-0266), `LATE`, `SURGE`, `OVERSTOCK`, `TRANSFER`, `NO_SUPPLIER` (out or low, not held, no main supplier; ADR-0266), `PLAN` (price readers only, else `plan: null`) — with counts, total (TRANSFER only for `inventory.transfers.manage`; the line and its count are shown to every reader) and at most `ALERT_ITEMS` = 200 items each; `count` (the badge) and `productIdsOf(kind)` (the list's filter) reuse an answer up to `ALERTS_TTL_MS` = 30 s old in the process, one for every viewer (rights applied after reading it); `forget` after every decision and bulk add, raising a generation so a computation it overtook never stores its answer;
- `ALERT_SURGE_DAYS` = 7, `ALERT_SURGE_FACTOR` = 2, `ALERT_SURGE_FLOOR` = 5 base units (a product without sales in the three months is never a surge), `ALERT_OVERSTOCK_DAYS` = 90; `storeAsk`: the quantity a store's transfer request starts from.

**`ReorderBulkService`** (ADR-0260)
- `preview(ctx, supplierId, orderId?)`: the supplier's open orders (editable status, not archived, newest first, `canEdit`) and, for the chosen one, its main products out or running low over every location with a suggestion above 0, not never-ordered, not skipped in that order, with their line there and `blocked`;
- the preview's items carry `unitPrice` and the preview `money` {plan, planLeft, minOrder} for price readers (ADR-0266);
- `add(ctx, supplierId, {orderId, replace, lines})`: never-ordered and (without `replace`) lines the dialog showed are left; the rest through `PurchaseOrderGridService.saveLines` in one transaction; answers `added`, `replaced`, `skipped`, `refused` (with `CHANGED`'s current line).

**`SupplierLeadTimesService`** (ADR-0259)
- `leadsOf(supplierIds?)`: each supplier's delivery days — since ADR-0266 the median of `arrived_at − created_at` (the line opened, «Бэлдэж») over its last 5 completed deliveries, rounded up to one decimal, at least 0.5; the cycle — the median gap between its last 6 orders, rounded up, 3 … 45 (≥ 2 gaps); the safety — with ≥ 3 deliveries the slowest beyond the median + 3, 3 … 14; `DEFAULT_LEAD` = 5 / 15 / 7 without history.

**`PurchasePlansService`** (ADR-0259)
- `month(ctx, month, supplierId?)`: the rows (plan, received, ordered, total, both percentages) and the total; `set` (managers; null removes); `copyPrevious` (last month's plans where this month has none); each row's `minOrder` and `setMinOrder` (managers; null or 0 removes; audited, ADR-0266).

**`OrderLoadsService`** also `truckPlan` (the picker's kg for a truck and a day) and `placeSupplier` (the truck chosen with the delivery); each load answers `days[]` (ADR-0259).

**`OrderProgressService`**
- ARRIVED → ACCOUNTING on `receiptPostedInTx`; ACCOUNTING → RECEIVED on `receiptCostedInTx`.

## 4. REST surface (`/api/v1`)

| Route | Right | What |
|---|---|---|
| `GET /purchase-orders?status&supplierId&mine&archived&q&cursor&limit` | `procurement.orders.read` | Orders, newest first; `mine` keeps those with a supplier the caller orders from; `archived=true` the archived ones (hidden otherwise) |
| `POST /purchase-orders` (`Idempotency-Key`) | `procurement.orders.manage` | `{orderDate?, note?, supplierIds}`: up to `MAX_PO_SUPPLIERS` (1,000) suppliers, read and inserted at once in one transaction |
| `GET /purchase-orders/:id` | read | Header (with `archivedAt`, `canArchive`) and suppliers with status, orderer, line count, Σ pieces and kg, Σ shipped, Σ arrived, unchecked lines, the estimated and the final amount and the price differences (price readers), the note's totals, the receipt, and what the caller may do (`canEdit`, `canShip`, `canCount`, `canPrice`, `canMoveNext`, `canMoveBack`) |
| `GET /purchase-orders/:id/version` | read | `{updatedAt, receiptsUpdatedAt}`: the stamps the page polls every 30 s (ADR-0118 #2) |
| `PATCH /purchase-orders/:id` | manage | The note |
| `POST /purchase-orders/:id/suppliers` / `DELETE …/suppliers/:supplierId` | manage | Add suppliers / remove one in «Бэлдэж» |
| `POST /purchase-orders/:id/archive` / `…/unarchive` (`Idempotency-Key`) | manage | Out of the list and back (received, or nothing ordered: `PO_NOT_ARCHIVABLE`) |
| `POST /purchase-orders/:id/suppliers/:supplierId/status` (`Idempotency-Key`) | read + the rule of §5 | `{to}`: one step forward or back |
| `GET /purchase-orders/:id/suppliers/:supplierId/rows?q&filter=ALL\|ORDERED\|BELOW_MIN&warehouseId&cursor&limit` | read | The page: rows with `sales`, `line.shippedQty`, `canShip`, `receipt` (the receipt line: expected and arrived base quantity, note, confirmed, `canCount`, the prices for cost holders), `rights`, the receipt's version and totals, `extra` rows (first page) |
| `GET /purchase-orders/:id/facets?q&filter&warehouseId` | read | `{rowCount, suppliers:[{supplierId, rowCount}]}`: how many rows the same filters keep per supplier, every supplier of the order in one answer (the filter bar's counts and its supplier list) |
| `PUT /purchase-orders/:id/suppliers/:supplierId/lines` | `procurement.orders.edit` | `{changes:[{productId, field?, productUnitId, qty, previousUnitId, previousQty}]}` → `{applied, conflicts, refused}` |
| `PUT /purchase-orders/:id/suppliers/:supplierId/arrivals` | read + the rule of §5 | `{changes:[{lineId, arrivedQtyBase?, note?, previousArrivedQtyBase}]}` → `{applied, conflicts, refused}` |
| `GET /purchase-orders/:id/history?userId&supplierId&productId&cursor&limit`, `GET …/history.xlsx` | read | The history (§7), 100 a page, and as one sheet |
| `GET /purchase-orders/:id/export.xlsx` | read | The order as one sheet (prices for price readers) |
| `GET /purchase-orders/:id/print?supplierId` | read | The order sheets |
| `GET /procurement/orderer-candidates?all`, `GET/PUT /procurement/supplier-orderers/:supplierId` | read / manage | The orderers; candidates are the listed buyers holding the edit right (every holder while the list is empty, or with `all=true`) (ADR-0308) |
| `GET /procurement/buyers`, `PUT/DELETE /procurement/buyers/:userId`, `POST /procurement/buyers/handover {fromUserId, toUserId}` (`Idempotency-Key`) | read / manage | «Захиалагчид» with `supplierCount`, `canOrder`; a removal refused while the person orders (`PO_BUYER_HAS_SUPPLIERS`); the handover moves every supplier → `{moved}` (ADR-0308) |
| `GET /purchase-orders/live-stock?productIds=1,2,…` (≤ 500) | read | `[{productId, available, hall}]`: available in the home warehouse and in the active STORE warehouses (ADR-0308) |
| `GET/POST /procurement/trucks`, `PATCH /procurement/trucks/:id` | read / manage | The company's trucks (ADR-0121; `?all=true` lists the inactive ones too) |
| `POST /purchase-orders/:id/loads` (idempotent), `DELETE …/loads/:loadId`, `PUT …/suppliers/:supplierId/load {loadId | null}`, `PUT …/loads/:loadId/lines {lines: [{supplierId, productId, qty}]}` | manage | A truck named on the order, taken off (its load lines freed), a whole supplier put on a load (everything still off a truck) or taken off every load, what a load carries of the named lines set (0 takes a line off; `PO_LOAD_OVER` above what is left); each answers the order detail with `loads[].items` and the suppliers' `loadIds` / `loadedBoxes` (ADR-0122) |
| `GET …/suppliers/:supplierId/rows`, `GET …/facets` take `categoryId` too (owner 2026-10-30): the products in that category or under it; the facets answer `categories[]` (the products' own categories among the rows the other filters keep, with counts) |
| `GET /purchase-orders/:id/load-lines?q&supplierId&unassigned&sort=NAME\|URGENCY&cursor&limit` | read | The order's lines for the loading dialog: supplier, product, unit, ordered, on which loads, remaining, `urgency` (OUT / LOW / null, days left; ADR-0308); `URGENCY` puts OUT, then LOW by days left, first; 200 a page (ADR-0122) |
| `GET/POST /purchase-orders/:id/suppliers/:supplierId/invoice-checks {fileId}`, `GET /purchase-orders/invoice-checks/:checkId/image` | authenticated (readers list; managers, the orderer and cost holders run) | The AI's invoice checks of a supplier (last 10) and one run against an uploaded photo (503 `AI_NOT_CONFIGURED` without a model); the photo streamed (ADR-0122) |
| `GET /procurement/reorder?warehouseId&storesOnly&status=ATTENTION\|ALL\|OUT\|LOW\|OK&supplierId&categoryId&q&cursor&limit` | read | «Захиалах барааны хяналт» (ADR-0257): rows with on hand, reserved, available, on the way, minimum, monthly sales, days of cover and status over the scope, `locations[]` per location when the scope has several, `suggestion` over every location and `skip` (ADR-0258), `counts` per status and `skipped`, the sales window, `targetDays`; 100 a page; never-ordered products left out |
| `GET /procurement/reorder?…&alert=OUT\|SURGE\|OVERSTOCK\|TRANSFER` | read | The window limited to one alert line's products (ADR-0260; an answer up to 30 s old) |
| `GET /procurement/reorder/alerts?categoryId` | read | «Анхааруулга» (ADR-0260): `counts`, `total`, `out`, `late`, `surge`, `overstock`, `transfers`, `plan` (null without `procurement.prices.read`), computed afresh |
| `GET /procurement/reorder/alerts/count` | read | `{total}` for the menu's badge (up to 30 s old; TRANSFER counted only for `inventory.transfers.manage`) |
| `GET /procurement/reorder/suppliers/:supplierId/bulk?orderId` | read | «Саналыг захиалгад нэмэх»'s orders and products (ADR-0260) |
| `PUT /procurement/reorder/suppliers/:supplierId/bulk` | edit + the grid's cell rule | `{orderId, replace, lines[{productId, productUnitId, qty, previousUnitId, previousQty}]}` → `{added, replaced, skipped, refused}` through `saveLines` (ADR-0260) |
| `GET /procurement/reorder/products/:productId/orders` | read | The dialogs' options (ADR-0258) |
| `PUT /procurement/reorder/products/:productId/line` | edit | «Захиалах» `{orderId, productUnitId, qty, previousUnitId, previousQty}` → `{applied, conflict, refused}`; 409 `PO_LINE_SKIPPED` |
| `PUT /procurement/reorder/products/:productId/skip`, `DELETE …/skip?orderId` | edit | «Энэ удаа захиалахгүй» `{orderId, reason, previousUnitId, previousQty}` → `{applied, conflict, refused}`; «Буцаах» (204) |
| `GET /procurement/reorder/never?q&cursor&limit` | read | «Огт захиалахгүй бараа»: reason, who, when, on hand / reserved / free per location and in total, `canDeactivate`; 100 a page |
| `PUT /procurement/reorder/never/:productId {reason}`, `DELETE …/never/:productId`, `POST …/never/:productId/deactivate` | edit (deactivate also `catalog.products.manage`) | «Огт захиалахгүй», «Сэргээх», «Идэвхгүй болгох» (204; 409 `PRODUCT_HAS_STOCK`) |
| `PUT /purchase-orders/:id/suppliers/:supplierId/delivery` | read + the grid's cell rule | `{expectedAt | null}` «Хүргэх огноо, цаг» until «Ирсэн» (ADR-0259) → the detail; suppliers carry `expectedDeliveryAt`, `late`, `canSetDelivery`, the list `nextDeliveryAt`, `lateCount` |
| `GET /purchase-orders/:id/suppliers/:supplierId/truck-plan?truckId&loadId&date` | read | The truck's «Даац», «Төлөвлөгдсөн» for that day across all orders, «Энэ нийлүүлэгч», «Үлдэх», `over`, `unweighted` (ADR-0259) |
| `PUT /purchase-orders/:id/suppliers/:supplierId/truck` | manage | `{truckId, loadId?}` (the trip; ADR-0308, the first trip without it): the supplier onto that truck's load (made when missing), moved from the one truck it rode on, its unassigned quantities with it (ADR-0259) |
| `GET /procurement/plans?month&supplierId` | `procurement.prices.read` | «Худалдан авалтын төлөвлөгөө» of a month (ADR-0259) |
| `PUT /procurement/plans/:month/suppliers/:supplierId`, `POST /procurement/plans/:month/copy-previous` (`Idempotency-Key`) | manage | `{amount | null}`; «Хуулах» → `{copied, from}` |
| `PUT /procurement/plans/suppliers/:supplierId/min-order` | manage | A supplier's smallest order `{amount}` (null or 0 removes it; ADR-0266) |
| `GET /procurement/supplier-candidates` | read | Every ACTIVE supplier by name with `mainProductCount` (active products it is the main supplier of), one list (`nextCursor` null): the supplier picker's «Бүгдийг сонгох» |

## 5. Rules worth knowing

**Who edits a cell.** This is `editRight`, checked per cell under `FOR UPDATE` on the order and its supplier rows:

| Who | Rows | Statuses |
|---|---|---|
| Manager (`manage`) | Every row | Up to «Замд» |
| The supplier's orderer (with `edit`) | Every row | Up to «Замд» |
| Others with `edit` | Products whose home warehouse is in their write scope (null = every warehouse) | «Бэлдэж» only |

Other cases:
- A product without a home warehouse is refused (`NO_HOME`).
- A product the supplier is not the main supplier of, and that has no line yet, is refused (`NOT_SUPPLIER`).
- Past the editable statuses, the whole save is 409 `PO_NOT_EDITABLE`; so is an archived order (`reason: 'ARCHIVED'`, ADR-0258).
- A product with «Энэ удаа захиалахгүй» in this order is not `editable` (`skipReason` on the row) and a quantity above 0 is refused (`SKIPPED`), until «Буцаах» (ADR-0258).

**Shipped quantities (ADR-0118 #1).** `SHIPPED` cells are taken in «Ачигдаж байна» only (`canShip`: a manager, or the orderer with `edit`); otherwise the save is 409 `PO_NOT_EDITABLE` with `reason: 'SHIPPED'`. A product without a line is refused `NO_LINE`. Null clears, 0 means not shipped.

**Counts on the page (ADR-0118 #3).** `saveArrivals` works in «Ирсэн» only (`PO_NOT_EDITABLE`, `reason: 'ARRIVALS'`): a manager counts every line, a receipt holder the lines of a warehouse in their write scope (`canCount`; else `SCOPE`); a confirmed warehouse's line is `CONFIRMED`; a stale count (the stored base quantity, null while unchecked) is a conflict. The receipt is locked before the order. A base quantity that does not divide by the line's factor switches the line to pieces (`docs/modules/inventory.md` §5).

**The price check (ADR-0118 #4).** A cost holder at «Нягтлан шалгаж» types the unit price per line; the page calls `PUT /receipts/:id/costs` with the receipt's costing version, which makes the payable and moves the supplier to RECEIVED.

**Optimistic save.** Each change carries the value the page opened with (null = none). A cell whose stored value differs is skipped and returned in `conflicts` with its current value. This is Butenorgil's lesson: a stale page once zeroed 13 brands. Every applied change is audited.

**Moves.**
- Forward: by a manager or the supplier's orderer; refused with nothing ordered (`PO_SUPPLIER_EMPTY`); refused on an archived order (`PO_STATUS_INVALID`).
- Back: by a manager only, up to «Ирсэн» (`PO_STATUS_INVALID` beyond).
- **«Ирсэн»** makes the draft receipt: origin ORDER, `origin_ref` = the order's number, the business date as the note's date.
  - Each line expects the shipped quantity in its unit (the ordered one where none was typed); a line shipped as 0 is left out; nothing left → `PO_SUPPLIER_EMPTY`.
  - Its `doc_unit_price` is the product's last delivery-note price per base unit × the unit's factor.
  - A homeless product refuses the move (`PRODUCT_NO_HOME`).
- **Back from «Ирсэн»** cancels the draft (`ReceiptsService.cancelOrderDraftInTx`). It is refused once a keeper confirmed a warehouse (`RECEIPT_WAREHOUSE_CONFIRMED`).
- **Lock order.** The receipt is locked before the order, as the receipt's own hook does (receipt → order), so the two never wait on each other.

**Progress from the receipt.**
- The keepers' last confirmation posts the receipt; procurement sets ARRIVED → ACCOUNTING.
- The accountant's first price check (costing version 1) sets ACCOUNTING → RECEIVED.

**Every supplier at once (owner 2026-10-30).** An order holds up to `MAX_PO_SUPPLIERS` = 1,000 suppliers (a few hundred are active); `create` and `addSuppliers` read the suppliers in one query (not found / `SUPPLIER_INACTIVE` fail the whole request), insert the supplier rows in one statement and load no grid rows; the limit is checked before the read. The rows stay bounded per supplier (the grid's cap of 5,000 products) and per save (`MAX_PO_CHANGES`). The picker skips suppliers whose `mainProductCount` is 0 on «Бүгдийг сонгох» (they may still be ticked by hand) and names how many it skipped.

**The filter bar (owner 2026-10-30).** The supplier, warehouse and orderer filters are typed into (`components/combobox.tsx`, matched in the browser by name and code with `@tugeel/shared/text`). A warehouse, a search or a filter keeps only the suppliers with a row under it: `facets` counts the rows per supplier over the whole order in a few statements (the suppliers' main products and ordered lines at once, one `orderedIds` over them, the homes and minimums looked up in slices of 5,000 ids, a supplier's count stopping at the grid's cap); the orderer filter is the detail's `ordererId`, applied in the browser. The bar shows «N нийлүүлэгч · M бараа» over the suppliers kept, and the supplier list shows each supplier's count. A chosen supplier is shown even when the other filters would hide it.

**Archiving (ADR-0118 #5).** A manager archives an order that is RECEIVED, or on which nothing is ordered; `PO_NOT_ARCHIVABLE` otherwise. Archived orders leave the list (`archived=true` shows them) and cannot move.

**The rows.**
- **Products:** the supplier's main products, plus any already ordered, that are ACTIVE, by name, searched like the product list (`ProductQueryService.orderedIds`, at most 5,000); `warehouseId` keeps the rows homed there.
- **On hand and minimum:** the home warehouse's `warehouse_stock.on_hand` and `product_locations.min_qty`.
- **Sales:** `StockQueryService.outflowByMonth` over the 12 calendar months before this one (Asia/Ulaanbaatar): `avg12` = Σ / 12, `avg3` = Σ of the last three / 3, `lastMonth`, `sameMonthLastYear` (the first of the twelve), base units, home warehouse; `lastMonthOut` is kept.
- **Last price:** `OrderLastPricesService.of` (ADR-0365): the newer by date of `ReceiptsService.lastPrices` and Erkhet's last 2026 receipt price (`ErkhetPricesModule`), Bto's on the same day, with `lastPriceSource` `BTO` | `ERKHET`; for price readers only (the keys are absent for others). A receipt line's `previousUnitPrice` falls back to it (before posting Bto's or Erkhet's, after posting Erkhet's only) with `previousSource`. The receipt made at «Ирсэн» is still prefilled from Bto's receipts only.
- **Estimated cost:** Σ ordered `qty_base` × last price per base unit.
- **Receipt line:** from `ReceiptsService.get` (and `costing` for cost holders of a posted receipt): expected and arrived base quantities, the note, whether its warehouse is confirmed, `canCount`, the prices.

## 6. Error codes introduced

| Code | Status | When |
|---|---|---|
| `PO_NOT_EDITABLE` | 409 | The supplier is past the statuses the caller may type in (`reason`: the status, `SHIPPED` or `ARRIVALS`) |
| `PO_SUPPLIER_EMPTY` | 409 | Moving on a supplier with nothing ordered (or nothing shipped at «Ирсэн») |
| `PO_STATUS_INVALID` | 409 | Not the next or previous status; removing a supplier past «Бэлдэж»; moving on an archived order |
| `PO_NOT_ARCHIVABLE` | 409 | Archiving an order not received, with something ordered |
| `PO_LOAD_OVER` | 422 | A load quantity above what the line has off other trucks (`ordered`, `elsewhere`) |
| `PO_LINE_SKIPPED` | 409 | «Захиалах» of a product marked «Энэ удаа захиалахгүй» in that order (ADR-0258) |
| `PO_BUYER_HAS_SUPPLIERS` | 409 | Removing a person from «Захиалагчид» while they are still some supplier's orderer (`suppliers`; ADR-0308) |
| `PRODUCT_HAS_STOCK` | 409 | «Идэвхгүй болгох» of a never-ordered product with stock on hand somewhere (`onHand`, `warehouses`) |

The receipt codes of the slice are in `docs/modules/inventory.md` §6.

## 7. Audit and the history

| What | Audited as |
|---|---|
| Order creation | `CREATE purchase_orders` |
| Note change; suppliers added or removed | `UPDATE purchase_orders` |
| Archiving | `ARCHIVE` / `UNARCHIVE purchase_orders` |
| Every move, including the hook's | `UPDATE purchase_order_suppliers` (status before, after) |
| Every applied ordered cell | `UPDATE purchase_order_suppliers` (`productId`, `line` before, after) |
| Every applied shipped cell | `UPDATE purchase_order_suppliers` (`productId`, `shipped`) |
| Counts, notes, lines added or removed on an ORDER receipt (page or scanner screen) | inventory's `COUNT` / `LINE_ADD` / `LINE_REMOVE goods_receipts` |
| Orderer changes | `UPDATE supplier_orderers` |
| A truck named on or taken off the order | `LOAD_ADD` / `LOAD_REMOVE purchase_orders` (the truck's name, the freed lines) |
| A whole supplier on or off the loads; a line's quantity on a load | `LOAD_ASSIGN` / `LOAD_LINE purchase_order_suppliers` (truck name; `productId`, loaded before → after) |
| An invoice check | `INVOICE_CHECK purchase_order_suppliers` (status, totals, the summary's first 300 characters) |
| Trucks | `CREATE` / `UPDATE trucks` |
| «Энэ удаа захиалахгүй» and «Буцаах» (the removed line as an ordered cell) | `SKIP` / `UNSKIP purchase_order_suppliers` (`productId`, `reason`) |
| «Хүргэх огноо, цаг» | `DELIVERY purchase_order_suppliers` (`expectedDeliveryAt` before, after; history kind DELIVERY) |
| A purchase plan entered, changed, removed or copied | `CREATE` / `UPDATE` / `DELETE purchase_plans` (entity id `supplier:month`) |
| «Огт захиалахгүй», a new reason, «Сэргээх» | `CREATE` / `UPDATE` / `DELETE product_never_order`; the deactivation is catalog's `UPDATE products` |

The **history** (`OrderHistoryService`, ADR-0118 #5) is a view over those rows and the receipts' `CONFIRM`, `WITHDRAW`, `POST`, `CANCEL` and `COST` rows: kinds `PO_HISTORY_KINDS` (CREATED, NOTE, SUPPLIERS_ADDED, SUPPLIER_REMOVED, STATUS, ORDER_QTY, SHIPPED_QTY, ARRIVED_QTY, LINE_NOTE, LINE_ADDED, LINE_REMOVED, RECEIPT_CONFIRMED, RECEIPT_WITHDRAWN, RECEIPT_POSTED, RECEIPT_CANCELLED, PRICES, ARCHIVED, UNARCHIVED, SKIPPED, UNSKIPPED, DELIVERY), each with the user, the time, the supplier, the product and «from → to» (a status code for STATUS, quantities with their unit otherwise). Filters: user, supplier, product (`before`/`after` JSON, or a COST row's `lines[].productId`).

## 8. Screens (`apps/web`)

All in «Агуулах → Татан авалт»:
- **«Худалдан авах захиалга»** (`/procurement/orders`): the list with «Архив», and a new order on `?new=1` (date, note, the ticked suppliers: one list of every active supplier with its main-product count, searched in the browser by name, code, phone or TIN with `@tugeel/shared/text`, «Бүгдийг сонгох» / «Бүгдийг болих» over the listed rows with the skipped count, «Захиалга үүсгэх (N)»). A row opens the detail page.
- **The order** (`/procurement/orders/:id`, full width, ADR-0118):
  - the header: number, status, date, author; the seven statuses as circles; «Хадгалах (n)», «Excel», «Түүх», «Хэвлэх», one step back for the filtered supplier, archive, the note and suppliers dialogs; the totals line; the yellow bar with «Дахин ачаалах»;
  - the filter row: supplier, warehouse and «Захиалагч» as pills typed into (a warehouse keeps the suppliers with a product homed there, an orderer that person's suppliers), search, «Захиалах ёстой», «Зөвхөн захиалсан», «N нийлүүлэгч · M бараа», «Баганууд» (column groups, ADR-0050's storage under `procurement.order`);
  - one table: a header row per supplier (status, «→ дараагийн шат», «N захиалаагүй», pieces · kg, orderer, receipt, «Захиалгад байхгүй бараа нэмэх», the note's amount at «Нягтлан шалгаж»), its rows with the stage columns, its footer; conflicts shown per cell. Past five suppliers the groups start closed (a chevron per header with «N бараа захиалсан», «Бүгдийг дэлгэх / хураах» in the filter bar) and a group's rows are requested only when it is opened or the supplier filter picks it; «Зөвхөн захиалсан» also hides the suppliers with nothing ordered.
- **The history** (`/procurement/orders/:id/history`, wide): user / supplier / product filters, «Excel».
- **The order sheets** (`/procurement/orders/:id/print?supplierId=`, browser print, ADR-0058).
- **«Захиалах барааны хяналт»** (`/procurement/reorder`, full width, ADR-0257): filters «Байршил» (Бүгд байршил / a location), «Зөвхөн супермаркет», «Төлөв» (Анхаарах бараа by default, Бүгд, Дууссан, Дуусаж буй, with counts), «Нийлүүлэгч» (main), «Ангилал», a search; columns product, main supplier, «Бэлэн», «Бэлдэж буй», «Чөлөөт», «Замд яваа», «Доод хэмжээ», «Сарын дундаж борлуулалт», «Хүрэх хоног», «Төлөв», «Санал болгох тоо» (ADR-0258); a row opens one line per location under it; refreshed every 15 s while visible, «Шинэчлэгдсэн: HH:mm:ss». Each row's menu: «Захиалах», «Энэ удаа захиалахгүй», «Буцаах (<захиалга>)» when one stands, «Огт захиалахгүй» (dialogs that keep their product through the refresh); a skipped product carries «Энэ удаа захиалахгүй» in «Бүгд». A second tab «Огт захиалахгүй бараа» (`?tab=never`) with «Сэргээх» and «Идэвхгүй болгох». The order grid shows «Захиалахгүй: <шалтгаан>» with «Буцаах» on a skipped row.
- **«Анхааруулга»** (ADR-0260) at the top of the reorder window: collapsible, one line per alert with its count, read every 60 s; a product line filters the list (`?alert=`, «Зөвхөн: …», «Шүүлтийг арилгах», the status picker disabled), «Хоцорсон хүргэлт» lists the orders, «Төлөвлөгөө хэтэрсэн» the suppliers (price readers), «Шилжүүлэх боломжтой» the stores with «Шилжүүлэг үүсгэх» (a request draft through inventory's `POST /transfers`, for holders of `inventory.transfers.manage` who may write the store, opened on its page). The menu entry «Захиалах барааны хяналт» shows the total as a badge («Шилжүүлэх боломжтой» counted in it only for `inventory.transfers.manage`). With one supplier filtered, «Саналыг захиалгад нэмэх» (edit right) opens the order picker, the products with ticks and editable quantities in the purchase unit, the current line with «Хэвээр үлдэнэ», «Одоогийн тоог солих», «Нэмэх (N)» and the result with each reason.
- **«Хүргэх огноо, цаг»** (ADR-0259) on each supplier of the order page and the detail's supplier strip, with «Хоцорсон» and, for managers, «Машин» with the truck's day in kg; each load card shows its days; the list shows the next delivery and the late count. The reorder window shows «Хүргэх хоног: N» under the main supplier, the earliest arrival under «Замд яваа», and the chosen supplier's plan line for price readers.
- **«Худалдан авалтын төлөвлөгөө»** (`/procurement/plan`, wide, `procurement.prices.read`, ADR-0259): month, search, the plan typed in place by managers, received, ordered, total, the fulfilment bar, the total row, «Хуулах».
- **«Захиалагч» card** on the supplier page.
- **ADR-0308 on the order pages:** «Захиалагчид» (managers, the list's header) with «Шилжүүлэх» and «Хасах»; the delivery dialog's «Машин» lists only the order's loads (truck · N-р рейс); «Машин нэмэх» offers a truck already on the order as its next trip; each load card shows its kg against the capacity (red «хэтэрсэн»); «Бараагаар хуваарилах» sorts «Яаралтай нь эхэнд» with an urgency column, «Яаралтайг санал болгох» and the trip's running kg; the grid's «Нөөц» = available in the home warehouse with «Заал: …» under it (read every 15 s), «Санал болгох» (dialog with the four sales figures, a 12-month bar chart and the basis, «Захиалгад оруулах»), and one «Захиалах» cell with «= N ш · X кг».

The scanner screen and the receipt window are inventory's (`docs/modules/inventory.md` §9).

## 9. Tests

- **Integration:** `procurement.int-spec.ts`:
  - numbering and every role rule; the rows' figures with keepers seeing no price; the warehouse filter; the facets per supplier (all, a warehouse, below the minimum, a search, ordered, an unknown order); the stale-page conflict and refused rows; the version stamps;
  - «Ачигдаж байна»: shipped cells by the orderer, refused for a keeper and out of the status, a stale shipped cell, `NO_LINE`; Σ shipped;
  - «Ирсэн» → a draft expecting the shipped quantities (a line shipped as 0 left out; nothing shipped refused);
  - the counts on the page: 4 boxes + 2 pieces of 12 → the line in pieces with its expectation and price converted, the note; `SCOPE`, a conflict, `CONFIRMED`, a manager's count; the extra row;
  - each keeper confirming their warehouse, the pieces mismatch, the posting onto NOSHELF (sellable at once);
  - the price check from the page's data, the 1₮ amount check, RECEIVED, the bill, `finalAmount` and `priceDiffCount`;
  - the history's kinds and filters, both Excel files, archiving refused then allowed, the list's `archived` filter, unarchive;
  - stepping back from «Ирсэн» cancelling an untouched draft, refused once posted;
  - an order of 252 suppliers created in one request under 10 s, the candidates' main-product counts, 1,001 ids and adding past the limit refused (422), an unknown id failing the whole batch (404).
- **Integration:** `procurement.int-spec.ts` (ADR-0308): a truck added twice makes trip 2, each load's `kg`; the urgency order of the load lines; «Захиалагчид» (managers only, the candidates filtered, `all=true`), a removal refused while ordering, the handover moving the suppliers with history, the live stock equal to the grid's `stock`, twelve `months` and a `suggestion` on a row.
- **Integration:** `procurement-reorder.int-spec.ts` (ADR-0257): the right and a location outside the window refused; the status rule (out after selling, all of it reserved with a minimum, below the minimum, under 12 days of cover, normal) and the order; the sales window (a sale four months back left out, the till's sales less its returns at the supermarket); one location, the supermarket only and every location with the per-location breakdown; a wholesale → supermarket transfer counted once over every location and kept at the wholesale location alone; on the way through «Бэлдэж» → «Замд» (ordered, then shipped × factor), an archived order and «Ирсэн» leaving it, the supermarket never counting a wholesale home's order; paging by cursor.
- **Integration:** `procurement-reorder-decisions.int-spec.ts` (ADR-0258): the suggestion of 27 days of sales in whole boxes, up to the summed maximum with the supermarket counted whatever the scope, in pieces without a purchase unit; «Захиалах» through the grid's save with the stale check, the line replaced, a keeper's `SCOPE`, a quantity of 0 refused; «Энэ удаа захиалахгүй» (reason required, stale, the line removed, the cell locked, the grid's `SKIPPED` and `PO_LINE_SKIPPED`, out of the attention views with `skipped`, the badge in «Бүгд», the history) and «Буцаах» (readers refused); an archived order refused by the grid, «Захиалах» and the skip and left out of the dialog; «Огт захиалахгүй» leaving every view, the list with stock per location, «Сэргээх»; «Идэвхгүй болгох» refused with stock, without the catalog's right, off the list, and accepted at 0; the rights.
- **Integration:** `procurement-plan.int-spec.ts` (ADR-0259): the plan's rights, the no-plan row, entering, removing and the audit; received by the receipts' month; ordered in the month of the order, moved by the delivery to the next; «Хуулах»; the delivery time under the grid's rule (a keeper in «Бэлдэж», not after «Илгээсэн», a reader refused, none at «Ирсэн»), «Хоцорсон» on the order, the list and the reorder window, the history; the stamps and their clearing, the median lead of three deliveries turning «Дуусаж буй» normal and changing the suggestion, a one-day minimum; the truck chosen with the delivery, a keeper refused, the day's kg across two orders over the capacity, the move to another truck.
- **Integration:** `procurement-reorder-alerts.int-spec.ts` (ADR-0260): each alert — sold out without the skipped and the never-ordered, and the list filtered to it; a surge over twice the usual week and not under the floor, and not for a product without sales in the three months; too much stock and not without sales; the transfer offered with its store, source and quantity, and the transfer endpoint taking it; a late delivery and not an on-time one; the plan over its amount for a price reader, `plan: null` and 0 for a reader, the badge; the transfer line shown to the office and the keeper but counted in the total and the badge only for the keeper (the transfer right); an answer a `forget` overtook not stored; the read right; the bulk add — added, a line already there left, replaced when asked, the skipped and the never-ordered left, the stale `CHANGED` with the current line, a reader 403, a keeper of another warehouse `SCOPE`, a closed order and a malformed request 422.
- **Integrity:** `procurement-races.spec.ts`: two saves of one empty cell → one applied, one conflict; two keepers confirming at once → posted once; two counts of one line from two pages → one applied, one conflict.
- **Shared (Vitest):** `procurement.test.ts` (seven statuses, the editable ones, boxes × pieces, the groups a stage requires, the 1₮ check).
- **Web:** `features/procurement/reorder-page.test.tsx` (the default «Анхаарах бараа» request, a row, its per-location lines, «Зөвхөн супермаркет» and the status sent to the server, a new request after 15 s; the suggestion in boxes, «Захиалах» from the row's menu kept with what was typed through a refresh and saved against the line it showed; ADR-0260: the alert lines, a line filtering the request with status `ALL`, the late order's link, no plan line without its figures; «Саналыг захиалгад нэмэх» with the line already there kept and one request of both lines); `features/procurement/orders-pages.test.tsx` (the list with «Архив», one table with two suppliers and one request per supplier and kind, conflicts kept, shipped cells and the locked column group, the price check through the receipt's costs, the yellow bar and reload, a keeper without prices, the history page; the new-order dialog's «Бүгдийг сонгох» with the skipped count, the browser search and the one create request with its key; an order of eight suppliers with closed groups, no rows request until one opens, «Зөвхөн захиалсан» and the supplier filter opening a group; the filter bar typed into: a warehouse found by its name hiding the supplier without a product there, the supplier list with its counts, the orderer filter, «N нийлүүлэгч · M бараа»; typed cells kept across a filter change and saved cell by cell beside another user's cell, which is a conflict shown with their value).

## 10. Open items

- **Trucks and kg fill:** the next slice.
- **Supplier price history:** delivery 8's remainder.
- **The assistant's views:** `ai.purchase_orders` / `ai.purchase_order_lines`.
- **The staff app's receiving.**
- **The driver's fee in the goods' cost:** for the accountant (TODO-VERIFY, `docs/workflows.md` §1).

## 11. The home warehouse's minimum (ADR-0330)

- `ReorderWindowRow.atHomeMin`: the product's home is in the scope and its available plus on the way is at or below the home's own minimum (`homeMinReached`); the row is then at least LOW. Alert line `MIN` «Доод үлдэгдэлд хүрсэн» (first; not held).
- `CompanyFigures.home` carries the home's levels and available; `suggestionsOf` takes at least `homeMinFloor` (the home's maximum when above the minimum, else 2 × minimum, less available and on the way).
