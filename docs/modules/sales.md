# Module `sales` — contract

Status (all built in delivery 2 on 2026-10-15):
- **Office orders** (ADR-0055): drafts, the submit that confirms, prices frozen in parts, reservations per line in the product's home warehouse with backorders, cancelling.
- **Boards and stages** (ADR-0056): stage actions run the submit, the picking (counts confirmed by the warehouse) and the sale (stock issued out of STAGING); rights by role; a printable pick list and delivery note. Since ADR-0125 a TRANSFER stage moves the picked goods into the pipeline's store instead of selling them (one received push transfer per source warehouse, the order DELIVERED, no invoice).
- **The board in one press** (ADR-0404, 2026-12-26, no migration): the next stage as a button on the card, the batch and the open order; many ticked cards at once; «Буцаах»; documents print over the page; the pipelines as tabs with their unfinished orders; a keeper confirms their own part without starting it. The server's rules are unchanged; its one addition is `GET /sales-boards/counts`.
- **One stage at a time** (ADR-0129): a move lands only in the stage before or after the order's own one among the pipeline's live stages (a CANCEL stage from anywhere); `STAGE_SKIP` (403, `params.from` / `to`) otherwise. The holder of `sales.orders.moveAny` (the admin always) moves a card over stages and into another pipeline's stage, which re-homes the order (`pipeline_id`); a customer-app order stays in sales pipelines. The board colours the columns that hold or move stock apart (owner 2026-11-10): the reserving CONFIRM column blue, SALE and TRANSFER green; every stage with an action carries a labelled mark («Нөөцлөнө», «Бэлтгэнэ», «Борлуулна», «Шилжүүлнэ», «Цуцална») with the action's hint, on the board and in the pipeline's stage list (`features/sales/stage-tones.ts`, `stage-mark.tsx`). Since 2026-12-09 (owner, ADR-0129 amended) an order that is neither sold nor cancelled never lands in a stage after a live SALE or TRANSFER stage of the target pipeline, whoever moves it (`SALE_STAGE_SKIPPED`, 409, `params { sale, to }`); a SALE, TRANSFER or CANCEL stage itself is always a legal target. Since 2026-12-26 (ADR-0129 amended) a DRAFT moved into a plain or PICK stage past a live CONFIRM stage of the target pipeline is submitted on the way, in the same transaction, by whoever holds that stage's MOVE right (403 `FORBIDDEN` with its `params.stageId` otherwise).
- **«Ачилтаар бэлдэх»** (ADR-0280, migration `0150_sales_pick_batches`, 2026-12-03): 2–50 orders of one pipeline's stage gathered into a batch (`sales_pick_batches`; `sales_orders.batch_id`). The board shows it as one card and moves it as one (`POST /sales-batches/:id/move`: `moveInTx` per order in one transaction, the stage's action per order; a refusal's `params.orderNumber` names the order); a batched order alone answers `ORDER_IN_BATCH` except to a CANCEL stage, and a cancel takes it out. `POST /sales-batches` (`orderIds`), `/:id/add`, `/:id/remove`, `/:id/dissolve` (stage MOVE right); `GET /sales-batches/:id` per warehouse each product once with every orderer's share; `GET /sales-batches/work` (the staff app's list), `GET /:id/picks/:warehouseId/info`, `POST /:id/picks/:warehouseId/take|pick` drive each order's part through `SalesPicksService`. `GET /sales-picks` rows carry `batchId`. The A4 sheet per warehouse is `/sales/batches/:id/print`. Since 2026-12-26 (owner) the office's «Бараа засах» (`batch-edit-dialog.tsx`) lists each warehouse's products in the order and under the row numbers of that sheet, with a one-press 0 per product: both go through `inSheetOrder` (`batch-items.ts`: shelf by shelf, then the products without one, «Тавиургүй» counting as none, by name in a named collation, since browsers sort Mongolian each in their own way). A card carries its batch's other live orders by status and warehouses' parts (`batchRest`), so a filtered board tells what goes along unseen, and how far the whole batch is.
- **Transfer boards name the employee** (owner 2026-12-26): there the halls' own staff order, so the cards, the list, the questions and the open order's head name who entered the order instead of the customer (`ordererOf`), and the board, the list and the Excel are narrowed to one of them (`createdById`; the choices from `GET /sales-pipelines/:id/authors`). The order's own «Харилцагч» field and the printed papers keep the customer.
- **A transfer is not paid for** (owner 2026-12-28, `takesPayment`): a transfer board's cards, list, filters, open order (read or edited), new orders and papers neither show nor ask a payment method. The order keeps the one it was sent with (`CASH` for one made on the board; the staff app's checkout still asks), and a sales board it is moved to shows it. Sales boards are as they were.
- **Picking by warehouse** (ADR-0126): `sales_order_picks` holds a part per order and warehouse (OPEN → PICKING → DONE, the picker, the times), made at the confirmation and kept in step with edits. A keeper takes their part (`POST /sales-orders/:id/picks/:warehouseId/take`) and confirms its counts (`…/pick`). The lead (`sales.orders.pickLead`) hands a part over (`…/assign`, candidates from `GET /sales-picks/pickers`; the keeper's work list for the staff app is `GET /sales-picks`, ADR-0132) and opens a done part again (`…/reopen`: the goods go back to their shelves as a shelf move, the lines get new ids and are reserved again). The order is PACKED when every part is done; a SALE or TRANSFER move before that answers `PICK_INCOMPLETE` with the missing warehouses. An edit that takes the last unfinished warehouse off a PICKING order leaves every part done with no pick to follow, so the edit, and the SALE or TRANSFER gate for an order already left so, set PACKED (`SalesPicksService.settleInTx`, 2026-12-09). The board's cards carry the parts the caller sees, and the cards and the list take a `warehouseId` filter (no separate page, owner 2026-10-31). A keeper who writes only some warehouses (`isBoundKeeper`: `sales.orders.pick`, a limited write scope, no `sales.orders.pickAll`) sees and changes only their lines and parts, whatever else they hold, and an order with none of their goods is not there for them, unless they entered it or write the hall it fills; the lead (`sales.orders.pickAll`) works every warehouse; `?kind=DELIVERY_NOTE` reads the customer's document whole (ADR-0415, `Access.warehousesOn`). The admin (`sales.boards.manage`) changes a CONFIRMED, PICKING or PACKED order; only the changed warehouses are picked again. Since ADR-0130 the picking lives in the «Бараа» tab (each part a card heading its lines), a short count is the deduction («Хасалт»; the ordered quantity stays, the sale invoices the picked one), every part change moves the order's `updated_at`, and a save with a stale `expectedUpdatedAt` is refused (`ORDER_CHANGED`).
- **Pipelines** (ADR-0057):
  - boards group pipelines, which hold the stages;
  - the warehouse sales page shows a pipeline as a board or as a list;
  - pipelines can be PRIVATE or own-orders-only, and one rights predicate covers every read;
  - finished orders can be archived and each stage has a shared card sort;
  - orders are numbered when created, in the company format.
- **Labels and paper** (ADR-0058): each order's label is its payment method (a sales board's order only), the card names who entered it, and both documents print on A4 or an 80 mm roll.
- **The order panel** (ADR-0059): an erxes-like deal view where an order is read, edited (header and products), moved along its stages and filled; new orders start from their customer in a dialog.
- **The customer app's channel** (ADR-0079 #5, ADR-0082, 2026-10-19): `CUSTOMER_APP` orders land only on a stage without an action in a pipeline every reader sees; `customer_user_id` names the store's account; `ORDER_LISTENER` tells notifications of confirmations and cancellations; `CustomerOrdersService` and the exported shop read model serve the `customer` module's routes.
- **The phone AI line's channel** (ADR-0232, 2026-11-20): `PHONE_AI` orders are drafts the phone line's AI agent takes from a caller who confirmed by voice (`modules/phone-agent`). They follow the app channel's rule: they land only on a stage without an action in a SALES pipeline every reader sees (`UNATTENDED_CHANNELS` of `@tugeel/shared/sales`), chosen in the sales settings beside `CUSTOMER_APP`; their author is the line (`PhoneLineActor`, `created_by` null, events labelled `phone-ai`); payment CREDIT and the next day as the delivery date, both changed by staff at the confirm, where stock is reserved and credit is checked as for any draft.
- **The sales-rep app's API** (ADR-0061, built 2026-10-15 for `apps/mobile`): `/sales-rep/*` gives a rep the stages they may place orders on, the shop (sale-ready products with wholesale unit prices and free stock), active customers, a new order created on the chosen stage (confirmed in the same transaction on a CONFIRM stage) and their own orders by days and search; since ADR-0068 the shop filters (category, home warehouse, main supplier, stock free at home), sorts (NEW, by base price) and lists the suppliers to filter by.

The rest of the sales reps' work (zones, visits, collections) comes in delivery 7 and the POS in delivery 9.
- **Code:** `apps/api/src/modules/sales/` (the rep facade: `controllers/sales-rep.controller.ts`, `services/sales-rep-orders.service.ts`, `services/sales-rep-shop.service.ts`, `services/rep-access.ts`, the card's mapper `controllers/rep-mappers.ts`); shared rules in `packages/shared/src/sales`; screens in `apps/web/src/features/sales/`; the app in `apps/mobile` (`docs/modules/mobile.md`).
- **Decisions:** ADR-0055, ADR-0056 (boards, stages, picking, the sale), ADR-0057 (pipelines, rights, numbers, the page), ADR-0058 (the payment label, A4 or 80 mm paper), ADR-0059 (the order panel), ADR-0061 (the sales-rep app), ADR-0068 (its design: filters, sorts, suppliers, orders by days), ADR-0048 #4 (quotes in parts), ADR-0044 (only complete products are sold), ADR-0009, ADR-0010.
- **Architecture:** §5.3 (reservations) and §5.6 (the state machine).

sales depends on these modules, always through their `index.ts`:
- `identity`: audit, numbering, access.
- `catalog`: products, units; `ProductQueryService` for the rep's shop.
- `partners`: customers, addresses, and the customer search `CustomersService.idsWhere`; `list` / `get` for the rep's customer picker.
- `pricing`: the quote; `ProductPricesService.tablesOf` for the shop's unit prices.
- `inventory`: home warehouses, `ReservationService`, `StockPostingService`.

Finance answers two hooks of `sales/hooks.ts` (`CREDIT_CHECKER`, `SALE_SINK`; ADR-0060 #1) and notifications the third (`SALE_LISTENER`, ADR-0062 #4); both import only those contracts from `sales/index.ts`; delivery will import sales too.

## 1. Owner's answers behind the design (2026-10-15)

**Office orders**
- The office enters the orders customers phone in; sales reps take orders in their app later (delivery 7).
- «Илгээх» confirms at once and reserves the stock (no second person while credit checks allow all).
- Each order has a delivery date (Claude's default: tomorrow; today allowed) and an address chosen from the customer's.
- A customer picks up or gets a truck delivery, chosen per order.
- Each line ships from its product's home warehouse; a product without one is not ordered.
- Quantities are entered in a chosen unit (box, block, piece).
- The office cancels an order before it is packed.
- An order carries a note, a contact person with a phone, and a payment method: cash, bank transfer or credit.

**Pipelines (ADR-0057)**
- Boards → pipelines → stages, as in erxes.
- The menu «Борлуулалт» → «Агуулахын борлуулалт» (the POS page joins in delivery 9).
- A stage's «⋯» menu: sort, print the documents of its cards, archive the finished cards, archive the stage. No favourites.
- A pipeline has a name, a board, a visibility, manage roles and stages, plus «own orders only»; since ADR-0126 a kind, «Борлуулалтын» (SALES: NONE, CONFIRM, PICK, SALE, CANCEL) or «Шилжүүлгийн» (TRANSFER: NONE, CONFIRM, PICK, TRANSFER, CANCEL; the customer app never lands there, the store's seller sends from the rep app into its first stage); since ADR-0125 a transfer pipeline's «Шилжүүлэх дэлгүүр», the active STORE warehouse its «Дэлгүүрт шилжүүлэх» (TRANSFER) stage fills — a TRANSFER stage without it is refused (`PIPELINE_TRANSFER_STAGE_NEEDS_STORE`), as is any other warehouse (`PIPELINE_TRANSFER_WAREHOUSE_INVALID`).
- A stage's HIDE roles (ADR-0387) do not see it nor its orders, `sales.boards.manage` included, unless the person is scoped to the pipeline's `keeper_warehouse_id`.
- Order numbers look like `20261005_0001`: one numbering whatever the board, given when the order is created.
- «+» appears only on stages without an action.

## 2. Owned tables (migrations `0023_sales_orders`, `0024_sales_boards`, `0025_sales_pipelines`)

| Table | Holds | Guards |
|---|---|---|
| `sales_orders` | one row per order: <br>• `number` in the company format, drawn at creation (`20261015_0001`; older orders keep `SO-YYYY-NNNNNN`; NULL only on drafts made before ADR-0057) <br>• `channel` (ADMIN today), `status`, `customer_id` <br>• `fulfilment` PICKUP/DELIVERY, `delivery_date` <br>• `address_id` + the copied `address_text` / `address_lat` / `address_lng` <br>• `contact_name`, `contact_phone` (E.164) <br>• `payment_method` CASH/BANK_TRANSFER/CREDIT, `note` <br>• `price_date`, `subtotal` / `discount_total` / `total` <br>• submitted / confirmed / cancelled stamps and `cancel_reason` | • a submitted order has a number, a price date and a total <br>• DRAFT exactly when neither submitted nor cancelled <br>• CANCELLED exactly with `cancelled_at` <br>• a submitted DELIVERY has an address <br>• lengths; `total = subtotal − discount_total` <br>• unique number <br>• `REVOKE DELETE, TRUNCATE` from app |
| `sales_order_lines` | `line_no`, product, unit, `qty` (in the unit), `factor_snapshot`, `qty_base`, `warehouse_id` (the home), `qty_approved` (reserved) and `qty_backordered`, `qty_picked` + `pick_bin_id` (the confirmed pick), `qty_picked_before` (the count taken back by a reopen: the pick screens start from it, nothing is posted or billed from it; migration `0180_pick_count_kept`, owner 2026-12-10), `qty_delivered` (the sale), line totals | quantities positive; approved + backordered ≤ qty base; `total = subtotal − discount`; lines are replaced when an order is edited (DELETE allowed, TRUNCATE revoked) |
| `sales_order_line_parts` | the quote's parts frozen at submit (ADR-0048 #4) | basis list; money signs; app may delete them when an order is edited (0024) |
| `order_status_events` | every state change: from, to, reason, actor, time | `REVOKE UPDATE, DELETE, TRUNCATE` |
| `sales_boards` | a group of pipelines: name, optional branch, position, archived | name 1–80; `REVOKE DELETE, TRUNCATE` |
| `sales_order_picks` | a warehouse's part of an order (ADR-0126): `(order_id, warehouse_id)` PK, `status` OPEN/PICKING/DONE, `picker_id`, `started_at`, `done_at` | status list; a picker exactly when not OPEN; `done_at` exactly when DONE |
| `sales_pipelines` | a pipeline: board, name, position, `visibility` PUBLIC/PRIVATE, `own_orders_only`, `kind` SALES/TRANSFER (ADR-0126), `transfer_warehouse_id` (the STORE a TRANSFER stage fills, ADR-0125; null = none), archived, creator | name 1–80; `REVOKE DELETE, TRUNCATE` |
| `sales_stages` | a pipeline's stage: name, position, `action` NONE/CONFIRM/PICK/SALE/TRANSFER/CANCEL, `print_pick_list`, `print_delivery_note`, `ebarimt` (migration 0100, ADR-0185: «e-Barimt гаргах» — a sale on this stage prepares the invoice's e-Barimt receipt; default false, CHECK `sales_stages_ebarimt`: only on a SALE stage), `ebarimt_buyer` (migration 0164, ADR-0302: CUSTOMER/CITIZEN/ORGANIZATION), `card_sort` NEWEST/OLDEST/DELIVERY/TOTAL/WAITING, archived | action and sort lists; unique `(pipeline_id, id)`; `REVOKE DELETE, TRUNCATE` |
| `sales_pipeline_roles`, `sales_stage_roles` | roles per right: pipelines VIEW / MANAGE / ALL_ORDERS, stages VIEW / EDIT / MOVE | PK (id, role, right); dropped with the role (`ON DELETE CASCADE`) |
| `sales_channel_defaults` | per channel: the pipeline and stage its new orders land in | channel PK; `(pipeline_id, stage_id)` → the stage of that pipeline; CUSTOMER_APP only on a stage without an action in a pipeline that is not own-orders-only (the service refuses `customerAppStage` in the channel settings and in a pipeline save; ADR-0079 #5); PHONE_AI the same (`phoneAiStage`, ADR-0232 #8) |
| `sales_stage_moves` | every card move: order, from, to, actor, time | `REVOKE UPDATE, DELETE, TRUNCATE` |
| `sales_settings` | one row (`id = 1`): `number_pattern`, `number_digits`, who changed it and when; no row = the shared defaults | pattern ends with a non-digit; digits 1–8; `REVOKE DELETE, TRUNCATE` |
| `app_settings` (`0062_app_settings`, ADR-0127) | one row (`id = 1`), the two apps' settings: `assortment_segment_id` (the PRODUCT segment «Bto300» sells from, ADR-0164, no foreign key — re-checked through catalog's segment directory on every read; null = every sale-ready product), `home_promotions` / `home_discounts` / `home_new` (the fixed home sections, default on), `min_order_amount` (whole MNT the customer app's order must reach; null = none), `app_name` (≤ 40), `app_color` (`#RRGGBB`), who changed it and when; no row = the defaults | CHECKs on the amount (≥ 0), the name's length and the colour's shape; `REVOKE DELETE, TRUNCATE` |
| `staff_app_assortments`, `staff_app_assortment_segments`, `staff_app_assortment_users` (`0082`, ADR-0164) | a setting of which products the staff app shows whom: title 1–120, soft `deleted_at`; any number of product segments (no foreign key, re-checked on read) and staff |
| `app_stock_warehouses` (`0091_app_stock`, ADR-0173 #1) | per app (`CUSTOMER`, `STAFF`) the warehouses whose home-warehouse stock it counts; no row for an app = every warehouse; no foreign key (re-read through the org directory, an archived one drops out); `app_settings.customer_stock_display` (`WORDS` default, `NUMBER`) in the same migration | PK (app, warehouse); `REVOKE TRUNCATE` |

`sales_orders` also carries:
- `pipeline_id`, `stage_id`, `stage_entered_at` (all three or none; `(pipeline_id, stage_id)` → the stage of that pipeline);
- `archived_at` / `archived_by` (only on DELIVERED, INVOICED, CLOSED or CANCELLED orders);
- `customer_user_id` → identity's `customer_users` (migration `0031_customer_app`), set exactly on CUSTOMER_APP orders (CHECK `sales_orders_customer_app`);
- `picked_at` / `picked_by` and `delivered_at` / `delivered_by` (a sale needs a pick).

Indexes: `(stage_id, id) WHERE archived_at IS NULL` for the board, `(pipeline_id, id)` for the list.

AI views (ADR-0045):
- `ai.sales_orders` names the board, pipeline and stage and carries `picked_at`, `delivered_at` and `archived_at`.
- `ai.sales_order_lines` carries `qty_picked` and `qty_delivered`.
- `ai.stock_movements` names `SO` documents.
- Datasets: `AI_DATASETS`, mn.json `ai.datasets`.

ADR-0143 (migration `0068_sales_document_templates`): `sales_document_templates` (kind PICK_LIST / DELIVERY_NOTE, published `layout`, `draft`, `version`, one `is_default` per kind; `REVOKE TRUNCATE`), `sales_document_template_versions` (append-only), `sales_pipelines.pick_list_template_id` / `delivery_note_template_id` (null: the default).

ADR-0175 (migration `0092_sales_excluded_lines`): `sales_order_excluded_lines` holds a line taken off a reserved order (product, unit, quantity, warehouse, totals, its frozen `parts` as JSON, `excluded_by` / `excluded_at`, `restored_by` / `restored_at`). The line leaves `sales_order_lines`, so no reader of an order's lines needs a filter. A restore stamps the row; `REVOKE DELETE, TRUNCATE`.

ADR-0178 (migration `0095_sales_original_qty`): `sales_order_lines.original_qty` and `sales_order_excluded_lines.original_qty` (`NUMERIC(14,3)`, the line's unit, nullable, `> 0`): the quantity first ordered; existing rows backfilled from the change versions (ADR-0147).

ADR-0217 (migration `0110_sales_free_qty`): `sales_order_lines.free_qty_base` and `sales_order_excluded_lines.free_qty_base` (`NUMERIC(14,3)`, base units, nullable; on the line `> 0` and `<= qty_base`): the free units an N+M gave the line when its prices were frozen (submit on every channel, a line edit's requote; kept through exclude / restore and reopen). Older lines have none. The order line's `freeQtyBase` lets picking (staff app, office order products, printed pick list) show «34 ш (үндсэн 33 + бонус: 1)»; the picker still picks the total. `GET /sales-rep/products?bonus=true` keeps the products a BONUS program marks in today's deal book («Бонустай бараа»).

ADR-0179 (migration `0096_sales_loading`): `sales_order_loads` is a driver's loading of an order (`driver_id`, `loaded_at`, `from_stage_id` / `to_stage_id` when the card moved, `undone_at` / `undone_by` when taken back; one live row per order by a partial unique index; `REVOKE DELETE, TRUNCATE`). `sales_pipelines.loaded_stage_id` (composite FK to the pipeline's own stage) is the stage a loaded, sold order moves into; the migration set it on SALES pipelines with a no-action stage named «Ачигдсан…».

ADR-0314 (migration `0177_sales_transfer_corrections`): `sales_transfer_corrections` is one correction of one of a transfer order's pushes (`order_id`, `transfer_id` the original, `return_transfer_id` the store back to the source, `extra_transfer_id` the source to the store, `note`, `created_by`), with `sales_transfer_correction_lines` (product, `qty_before`, `qty_after`, base units). Written once: UPDATE, DELETE and TRUNCATE are revoked from `app`. Since `0268_transfer_edits` (ADR-0432) both transfer ids are null: the original push itself was edited.

## 3. Public API (`modules/sales/index.ts`)

| Export | Use |
|---|---|
| `SalesModule` / `SalesHttpModule` | the services; + the controllers (api). The credit checker and the sale sink are resolved from finance through `ModuleRef` (`strict: false`); without finance every order passes and a sale ends DELIVERED |
| `SalesOrdersService.create / update / submit / move / pickInfo / pick / cancel / archive / unarchive / get / list / productInfo` | the order paths; each takes the caller's `AuthContext`. A SYSTEM actor skips the rights check |
| `SalesOrdersService.shelvesOf(warehouseId, productIds)` | per product the shelf a pick form proposes (the fixed one, else the fullest) and those holding it, read once for an order or a batch |
| `SalesOrdersService.createInTx(tx, ctx, input, { channel, placement, numberLater? })`, `submitDraftInTx(tx, actor, id)` | a draft on a channel and its submit inside the caller's transaction (the rep facade, ADR-0061 #6): `placement` runs after the header checks; `numberLater` leaves the number to the submit, drawn after the stock's locks |
| `SalesAccessService.load(ctx)` | the caller's rights on pipelines and stages, and the SQL predicate every order read and action uses (ADR-0057 #2) |
| `SalesBoardsService` | the board groups: `tree`, create, rename, archive |
| `SalesPipelinesService` | pipelines and stages: `get`, `save` (whole, with the ordered stages), `copy`, `archive` / `unarchive`, `archiveStage`, `setSort`, `placementFor`, `lockStage(tx, stageId)` (the pipeline, then the stage, FOR SHARE), `stageRights`, `namesOf`, `printsOf` |
| `SalesOrderQueryService` | reads for the screens: `cards`, `list`, `details(ids)`; ADR-0109: `openExposureInTx(tx, customerId, exceptOrderId?)` (the confirmed orders not yet invoiced, under the caller's customer lock: the order confirmation's credit check; the till does not count them since ADR-0408) |
| `SalesSettingsService` | the number format, the channel defaults, `allocateNumber(tx)` |
| `AppSettingsService`, `AppSettings`, `AppSettingsInput`, `Assortment`, `APP_SETTINGS_MANAGE` (ADR-0127) | the apps' settings row: `current()` (defaults when none), `assortment()` (the live segment the shop narrows to, or `broken` when the setting names an archived one), `assortmentSegmentId()`, `update(ctx, input)` (the whole row; `customer.home.manage`; one audit row). Read by the customer module's home, account and order services |
| `CREDIT_CHECKER`, `CreditChecker`, `CreditCheckInput`, `CreditDecision` | the hook finance binds (ADR-0060 #1, #2): `check(tx, { customer, orderId, amount, openOrders })` → ok, or refused with `reason` HOLD / OVERDUE / LIMIT and the amounts of the 409 `CREDIT_BLOCKED` |
| `SALE_SINK`, `SaleSink`, `SaleSnapshot`, `SoldLine`, `SoldPart` | the hook finance binds (ADR-0060 #3): `onSold(tx, actor, snapshot)` invoices the delivered quantities and returns the invoice, or null when nothing was delivered |
| `SALE_LISTENER`, `SaleListener`, `SaleNotice` | the hook notifications binds (ADR-0062 #4): `onSale(tx, notice)` with the order id and number, channel, author, customer, frozen total and the invoice's id, number and total (ADR-0082), inside the sale's transaction; never caught |
| `ORDER_LISTENER`, `OrderListener`, `OrderConfirmedNotice`, `OrderCancelledNotice`, `BackorderedLine` | the second hook notifications binds (ADR-0082 #5): `onConfirmed` at the end of every submit (number, total, how many lines wait for stock and the first five of them in the line's unit when it divides) and `onCancelled` with the reason; inside the caller's transaction, never caught |
| `CustomerOrdersService` | the customer app's reads (ADR-0079 #6): `recentProducts(customerId, fromDay)` (ADR-0093 #5: the products of the store's orders with lines created on `fromDay` or later, every channel, cancelled left out; the most orders first, then the latest), `page(customerId, { from?, to?, cursor, limit })` (every order of the store with lines, any channel, archived included, newest first; state, the rep's name, totals or a pending order's estimate, backorders, the cancel reason; the first page's summary), `detail(customerId, id)` (404 for another store's or an empty order), `reorderLines`, `openExposureOf(customerId)` (the credit check's sum, without a lock) |
| `SalesRepShopService`, `RepProduct`, `RepProductQuery` | the shop read model, exported for the customer app (ADR-0127 #1: every read — the page, `index()`, `productsOf`, `thumbs`, `suppliers` — is narrowed to the assortment segment when one is set; `assertListed(ids)` / `assertUnitsListed(unitIds)` refuse an app order's products outside it, 409 `PRODUCT_NOT_IN_APP`): `onlyIds` (favourites, deals, new), `withHome` (a home warehouse required), and on every product `minLevel` (the home minimum) and `packBase` (the base units of the pack the warehouse price is set in); `index()` (ADR-0093 #5): every product the customer app lists, in the NEW order, with its category and sale-ready moment (catalog's `ProductQueryService.index`, one query); `dealBook(today?)` (pricing's WHOLESALE `DealBook`) and `withDeals(rows, book?)` → `RepShopProduct` (each row with `deal`, the badge, and `dealPrice`, one base unit in whole packs after the unconditional programs, kept only below `basePrice`; one batch per call, today's book when none is given): the one place the badge rule is applied, for the rep routes and the customer app's cards alike (the owner, 2026-10-23) |
| `ShopScope`, `customerScope()`, `staffScope(ctx)` (ADR-0164) | whose shop a read is for: every read of `SalesRepShopService` takes one |
| `StaffAppAssortmentsService` (ADR-0164) | the settings: `list`, `create`, `update`, `remove` (soft), `segmentIdsOf(userId)` (the union of live segments, null when nothing narrows) |
| `toRepProductDto`, `SalesRepProductDto` | the rep product's wire shape, exported so the rep home's routes (customer module, `docs/modules/customer.md` §4) send the same card as `/sales-rep/products` |
| `SalesPipelinesService.customerAppPlacement(tx)` / `customerAppOpen()` | where an app order lands: the CUSTOMER_APP default locked FOR SHARE and read under the lock — live, action NONE, not own-orders-only — else 409 `CUSTOMER_APP_CLOSED`; whether app orders are accepted now |
| `SalesPipelinesService.phoneAiPlacement(tx)` / `phoneAiOpen()` | the same for the PHONE_AI default (ADR-0232 #8), under the same locks and rule; `phoneAiPlacement` answers null when nothing takes them and `phone-agent` raises its own 409 `PHONE_AI_CLOSED` |
| `SalesOrdersService.createInTx(tx, creator, …)` | `creator` is an `AuthContext` or a `CustomerActor` (ADR-0082 #3): a customer's order has no `created_by`, carries `customer_user_id`, and its events are labelled `customer-app` (`CUSTOMER_APP_LABEL`) |
| `SalesOrdersService.createInTx` with a `PhoneLineActor`, `numberOf(tx, id)`; `CustomerOrdersService.statusOf(customerId, { number?, limit? })` | the phone line's draft (channel `PHONE_AI`, no `created_by`, no `customer_user_id`, events labelled `phone-ai`, `PHONE_AI_LABEL`), its number read in the same transaction, and a store's own orders' standing without amounts (ADR-0232 #6) |

`SalesRepOrdersService` (`context`, `create`, `list`, `map`, `storeOrders`, `get`) and `SalesRepShopService` (`productPage`, `productsOf`, `suppliers`, `customerPage`, `customer`) serve only `/sales-rep/*` and are not exported. The shop reads catalog's `ProductQueryService` (the list with a condition tree and `onlyIds`, `imagesOf`, `unitFlagsOf`) and `ProductFiltersService`, pricing's `shopPricesOf`, `orderedByBasePrice` and `ProductDealsService` (`book`, `dealsOf`, `packPrices`), partners' `mainSupplierCounts` and inventory's `productIdsAvailableAtHome` (ADR-0068); the map reads partners' `CustomersService.located`; a store's order history (ADR-0068 #23) checks partners' `CustomersService.isVisible` and names the takers through identity's `UserNamesService.namesOf`; a draft's estimate (ADR-0068 #20) runs pricing's `PriceQuoteService.quote` outside any transaction.

## 4. REST surface

Permissions:
- `sales.orders.read` (OFFICE, ACCOUNTANT, WAREHOUSE, ADMIN) reads.
- `sales.orders.manage` (OFFICE, ADMIN; assignable) creates, submits and cancels.
- `sales.orders.pick` (WAREHOUSE, ADMIN) picks.
- `sales.boards.manage` (ADMIN; assignable) configures.
- `sales.orders.rep` (SALES_REP, ADMIN; assignable) opens `/sales-rep/*` only (ADR-0061 #5): a rep holds neither `sales.orders.read` nor `manage`, nor `partners.customers.read`. `/sales-rep/*` answers with the caller's own orders, with one exception: a store's order history (`GET /sales-rep/customers/:id/orders`, ADR-0068 #23) lists every order of the store, everyone's, as rows only; only the caller's own open.

Every board, pipeline and stage route carries `sales.orders.read`; the service checks the rest.

| Method and path | Notes |
|---|---|
| `GET /sales-orders?pipelineId \| pipeline=none&stageId&status&archived=exclude\|include\|only&q&customerId&mine&channel&fulfilment&paymentMethod&deliveryFrom&deliveryTo` | Keyset, newest first. Only what the caller may see. `q` matches the number, or customers through `idsWhere`. Rows carry the pipeline and stage names, `archivedAt`, `createdByName` and `paymentMethod` (the label, ADR-0058). `total` on the first page |
| `GET /sales-orders/export.xlsx` (the list's query) | The listed orders' lines as one sheet (≤ 5,000 orders): number, dates, customer, board, pipeline, stage, status, warehouse, picker, product, ordered, reserved, picked, the deduction (ordered − picked, ADR-0130) and the amounts; only the caller's warehouses' lines. «Excel татах» on the board and the list (2026-11-03) |
| `POST /sales-orders/:id/reprint` (200) [`sales.orders.reprint`] | ADR-0313: any order (no stage or warehouse narrowing) in the detail's shape at its prepared quantities (`qty_picked`, else `qty_delivered`), in base units, priced by `invoicePartsFor`; unprepared lines left out, header sums of the kept lines; changes nothing, audit `REPRINT`; 409 `REPRINT_NOTHING_PREPARED`. The web's `/sales/orders/:id/print/DELIVERY_NOTE?reprint=1` |
| `GET /sales-orders/batch?ids=…` | Up to 100 orders, full, for printing; unseen ids are left out |
| `GET /sales-orders/product-info?productIds=1,2` | Per product: home warehouse, `sellable` (active and complete), base units available there |
| `GET /sales-orders/:id` | Header (board, pipeline, stage, the caller's `rights`), lines with parts, events and moves with `actorName` (moves also `fromStageName` / `toStageName`, ADR-0059). 404 when not visible |
| `POST /sales-orders` (`Idempotency-Key`) | A draft, **numbered**: header + lines (≤ `ORDER_LIMITS.maxLines`, 3,000 since 2026-12-28; the hall's automatic orders keep their own split), `pipelineId?`, `stageId?` (#4). Refusals: `PRODUCT_NOT_SELLABLE`, `PRODUCT_NO_HOME`, `errors[].path = lines.N`, the shared header checks; the customer must be active |
| `PUT /sales-orders/:id` | DRAFT or CONFIRMED until picking. Replaces header and lines (the customer does not change). An `expectedUpdatedAt` older than the stored `updated_at` is refused with `ORDER_CHANGED` (ADR-0130). Needs the stage's EDIT right, or `sales.orders.manage` without a pipeline |
| `POST /sales-orders/:id/submit`, `/cancel` (200, `Idempotency-Key`) | DRAFT → CONFIRMED; `{ reason }` → CANCELLED |
| `POST /sales-orders/:id/move` (200, `Idempotency-Key`; the stage's MOVE right) | `{ stageId, reason? }`: a live stage of the order's pipeline. Runs the stage action. Answers `{ order, print }` unfiltered |
| `GET /sales-orders/:id/pick-info`, `POST /sales-orders/:id/pick` (`sales.orders.pick` + the write scope of every line's warehouse) | As ADR-0056 #5 |
| `POST /sales-orders/:id/archive`, `/unarchive` (200; the stage's EDIT right) | Only finished orders (`ORDER_STATE_INVALID`, `expected: FINISHED`) |
| `GET /sales-boards` | The tree: boards with the pipelines the caller sees; managers also see empty and archived ones (`?archived=true`) |
| `GET /sales-boards/counts` [`sales.orders.read`] | ADR-0404: per live pipeline the caller sees `{ pipelineId, open }`, the orders not sold, moved or cancelled yet, archived ones left out; a pipeline without any is absent. One grouped query |
| `GET /sales-boards/overview` [`sales.boards.overview`] | ADR-0388: per pipeline the caller sees `waiting` (`unconfirmed` of them), `preparing`, `ready`, `late`, its warehouses' unfinished parts with the longest wait; `next` and `watch`, ten orders each by `byUrgency` (ADR-0409) |
| `POST /sales-boards`, `PUT /sales-boards/:id`, `DELETE /sales-boards/:id` | `sales.boards.manage`. Name and branch. Archiving is refused while a live pipeline remains (`BOARD_NOT_EMPTY`) |
| `GET /sales-pipelines/:id` | Settings, roles, stages with the caller's `canView` / `canEdit` / `canMove`, `canManage`, `seesAll` |
| `POST /sales-pipelines`, `PUT /sales-pipelines/:id` | A whole save: name, board, visibility, `ownOrdersOnly`, roles, and the ordered stages (a stage without `id` is new; a live stage left out is archived, `STAGE_IN_USE`). Creating needs the permission; saving needs it or a MANAGE role |
| `POST /sales-pipelines/:id/copy` | `{ name, boardId }`: stages and roles, never orders or defaults |
| `POST /sales-pipelines/:id/archive`, `/unarchive` | Archive: `PIPELINE_IN_USE` while an unfinished order sits in it; its channel defaults go. Unarchive: refused while its board is archived |
| `GET /sales-pipelines/:id/authors` [`sales.orders.read`] | Who entered the orders the caller sees there, by name: `{ id, name, orders }`, `orders` those standing on the board; without one, whoever entered an order within 90 days |
| `GET /sales-pipelines/:id/cards?q&customerId&mine&createdById&channel&fulfilment&paymentMethod&deliveryFrom&deliveryTo` | Per visible stage `{ stageId, count, total, cards }`: the first 200 in the stage's sort, archived orders left out. A card carries `paymentMethod` and `createdByName` (ADR-0058) |
| `DELETE /sales-stages/:id` | Archive from the board's menu (manager or MANAGE) |
| `PUT /sales-stages/:id/sort` | `{ sort }`; stage EDIT |
| `POST /sales-stages/:id/archive-cards` | Every finished, unarchived order of the stage → `{ archived }`; stage EDIT |
| `GET /sales-settings/numbering`, `PUT /sales-settings/numbering` | `{ pattern, digits, updatedAt }` (the shared defaults until first saved). PUT: `sales.boards.manage`; the shared rules' issues at `pattern` / `digits`. The dialog's example is computed in the browser (`renderOrderNumber`, counter 1) |
| `GET /sales-settings/channels`, `PUT /sales-settings/channels` | Where each channel's new orders land (pipeline, stage); PUT: `sales.boards.manage` |
| `GET /app-settings`, `PUT /app-settings` [`customer.home.manage`] (ADR-0127) | the apps' settings: `assortmentSegmentId`, `assortment { segmentId, segmentName, broken }`, `shopProductCount` (what the customer app lists now), `homeSections { PROMOTIONS, DISCOUNTS, NEW }`, `minOrderAmount`, `appName`, `appColor`, `updatedAt`; PUT takes the whole row (a segment must be a live PRODUCT one, 422 at `assortmentSegmentId`; the colour `#RRGGBB`) |
| `GET`, `POST`, `PUT /:id`, `DELETE /:id` under `/app-settings/staff-assortments` [`customer.home.manage`] (ADR-0164) | the staff app's settings: `title`, `segmentIds`, `userIds`, each list at least one; the answer names the live segments, `goneSegmentCount` and the staff |
| `GET /app-settings/branding` [public] | `{ appName, appColor }` for the apps' sign-in screens, before a token |
| `GET /sales-rep/stock/live` [`sales.orders.rep`], `GET /customer-app/stock/live` [customer token] (ADR-0173 #4) | server-sent events (`text/event-stream`, documented so the isolation checks cover them): `ready`, `stock` `{ items }` (staff: `productId`, `available`, `stockBlocked`; «Bto300»: `productId`, `stock` word, `available` only under NUMBER), `resync`, `ping` every 20 s; the stream ends at the token's expiry. `LiveStockHub` (api only) listens on `bto_stock` with one connection opened by the first stream |

**The rep app** (`/sales-rep/*`, every route `sales.orders.rep`, ADR-0061 #5):

| Method and path | Notes |
|---|---|
| `GET /sales-rep/context` | `{ today, boards, defaultStageId, warehouses, branchNames }`: the server's business date (the phone never computes one); the boards (each with its `branchName`) → pipelines → stages the caller may place on (#5 below); the SALES_REP channel default when it is one of them; the ACTIVE WHOLESALE warehouses with their branches (the shop's location filter); the branches of the caller's write scope, TRANSIT left out (empty when unscoped) |
| `POST /sales-rep/orders` (`Idempotency-Key`) | The office order's header and lines with `stageId` instead of `pipelineId`; 201 with the order. A stage the caller may not place on: `VALIDATION_FAILED` at `stageId` (`repStage`). Otherwise the office's refusals (`PRODUCT_NOT_SELLABLE`, `PRODUCT_NO_HOME`, `CUSTOMER_INACTIVE`, `PRICE_MISSING`, `errors[].path = lines.N`) |
| `GET /sales-rep/orders?from&to&q&customerId&productId&paymentMethod&fulfilment&state&cursor&limit` | The caller's own SALES_REP orders created on the Ulaanbaatar days `from`…`to` (both included, real days, at most 366: else `VALIDATION_FAILED` at `from`/`to`), newest first; `q` finds an order number or a customer as the office list does (`filterSql`); `customerId`, `paymentMethod` (CASH/BANK_TRANSFER/CREDIT) and `fulfilment` (PICKUP/DELIVERY) through `filterSql` too, `productId` keeps the orders with a line of that product, `state` (`REP_ORDER_STATES`: DRAFT; ACTIVE = SUBMITTED, APPROVAL_PENDING, CONFIRMED, PICKING, PACKED, DISPATCHED, DELIVERY_FAILED; SOLD = DELIVERED, INVOICED, CLOSED; CANCELLED, by `repOrderStatusesOf`); the first page carries `summary { count, total, drafts, draftsEstimate }` over the range, search and filters (total of the orders not cancelled; `draftsEstimate` the sum of the kept drafts' estimates, a draft without one adding nothing, so the first page quotes every kept draft). Each row has `total` (null for a draft: prices are frozen at SUBMIT, unchanged) and `estimatedTotal` (ADR-0068 #20): a DRAFT's lines quoted as one cart by `PriceQuoteService.quote` — the resolver of `POST /pricing/quote` and the submit — on the WHOLESALE list at today's business date, whole MNT, never stored; null for every other status, or when a line has no price today or the quote refuses the lines (a superseded unit, an inexact quantity). Drafts are quoted one by one (a cart's ORDER/CATEGORY programs and quantity steps count over that cart alone), their lines loaded in one query. The month form is gone (ADR-0068 #8) |
| `GET /sales-rep/map` | `{ today, freshDays, data }` for the app's map: every ACTIVE customer the caller may see with a GPS point (`CustomersService.located`: the default address's point, else the oldest active address's), by name, each `{ customerId, code, name, phone, addressId, address, lat, lng (6 decimals), lastOrderId, lastOrderAt, lastOrderDate, stale, creditHold, creditHoldReason }` (`addressId`: the customer address whose point is shown, ADR-0068 #21; `creditHold` and its reason: the customer's manual hold, drawn black, ADR-0068 #28). The last order is the caller's own newest SALES_REP order for the customer that is not cancelled (drafts count; another rep's never), its day in Ulaanbaatar; `stale` = none, or none within `freshDays` = `REP_MAP_FRESH_DAYS` (7) days, today included (`storeIsStale`) |
| `GET /sales-rep/orders/:id` | Header, lines with parts, reserved and backordered quantities, events. A DRAFT also carries `estimatedTotal` on the order and on each line (the same quote as the list's row; a line without a price today has none, and then the order has none; `POST /sales-rep/orders` answers a draft with it too); null for every other status, whose `total` is the frozen one. 404 for any order the caller did not create through the app |
| `GET /sales-rep/products?q&categoryIds&warehouseId&supplierIds&inStock&sort&cursor&limit`, `GET /sales-rep/products/batch?productIds=1,2&priceBefore` | ACTIVE, sale-ready products (`ProductQueryService`), each with its units' WHOLESALE price today and its `basis`, `uomCode` and `isDefaultSales`, the home warehouse and the base units available there, `sellable`, `isNew` (sale-ready within 14 days), `basePrice` (one base unit in whole packs, the warehouse price; null without terms), `images` (the primary first), and «Bto300»'s discount badge `deal` (`SalesRepDeal`: kind PROMOTION / DISCOUNT, label, program, scope, effect, value, threshold, perUnitName, lastDay; null when no WHOLESALE program marks it) with `dealPrice` (one base unit in whole packs after the unconditional programs, only when lower than `basePrice`: the card strikes `basePrice` through; equal to a one-base-unit `POST /pricing/quote` for a product sold loose) — the owner, 2026-10-23: rep orders are quoted with the same programs, so the rep sees them; one `DealBook` per request (`withDeals`). Filters (ADR-0068 #5): `categoryIds` (repeated, each with its subtree), `warehouseId` (the home) and `supplierIds` (repeated, main suppliers) as one condition tree, `inStock` (free at home) as `onlyIds`; `sort` NEW (default) or PRICE_ASC/PRICE_DESC (unpriced last; above 100,000 products `SELECTION_TOO_LARGE`; a cursor names its sort and day); the first page's `total`. The batch keeps only products the list would show; `priceBefore` adds each `basePriceBefore` on that day (a price-drop notice); its products carry `deal` and `dealPrice` too. The rep home (`/sales-rep/home`, `/sales-rep/sections/:key/products`, `/sales-rep/categories/:id/page`) is served by the customer module, which owns «Bto300»'s shop window (`docs/modules/customer.md` §4) |
| `GET /sales-rep/suppliers` | The main suppliers of the shop's products (ACTIVE and sale-ready), with how many each has, the most first: the filter's supplier list |
| `GET /sales-rep/thumbs` | `{ urls }`: the primary picture's thumbnail of every product the shop lists (relative URLs that never change), for the phone to keep once (ADR-0068 #15); catalog's `primaryThumbsOf` over the same shop ids as the suppliers' list |
| `GET /sales-rep/customers?q&cursor&limit`, `GET /sales-rep/customers/:id` | ACTIVE customers (`CustomersService.list`, so `visibleTo` applies): id, code, name, phone, address. One customer: its live addresses (the default first) and contacts; 404 when not ACTIVE. No credit data |
| `ownStock`, `ownStores`, `ownOut` (owner 2026-12-10) | A caller whose write scope holds active STORE warehouses (a hall's seller or cashier ordering for the hall; `SalesRepShopService.ownStores`, an unscoped caller has none) gets on every `SalesRepProduct` `ownStock`: base units on hand in those stores, summed (null for everyone else; `available` stays the home warehouse's free stock), `ownStores` (`{ id, name }[]`) in `GET /sales-rep/context`, and the filter `ownOut=true` on `GET /sales-rep/products`: free at home and none on hand in the own stores (`StockQueryService.productIdsAvailableAtHome` less `productIdsHeldIn`); it narrows nothing for a caller without an own store. No costs |
| `GET /sales-rep/offline/products?cursor&limit` (ADR-0225 #2) | The shop for the phone's disk: every product `GET /sales-rep/products` shows the caller without a filter (`SalesRepShopService.walkPage`: `shopIds`, so ACTIVE and sale-ready within the staff app's segments, ADR-0164; the app's stock rule, ADR-0173 #1, as the list applies it), by id ascending, `limit` 1–500 (default 500); each row the list's `SalesRepProduct` (one `DealBook` per page; `basePriceBefore` always null) plus `mainSupplierId` (the supplier filter; null without one). `{ data, nextCursor }`, keyset on the id, no search, no count; a cursor not its own is `VALIDATION_FAILED` at `cursor`. Measured on the development database (12,818 products): a page of 500 ≈ 240 ms and 320 KiB, the whole walk 26 pages, ≈ 6 s and 8.2 MiB of JSON (≈ 1 MiB gzip) |
| `GET /sales-rep/offline/customers?cursor&limit` (ADR-0225 #2) | Every ACTIVE customer the caller may see (`CustomersService.idsWhere` status ACTIVE, so `visibleTo` applies), by id ascending, `limit` 1–1,000 (default 1,000): `{ id, code, name, phone, address (the default's text), creditHold, addresses [{ id, label, address, isDefault }] (live, the default first), contacts [{ name, phone }], overdue }`; four batch reads per page. No `creditHoldReason` and no other credit data. 1,404 customers: two pages, ≈ 120 ms and 0.3 MiB |
| `POST /sales-rep/orders/known` (200; not `Idempotency-Key`; ADR-0225 #5) | `{ keys }` (1–200 UUIDs, else `VALIDATION_FAILED`) → `{ data: [{ key, status: COMPLETED \| IN_PROGRESS, createdAt, orderId }] }`: one entry per key `idempotency_keys` holds for the caller (actor STAFF and the caller's id, as the interceptor scopes them; identity's `IdempotencyKeysService.knownToStaff`, one indexed read); `key` as the request spelled it; `orderId` the order a COMPLETED `POST /sales-rep/orders` answered 201 with, else null; keys not held (never seen, released by a refusal, purged after 7 days, lost by a restore) are absent. The phone asks about the orders it sent in the last three days and sends the absent ones again with the same key and body |
| `GET /sales-rep/customers/:id/orders?cursor&limit` | A store's order history (ADR-0068 #23): every order of a customer the caller may see (`CustomersService.isVisible`, else 404 `NOT_FOUND`), any channel, author and status, newest first, keyset by id (`limit` 20 by default, 1–50; `REP_STORE_ORDER_PAGE_LIMIT`). Each `{ id, number, status, channel, createdAt, createdDate, createdTime, takerName, mine, total, estimatedTotal, lineCount }`: `createdDate` / `createdTime` (HH:mm) in Ulaanbaatar; `takerName` the author's full name (null when unknown); `mine` = the caller's own SALES_REP order, exactly what `GET /sales-rep/orders/:id` opens (a rep's own order on another channel is not `mine`); `total` frozen, `estimatedTotal` a DRAFT's quote as in the list (#20). No lines and no other detail of another person's order |

ADR-0143: `GET/POST /sales/document-templates`, `GET /:id`, `PUT /:id/draft`, `POST /:id/publish|discard|default`, `POST /:id/versions/:version/restore`, `DELETE /:id` [`sales.boards.manage`]; `GET /sales/document-templates/print-layouts?pipelineIds=` [`sales.orders.read`]; the pipeline body takes `pickListTemplateId` / `deliveryNoteTemplateId` (absent: kept).

ADR-0175: `PATCH /sales-orders/:id/lines` [`sales.orders.read`; the service asks for `sales.orders.manage`, or `sales.orders.pick` with write scope on every touched warehouse] `{ expectedUpdatedAt, lines: [{lineId, qty}], exclude: [lineId], restore: [{excludedId, qty?}], add: [line] }` → the order's detail. The detail carries `excludedLines`, a board card `excluded { count, total, lines }` (the first `BOARD_LIMITS.excludedOnCard`), both limited to the caller's visible warehouses.

ADR-0409: `PATCH /sales-orders/:id/priority` [`sales.orders.read`; the service asks for `sales.orders.pickLead`, `sales.orders.manage` or `sales.orders.moveAny`] `{ urgent, promisedAt \| null }` → the order's detail, while it is still prepared (`PREPARED_FOR_STATUSES`, 409 otherwise); a changed hour lies ahead, at most 60 days (422).

ADR-0180: `PATCH /sales-orders/:id/party` [`sales.orders.party`] `{ expectedUpdatedAt, customerId, paymentMethod, addressId? }` → the order's detail, in `PARTY_EDIT_STATUSES` (DRAFT, CONFIRMED, PICKING, PACKED).

ADR-0178: `SalesOrderLine.originalQty` and `SalesOrderExcludedLine.originalQty` (string in the unit, or null for a line added after the order).

ADR-0179 (`SalesLoadingService`, the staff app's «Ачилт»): `GET /sales-loading` [`sales.orders.load`] the picked orders waiting for a truck (PACKED or sold, not archived, SALES pipeline or none, no live loading, picked in the last `LOADING_WINDOW_DAYS`), then the caller's own loadings of today; `POST /sales-loading { orderIds }` [`sales.orders.load`, Idempotency-Key, ≤ 100] loads them all or none and answers the list; `POST /sales-loading/:orderId/undo` [authenticated; the driver the same UB day or `sales.boards.manage`]. The order detail and the board card carry `loading { loadId, driverId, driverName, loadedAt } | null`; the pipeline carries and takes `loadedStageId` (absent: kept).

## 5. Rules worth knowing

- **«Хөдөлгөөний засвар» (ADR-0314, `SalesTransferCorrectionsService`).** `GET /sales-transfer-corrections/find?number=` [`sales.transfers.correct`] finds a DELIVERED order of a TRANSFER pipeline by its own number, one of its transfers' or a correction's transfer's; `POST /sales-transfer-corrections/:orderId` (idempotent) edits the changed quantities in the push itself (ADR-0432, `TransfersService.revisePushInTx`: the difference under the same `TR-` number on the next leg pair; a lack makes the stock negative, ADR-0341); an open hall check's `sent_qty` follows; `qty_delivered` follows; a good a POSTED conversion used (`DELIVERED_GOODS_USE`, bound by pos) is never lowered (`TRANSFER_CORRECTION_CONVERTED`); a changed quantity since the read refuses (`TRANSFER_CORRECTION_STALE`); `GET /sales-transfer-corrections` the latest thirty. Lock order: the order row FOR UPDATE, then stock as the picking takes it. `GET /sales-transfer-corrections/document?orderIds=` reads a movement document's orders with their history (the board's READ), `POST /sales-transfer-corrections/document` edits several orders' lines in one transaction.
- **The apps' stock (ADR-0173).** Both apps show one number per product, the home warehouse's available (sellable on hand less reserved), and only when that warehouse is ticked for the app on «Апп → Аппын бараа» (`ShopScope.countedWarehouseIds`, none ticked = all); otherwise 0, «Дууссан», `stockBlocked`, and both apps' order routes refuse it. `PUT /app-settings` takes `stockWarehouses { customer, staff }` and `customerStockDisplay`, both optional (left out = unchanged). The phones hear every change through `…/stock/live` within about a second of the commit.

- **Rights (ADR-0057 #2).**
  - A PUBLIC pipeline is open to every holder of `sales.orders.read`; a PRIVATE one to its VIEW roles. MANAGE and ALL_ORDERS imply VIEW; `sales.boards.manage` holders see and configure everything.
  - A stage right with no roles is open to every holder of the permission it needs: VIEW to `sales.orders.read`, EDIT and MOVE to `sales.orders.manage`.
  - **Own orders only:** without MANAGE or ALL_ORDERS, a user sees only the orders they created. Switching it off clears ALL_ORDERS. Pickers need ALL_ORDERS on such pipelines.
  - One predicate covers cards, counts, totals, the list, search, the order page, printing, pick information and every action (an order the caller cannot see answers 404).
  - Orders without a pipeline stay open to `sales.orders.read`.
  - The AI assistant sees every order.
- **Numbers (ADR-0057 #3).**
  - At creation, last in the transaction: the pattern rendered with today's Ulaanbaatar date gives the prefix; `NumberingService.next(tx, 'SO_NO', prefix)` gives the counter. One counter for every pipeline, gap-free per prefix.
  - The pattern ends with a non-digit and never starts with `SO-`; a collision answers 409 `ORDER_NUMBER_TAKEN`.
  - A draft created before ADR-0057 takes its number at the submit.
  - A line whose unit was superseded since takes the product's current unit of the same unit of measure at the same quantity, or the base unit in as many pieces when it is no longer sold; changed pieces are a version of the history (ADR-0433). Tests: `sales-renewed-units.int-spec.ts`.
- **Placement and locks (ADR-0057 #4).**
  - A new order lands in the chosen pipeline or the channel default.
  - With `stageId` (from «+»), it lands in that live, action-less stage open to the caller's MOVE; else in the pipeline's channel stage, else its first live stage.
  - Nothing configured: no pipeline.
  - Creating and moving lock the order, then the pipeline and the stage FOR SHARE. Saving and archiving lock the pipeline FOR UPDATE.
- **Archive and sort (ADR-0057 #5, #6).**
  - Archiving needs a finished order (DELIVERED, INVOICED, CLOSED, CANCELLED); it leaves the board, its counts and totals.
  - A stage is sorted for everyone: NEWEST / OLDEST by id, DELIVERY by date (no date last), TOTAL largest first, WAITING by `stage_entered_at`.
  - A stage holding only finished orders may be archived.
- **Stage actions (ADR-0056 #3)** run inside the move's transaction after the order row and the stage rights are checked:
  - CONFIRM submits a draft (below) and leaves a confirmed order alone.
  - PICK sets CONFIRMED → PICKING.
  - SALE needs PACKED and posts `DELIVERY_ISSUE` out of STAGING by `qty_picked` (document `SO`, external), then sets DELIVERED with `delivered_at`; with finance bound it hands the sale sink a snapshot (header, lines with delivered base quantities and frozen parts, the branch of the pipeline's board or of the first line's warehouse) and, when an invoice comes back, sets INVOICED with an event whose reason is the invoice number (ADR-0060 #3). Then, with or without finance, it tells the sale listener (ADR-0062 #4: a SALES_REP order's author gets «… борлуулалт боллоо»), and records the SALE audit row last.
  - CANCEL cancels with the reason (`reason` required). NONE moves only.
  - Moving back undoes nothing. Every move writes a `sales_stage_moves` row and an audit `MOVE`. Moves between pipelines are refused.
- **Picking (ADR-0056 #5).**
  - One pick per order: each line's `qty_picked` goes from its `pick_bin_id` into STAGING through `StockPostingService.post`, with `reservationConsume` on every line.
  - A second pick is refused (PACKED); a hand-posted repeat hits the ledger's idempotency key (`ALREADY_POSTED`).
- **Editing a reserved order (ADR-0056 #4):** re-quoted today; parts rewritten; reservations replaced in one lock pass (`ReservationService.replaceInTx`). The number, pipeline and stage stay.
- **Submit** (one transaction), in this order:
  1. the order row FOR UPDATE;
  2. header checks again;
  3. the customer row (`lockForUpdate`; inactive → `CUSTOMER_INACTIVE`);
  4. products sellable with a home;
  5. `PriceQuoteService.quote` (`PRICE_MISSING`);
  6. the credit check (ADR-0060 #2): the customer's other CONFIRMED … DELIVERED orders summed under the lock, then `CreditChecker.check`; a refusal is 409 `CREDIT_BLOCKED` with the amounts;
  7. parts and totals written;
  8. `ReservationService.reserveInTx` (rows in (warehouse, product) order; the rest backordered);
  9. a number for a draft that has none (an older draft, or the rep app's on a CONFIRM stage), before the CONFIRMED row;
  10. events SUBMITTED and CONFIRMED, audit `CONFIRM`.
- **The rep app (ADR-0061 #5, #6).**
  - A rep may place an order on a stage when its pipeline is live and PUBLIC or visible to one of the rep's roles, the stage is live with action NONE or CONFIRM, and its MOVE right has no roles or one of the rep's (`repMayPlace`, `services/rep-access.ts`). A holder of `sales.boards.manage` may place on any live NONE or CONFIRM stage. Admins limit reps per stage with MOVE roles.
  - One transaction: `lockStage` (the pipeline, then the stage, FOR SHARE), the rule checked on what was locked, `createInTx` on the `SALES_REP` channel; a NONE stage keeps a numbered draft, a CONFIRM stage runs `submitDraftInTx` (the submit above) and the number is drawn last. Any refusal rolls everything back.
  - Reads go by `created_by = caller AND channel = 'SALES_REP'`, never through `Access.visibleSql()`; the office sees the rep's orders through the pipeline rules as usual.
- **Prices** are today's (Ulaanbaatar) at the submit; the delivery date does not change them.
- **Cancel** releases the order's ACTIVE reservations (`releaseInTx`) and records the reason.
- **Backorders** stay on the line.
- **Reconciliation:** the nightly check compares `warehouse_stock.reserved` with the ACTIVE reservations (level RESERVED).
- **Line edits (ADR-0175):** only in `CONFIRMED`, `PICKING`, `PACKED`. Lines are changed in place (their ids survive). A changed or restored line is quoted on the order's `price_date`, an unchanged restore takes its frozen parts back, an added line is priced today. Reservations are replaced except for confirmed parts; a touched confirmed part is unpicked and reopened for the office or a lead, and refused to a keeper (`LINE_EDIT_PART_DONE`). Credit is checked only when the total grows. An order cannot be left without lines.
- **Lines to a product's new home (ADR-0357):** `POST /sales-orders/:id/rehome` (office or `sales.orders.pickLead`, `LINE_EDIT_STATUSES`) moves the lines whose product's home changed since the order was written; quantities and frozen prices stay, a DONE part of the old or the new warehouse is unpicked first, reservations are replaced except for confirmed parts, the history gets a `MOVED` version (`fromWarehouseId` → `warehouseId`). Never automatic: the web shows «Шинэ байршлаас бэлдэх» on the order's «Бараа» tab and in «Засвар». Covered by `sales-line-edits.int-spec.ts`.
- **Cards advancing by themselves (ADR-0399, migration `0248_card_advance`):** `SalesCardAdvanceService` moves a card forward into the pipeline's `printed_stage_id` (`POST /sales-orders/pick-lists-printed`, a holder of `sales.orders.pick`, `pickLead` or `moveAny`), `picking_stage_id` (a part taken, handed out or confirmed) or `prepared_stage_id` (every part done), in the same transaction, only over NONE / CONFIRM / PICK stages; `sales_stage_moves.auto` marks it. Batches move together. A move back made from a stale board answers `STAGE_CHANGED` (409: `number`, `stage`); clients send `fromStageId`.
- **The order of the work (ADR-0409, migration `0256_order_priority`):** `sales_orders.urgent` and `promised_at`; `orderDueAt` / `isUrgentNow` / `promiseChoices` in `@tugeel/shared/sales`, `byUrgency` / `isLate` in `board-overview.ts` (the overview's `next`, `watch`, `late` and the keepers' `GET /sales-picks`); the board's columns put the urgent first, `compareCards` on the web the same. `setPriority` writes a history version and leaves `updated_at`.
- **Hall movements, main load or urgent (ADR-0411):** `POST /sales-rep/orders` with `urgent` on a TRANSFER pipeline submits the order in the same transaction, moves its card (`SalesCardAdvanceService.sentInTx`) and asks a PICK_LIST for every warehouse; `SalesPicksService` asks a MOVEMENT when a part of a hall movement is DONE. Both go through `TransferPapersService.requestInTx` to the hook `TRANSFER_PAPER_PRINTER` (`hooks.ts`), which `printing` binds; without it nothing prints. `SalesOrderQueryService.paperFacts` says what the caller sees of the papers’ orders. `GET /sales-rep/context` gives each pipeline’s `kind`.
- **The hall movements’ table (ADR-0413):** `SalesTransferBoardService.board` (`GET /sales-boards/transfers`) answers every TRANSFER pipeline the caller sees: `waiting` (a draft, or confirmed before the printed stage, no batch), `open` rows (an order, or a batch) with a cell per warehouse, `doneToday`; `dispatch` (`POST /sales-boards/transfers/dispatch`, `{ orderIds, target: WAREHOUSE \| LEAD }`, Idempotency-Key) locks the orders by id, submits the drafts, makes a batch per hall, moves the cards with `sentInTx` and asks for the pick lists. `SalesCardAdvanceService.closeInTx` ends an order or a batch whose every part is DONE (status DELIVERED, the next TRANSFER stage, `auto`), inside the last confirmation. `SalesBatchesService.pick` asks ONE movement document per batch and warehouse. Web: `transfer-board.tsx`, `transfer-waiting.tsx`, `transfer-cell-dialog.tsx`, `transfer-batch-dialog.tsx`, the rules in `transfer-rows.ts`. Since 2026-12-28 (owner «яаралтай болон ачилтыг тусдаа цонх дээр удирддаг болго») the table is two windows (`transfer-windows.tsx`, `?window=load\|urgent`, the last one remembered per user): the main load with its waiting orders, and the urgent orders; a batch is always the load (`inWindow`). Each tab counts its unfinished orders and unprinted papers, and the other window opens beside this one. Error `TRANSFER_SENT_ALREADY` (409, `orderNumber`). The third window «Өмнөх баримтууд» (ADR-0432, `transfer-documents.tsx`, `transfer-document-dialog.tsx`): `documents` (`GET /sales-boards/transfers/documents?from=&to=`, at most 31 days, 1,500 documents then `truncated`) answers a document per warehouse and order or batch by the day its goods moved; printed again with `MovementDoc.reprintOf`.
- **Made urgent by hand (ADR-0418):** `setPriority` turning `urgent` on for a TRANSFER order in no batch sends a waiting one (`isWaiting` / `maySend` of `services/transfer-sending.ts`, `SalesCardAdvanceService.toWarehousesInTx`, target WAREHOUSE) or asks the missing lists of one already sent (`askMissingListsInTx`, `once`). A rep order on a TRANSFER pipeline without `urgent` is stored `load_unchosen` and shown as `waiting[].unchosen`.
- **Loading (ADR-0179):** a loading changes no status and no stock; the sale stays the SALE stage. The card moves into the pipeline's loaded stage only forward and only over NONE / CONFIRM / PICK stages, or a SALE stage once the order is sold; the move is a `sales_stage_moves` row by the driver (no one-stage rule). Lock order: the orders FOR UPDATE by id, then their live loadings. Audit `LOAD` / `UNLOAD` on `sales_orders`.
- **Rep visits (ADR-0183):** `RepVisitsService`. Exported from `index.ts` for the chat (ADR-0224), which reads only `roundCustomerIds(userId)` (the stores on a rep's round) and `roundRepIds(customerIds)` (the users on whose round a store stands, lowest id first). `rep_visit_plans` is replaced per rep and weekday under an advisory lock, audited; `rep_visits` is insert-only (`REVOKE DELETE`), the business date from `businessDate()`; today's list = the weekday's plan joined with the day's last visit per store, then unplanned visits. Routes `/sales-rep/visits/today`, `/sales-rep/visits`, `/sales-rep/plan[/:weekday]` (`sales.orders.rep`), `/rep-visits`, `/rep-visits/summary`, `/rep-visits/reps`, `/rep-visits/plans/:userId[/:weekday]` (`sales.orders.read` / `.manage`). Covered by `test/integration/rep-visits.int-spec.ts`.
- **Customer and payment until the goods leave (ADR-0180):** the accountant's `sales.orders.party` changes them in any stage before the sale; a new customer must be active, takes one of its addresses for a delivery, clears the contact and, after the draft, passes the credit check with the order's total under its lock (order row, then customer); prices, lines, reservations and picks stay; the version records `customer` and `paymentMethod`.
- **First ordered quantity (ADR-0178):** `original_qty` is written with the line and rewritten only while the order is a `DRAFT`; afterwards «Засвар» leaves it, a take-off and a restore carry it, an added line has `NULL`, the whole-order save carries it per unit and warehouse onto the first new line, `renewLinesInTx` copies it. It never feeds stock, prices or credit.
- **e-Barimt on a SALE stage (ADR-0185).** The stage dialog shows «e-Barimt гаргах» only for the action SALE; the pipeline's save keeps the switch only on a SALE stage (absent in the request = as it was, false for a new stage) and audits a change. `saleInTx` passes it in `SaleSnapshot.ebarimt`; finance's sink prepares the receipt after the invoice (`docs/modules/ebarimt.md`). No migration ticks it: the owner does, and a sale after that — with the store edge's relay on — is a real tax receipt. A credit order gets none.
- **Whose receipt, and one per order (ADR-0302).** `sales_stages.ebarimt_buyer` CUSTOMER/CITIZEN/ORGANIZATION (migration 0164; CUSTOMER without the switch). A move onto an ORGANIZATION stage needs `ebarimtBuyerNo`, looked up by `SalesEbarimtBuyerFlowService` before the transaction (`EBARIMT_BUYER_REQUIRED` / `EBARIMT_TAXPAYER_NOT_FOUND` / `EBARIMT_LOOKUP_UNAVAILABLE`); `SaleSnapshot.ebarimtBuyer` carries the choice to finance, which keeps it on the invoice. A sold order moved onto a VAT stage other than the one it was sold on (the move with the sale's `now()`) is refused `EBARIMT_STAGE_LOCKED` for everyone; the stage-skip distance steps over the other VAT stages (server `moveInTx`, web `canMoveTo`).

## 6. Error codes introduced

Expiry clearance is an explicit optional `expiryBarcode` on an order line, retained through whole-order saves, quantity edits, exclusion/restoration and pick-line renewal. Its approved fixed price is scoped to the actual SALES pipeline and the product's home warehouse; transfer pipelines cannot use a clearance source. Normal stock and other labels of the same product never share an original-quantity or picked-count identity. The pricing application bridge resolves approved source prices through public ports without a pricing-to-expiry dependency; fresh rows retain the existing quote engine.

Only `saleInTx` finalization with an actual invoice allocates an expiry source, using the actual picked/delivered base quantity and canonical invoice line quantities, gross amounts and net revenue returned by finance. The stable source identity is the SO stock document/order id and its immutable delivered line id; the current lifecycle issues each main sale once, including partial fulfillment. Quotes, drafts, confirmation, reservations, picking, cancellation before sale and warehouse transfers create no employee liability. Invoice reprints/reissues do not create another physical delivery identity. Finance's existing physical credit note (`warehouseId` supplied and `CN / RETURN_IN` stock posted) reverses the original order-line allocation in that same transaction, keyed by the actual credit-note id and inserted line id. Frozen invoice factors supply returned base quantities. Financial-only credit notes (`warehouseId` null) and invoice voids do not prove a physical return and do not restore expiry capacity or reverse sold-unit attribution.

`PRODUCT_NO_HOME`, `PRODUCT_NOT_SELLABLE`, `STAGE_IN_USE` (409, with the stage's id and name), `BOARD_NOT_EMPTY`, `PIPELINE_IN_USE`, `ORDER_NUMBER_TAKEN` (409), `PRODUCT_OUT_OF_APP_STOCK` (409, ADR-0173 #3: the product's home warehouse is not counted for the app, `params.productIds`), `PRODUCT_NOT_IN_APP` (409, ADR-0127 #1: an app order's product outside the assortment segment, `productIds`), `ORDER_CHANGED` (409, ADR-0130: a save whose `expectedUpdatedAt` is older than the order's `updated_at`; `params.updatedAt` carries the current one).

`LINE_EDIT_PART_DONE` (409, ADR-0175 #6, `params.warehouse`).

`ORDER_ALREADY_LOADED` (409, ADR-0179: `number`, `driver`), `ORDER_NOT_LOADABLE` (409: `number`), `LOAD_UNDO_FORBIDDEN` (403: `number`).

Also used: `ORDER_STATE_INVALID` (409; `expected: FINISHED` for archiving), `CUSTOMER_INACTIVE`, `PRICE_MISSING`, `CREDIT_BLOCKED` / `CREDIT_NEEDS_APPROVAL` (delivery 3), `UNIT_SUPERSEDED`, `UNIT_FACTOR_INEXACT`, `VALIDATION_FAILED`, `NOT_FOUND`, `FORBIDDEN`.

## 7. Audit

- **`sales_orders`:**
  - CREATE (number, pipeline, stage; the rep app's order on a CONFIRM stage has its number in the CONFIRM row);
  - UPDATE (a draft or a reserved order: the new total and backorders);
  - CONFIRM (total, backordered lines);
  - MOVE (stage before and after, the action);
  - PICK (the lines picked, how many short);
  - SALE;
  - CANCEL (status before, reason, reservations released);
  - ARCHIVE / UNARCHIVE (one row per order, also from a stage's «⋯»).
- **`sales_boards`:** CREATE, UPDATE, ARCHIVE.
- **`sales_pipelines`:** CREATE, UPDATE (settings, roles, stage order), COPY, ARCHIVE, UNARCHIVE.
- **`sales_stages`:** CREATE, UPDATE, ARCHIVE, SORT.
- **`sales_channel_defaults`:** UPDATE.
- **`sales_settings`:** UPDATE (pattern and digits before and after).
- **`app_settings`:** UPDATE (the segment, the sections, the minimum, the name and colour before and after; ADR-0127).
- **`staff_app_assortments`:** CREATE, UPDATE, DELETE with the title and what it named before and after (ADR-0164).

## 8. Screens (`apps/web`)

- **«Борлуулалт» → «Агуулахын борлуулалт»** (`/sales/boards`, `sales.orders.read`, ADR-0057). The page:
  - **The pipelines as tabs** (ADR-0404, `pipeline-tabs.tsx`): «Бэлтгэлийн хяналт» for its holders, then every pipeline the user sees with the number of its unfinished orders (`usePipelineCounts`, every 30 s); a select below 1280px. A pipeline is read ahead when the pointer reaches its name.
  - **Left panel:** the boards, each folding out into the pipelines the user sees, with the same numbers; closed unless the user opened it (`work-prefs.ts`), and then the header names the pipeline instead of the tabs.
  - **Header:** «Самбарын тохиргоо» and «Шинэ захиалга».
    - «Самбарын тохиргоо» opens the settings page for managers, or the pipeline's sheet in place for a MANAGE role.
    - «Шинэ захиалга» opens the create dialog with the pipeline (ADR-0059).
  - **Bar:**
    - «Захиалга хайх»;
    - «Шүүлтүүр» with chips: customer (for holders of `partners.customers.read`), delivery date, «Миний оруулсан», channel, fulfilment, payment;
    - «N захиалга»;
    - «Харуулах»: Самбараар / Жагсаалтаар.
  - The URL keeps `?pipeline=` and `?view=`; the last pipeline, the view and the panel are kept per user in the browser (`tugeel.salesWork.v1:<userId>`).
  - `/sales/orders` opens the list view.
- **Board view.**
  - One column per visible stage: name, count, total.
  - «+» on stages without an action where the user may move: the order editor opens with the pipeline and the stage.
  - The stage's «⋯» menu:
    - «Эрэмбэлэх»: the five sorts as a radio group in the menu itself (no submenu), ticked; EDIT.
    - «Баримт хэвлэх»: the kind, then a checklist of the stage's cards, all ticked, up to 100, drafts disabled for the delivery note; one printout.
    - «Дууссан картуудыг архивлах»: EDIT, after a question.
    - «Шат архивлах»: managers.
  - A card shows its number, the customer, its status and stock, the note, the warehouses with their state on one line that unfolds, on a sales board its label (the payment method: «Зээл» orange, «Бэлнээр» green, «Дансаар» blue; ADR-0058), the count of products and the total, then the delivery day, the time and who entered it.
  - **The next stage is a button** at the card's foot (ADR-0404, `stage-moves.ts` `nextStages`, `next-stage-buttons.tsx`): the live stage after its own, past the CANCEL ones; two VAT stages side by side are two buttons; none where the user may not move. Before a SALE or TRANSFER it waits until every part is DONE and says whom it waits for; then it asks a yes (`SellDialog`). A draft standing right before the sale is offered the CONFIRM stage behind it, with «↩». What the stage prints goes to the print dialog at once.
  - Cards are dragged between columns or moved through their «Зөөх» menu as well; a CANCEL stage asks the reason first. After such a move the stage's documents are offered as buttons after the paper switch.
  - **Ticked cards** (`use-ticked-cards.ts`, `ticked-bar.tsx`): the cards of one stage go on, print or change stage together, or are dragged as one. `useMover` sends each order's own `POST …/move` with its own key, three at once, one at a time into a stage that reserves or issues stock; «N / M» with «Зогсоох»; a refused order stays ticked and is listed with its reason (`MoveFailures`). One question and one printout for all of them.
  - **«Буцаах»** in the toast sends a card back (`canTakeBack`): only out of a stage without an action or the start of picking, never when that would reopen a confirmed part, and never for a draft that was reserved on the way. It prints nothing.
  - The answer puts the card into its new column in the cached board (`stage-cards.ts`, `useCardMoves().place`); the board is read again after the last move of a press.
  - A card opens the order panel (below); «+» opens the create dialog on that stage.
- **List view.**
  - Scope «Энэ дамжлага / Бүгд / Дамжлагагүй», filters «Шат», «Төлөв», «Архивласан».
  - Columns: number, customer, stage, status, delivery date, total, payment (the label), entered by, channel, created. A `ColumnChooser` is kept per user.
  - «Цааш үзэх» loads more; a row opens the order panel.
- **The order panel** (ADR-0059; `order-panel.tsx` and its sections), opened from a card or a list row; the URL keeps `?order=&tab=`:
  - **Header:** number, customer · board / pipeline, status, payment label, «Архивласан»; the paper switch, «Бэлтгэх хуудас», «Падаан» (with prices); «⋯»: «Илгээх» (a draft outside every pipeline, `sales.orders.manage`), «Архивлах» / «Сэргээх» (finished, EDIT), «Цуцлах» (cancellable, `sales.orders.manage`, a reason).
  - **Steps** (ADR-0404, `order-steps.tsx`): «‹ 3 / 12 ›» to the orders beside it in the column or the list it was opened from, and the card's next-stage button (waits while edits are unsaved). The section opened last is remembered per user.
  - **«Ерөнхий»:** the stage steps and select (moves by the board's rules; waits while edits are unsaved), the facts as chips (customer, delivery date, fulfilment, payment, branch, board / pipeline, entered by and when, total), the note, the five latest activity entries.
  - **«Мэдээлэл»:** the header in a `DetailCard`, edited while the order may change (DRAFT or CONFIRMED, `canEdit`); saved with the stored lines (a confirmed order is priced and reserved again).
  - **«Бараа»:** search by name or code (`matchesQuery`), warehouse and «Бэлтгэсэн эсэх» filters, the lines with unit, quantity, unit price by part, amount, reserved, backordered, picked; editing adds products (`ProductSearch`), changes units and quantities, removes lines, and «Хадгалах» sends them with the stored header; frozen prices, or a quote of the edited lines as an estimate (`useLinesQuote`, 300 ms after a change); unsellable products block saving. Since ADR-0130 an order with parts shows each warehouse's part as a card heading its lines (tone, status, picker, take / hand over / open again / confirm), the confirming keeper types the picked count and shelf in the rows («Бараа дууссан» = 0) and a «Хасалт» column shows the deduction; since ADR-0404 a keeper of the part's warehouse confirms a part nobody has taken in one press (the page sends the take, then the pick; `use-picker-self.ts` `keeps`), their warehouse stands first, and Enter goes from count to count, then to «Батлах»; the save carries `expectedUpdatedAt` and the panel re-reads the order every 15 s while open.
  - **«Түүх»:** created (and where it landed), stage moves, state changes with reasons, archiving; newest first.
  - Unsaved edits survive a change of section; closing asks first.
- **New order:** «Шинэ захиалга» or a stage's «+» opens a dialog (`?new=1&stage=`): customer, payment (default «Бэлнээр»), pipeline (the stage shown when fixed). It creates the numbered draft without lines (a pickup for tomorrow) and opens its panel on «Бараа». `/sales/orders/new` and `/sales/orders/:id` redirect to the dialog and the panel.
- **Printing** (ADR-0056 #7) over the page that asks (ADR-0404): `printOrders`, `reprintOrder` and `printBatchSheets` (`print-jobs.ts`) queue a job, `PrintHost` in the shell draws `OrderSheets` / `BatchSheets` and opens the browser's dialog; the same sheets are pages without the shell that print themselves:
  - `/sales/orders/:id/print/:kind`: one document;
  - `/sales/print/:kind?ids=…`: up to 100, one per sheet;
  - **paper** (ADR-0058): `?format=a4|80mm`, else this computer's last choice (`tugeel.printFormat.v1`, every user of the browser), else A4. The switch «A4 | 80 мм» stands before every print button and on the page.
  - **A4:** `@page { size: A4; margin: 12mm }`, tables.
  - **80 mm:** `@page { margin: 0 }` without a size (the receipt printer's driver gives the roll); a 72 mm column, black only, rows instead of columns.
  - Both documents name the payment and who entered the order; the pick list keeps a section per warehouse with its line count.
- **Settings «Самбар ба дамжлага»** (`/sales/boards/settings`, `sales.boards.manage`):
  - **Left:** the boards, with «+» (name, branch), rename and archive.
  - **Right:** the pipelines table of the chosen board (name, created, by whom, status). The row «⋯» menu: Засах, Хуулбарлах, Архивлах / Сэргээх, Дамжлага руу очих.
  - **Header buttons:**
    - «Дугаарлалт»: the pattern with token buttons, the digits, a preview of the next number.
    - «Сувгийн тохиргоо»: per channel the pipeline and stage.
    - «+ Дамжлага нэмэх»: a side sheet saved at once, with two tabs:
      - «Ерөнхий»: name, board, Нийтийн / Хувийн with VIEW roles, MANAGE roles, «Зөвхөн өөрийнхийг харуулах» with the ALL_ORDERS roles;
      - «Шатууд»: rows with up / down, the stage dialog (name, action, documents, VIEW / EDIT / MOVE roles), remove, «+ Шат нэмэх».

ADR-0143: «Падааны загвар» `/sales/document-templates` (+ `/:id` the shared block editor with an A4 / 80 mm preview); the pipeline sheet picks each document's template; the print pages draw with `DocumentView`.

## 9. Tests

**Shared** (Vitest): `sales.test.ts`: dates, address, phone, cancellable and finished states, the number pattern and its rendering.

**Integration**
- `sales-orders.int-spec.ts`:
  - refusals, product info;
  - submit with frozen parts;
  - two warehouses and a backorder;
  - idempotent replay;
  - cancel and release;
  - rights;
  - list filters, `total`, search, the row's `paymentMethod`;
  - numbering: format, counter shared by pipelines, PUT refusals;
  - audit.
- `sales-pipelines.int-spec.ts`:
  - boards and the tree;
  - the whole save of a pipeline with its stages;
  - visibility, MANAGE and ALL_ORDERS;
  - copy;
  - archive refusals;
  - channels.
- `sales-boards.int-spec.ts`:
  - moves through CONFIRM / PICK / SALE / CANCEL;
  - «+»;
  - cards, sorts, filters;
  - archive;
  - own orders only on every path;
  - hidden stages;
  - the card's `paymentMethod` and `createdByName` (ADR-0058);
  - who entered a board's orders, and the filter by one of them;
  - the names in an order's moves and events (ADR-0059).
- `sales-rep.int-spec.ts` (ADR-0061):
  - reps kept to the app (no office order route, no customer list) and the office kept out of it;
  - the NONE and CONFIRM stages a rep may place on, and the channel default;
  - a numbered draft on a NONE stage, on the rep channel, reserving nothing;
  - a CONFIRM stage confirming in the same transaction: prices frozen, stock reserved, the rest short;
  - refusals leave nothing behind (a stage of another kind, an unseen stage, bad data);
  - a repeated send replayed, the same key with another body refused;
  - only the rep's own rep orders, by Ulaanbaatar days (the day boundary at 16:00 UTC) and by a customer or number search; impossible days, a reversed range and more than 366 days refused;
  - the rep's order on the office board, where the office moves it on.
- `sales-rep-map.int-spec.ts`: the order history's customer, product, payment, fulfilment and state filters narrow the page and the summary (alone, together and with a search; the cursor keeps them; bad values refused); a draft's `estimatedTotal` (row, order and lines) equals `POST /pricing/quote` of its lines while `total` stays null; a submitted or cancelled order has none and its real total; a draft whose product lost its price keeps the priced line's estimate and has no order estimate; `draftsEstimate` sums the kept drafts' (by customer, ACTIVE gives 0) and later pages keep the rows' estimates; the map lists only located active customers, with the default point or else the oldest active one's (and its `addressId`), by name; the caller's own last order (a cancelled one or another rep's does not count, a draft does); stale with no order or one 7 days old, fresh at 6; 403 without the rep permission. The map carries a customer's manual credit hold with its reason for every rep, and drops both when the hold is lifted (ADR-0068 #28).
- `sales-rep-shop.int-spec.ts`: active, sale-ready products with the prices pricing gives and free stock; products by id, leaving out those the shop would not list; active customers with their addresses, the default first; the routes need the rep permission.
- `sales-rep-home.int-spec.ts` (customer module's rep home, 2026-10-23): `deal` and `dealPrice` on `/sales-rep/products` and the batch (a promotion's struck price equal to a one-base-unit quote, a conditional discount's badge without one, none without a program), and on the rep home's sections (`docs/modules/customer.md` §9).
- `sales-rep-shop-filters.int-spec.ts` (ADR-0068): NEW with products made sale-ready together, page by page; a cursor of another sort refused; the price sorts both ways with the unpriced last; category subtrees, the home warehouse, main suppliers and stock free at home (reserved stock is not); the bad filters refused; pictures, unit flags, the home, the base price and the price on a day before; `/products` without the rep's fields; the suppliers' counts; the context's warehouses (inactive ones left out), the rep's branches and a board's branch.

**Customer app** (ADR-0079): `customer-app-orders.int-spec.ts`, `customer-app-shop.int-spec.ts` (`docs/modules/customer.md` §9).

**Unit:** `rep-access.spec.ts`: the placement rule (open stages, the permission and live rows, MOVE roles and private pipelines, managers).

**Integrity**
- `sales-races.spec.ts`: the last 30 pieces, opposite line orders, cancels.
- `sales-rep-races.spec.ts` (ADR-0061): five reps on a CONFIRM stage and the office's confirm over the last 30 pieces: 30 reserved, the rest backordered, six distinct numbers.
- `sales-picking.spec.ts`: short picks, pick vs submit, edit vs submit, no second pick.
- `sales-pipelines.spec.ts`: archiving a stage while moving into it; concurrent creates numbered without gaps.

**Web**
- `features/sales/sales-pages.test.tsx`: the menu; a new order from its customer to submitted; a confirmed order's reservations and cancelling; the header edited in «Мэдээлэл»; a reader without edits
- `order-panel.test.tsx`: stage steps and a CANCEL stage's question, the activity with names, the products' search and filters, unsaved edits across sections and on closing, the pick section
- `work-page.test.tsx`: the page, its tabs and left list, the board, the list
- `board-moves.test.tsx`: the next-stage button, «Буцаах», the yes before a sale, many ticked cards, a stop, refusals (ADR-0404)
- `board-drawing.test.tsx`: every card of a long column is drawn, and a tick draws no other card again
- `work-search.test.tsx`, `use-gradual-cards.test.ts`: the search asked once after a pause; the cards added step by step
- `order-steps.test.tsx`, `order-pick.test.tsx`: stepping through the orders, the last section; a keeper's one press, Enter through the counts
- `print-host.test.tsx`: paper over the page, one job after another; `stage-moves.test.ts`, `stage-cards.test.ts`: the rules of a step and the card put into its column
- `settings-page.test.tsx`
- `print-page.test.tsx`: the pick list by warehouse on the roll, the paper from the address or the computer, the switch
- `order-filters.test.ts`

ADR-0143: `test/integration/sales-document-templates.int-spec.ts`, `packages/shared/src/sales/document-template.test.ts`, `features/sales/print-page.test.tsx` (the built-in layouts print as before).

ADR-0175: `test/integration/sales-line-edits.int-spec.ts` (the old price on a changed quantity, take off / card / put back / add, a keeper refused on another warehouse, a stale save, an emptied order, a confirmed part refused to a keeper and reopened by a lead, stock reconciled).

ADR-0180: the same file, «lets the accountant change a reserved or picking order's customer and payment» (a keeper 403, a stale read 409, a customer on hold CREDIT_BLOCKED, the change kept with total and reservations, picking still allowed, a cancelled order refused).

ADR-0178: the same file, «keeps every line’s first ordered quantity» (a draft rewrite sets it, 4 → 10 → 12 keeps 4, a take-off and a restore keep it, an added product has none, the office's whole-order save carries it over).

## 10. Open items

- **Later:**
  - moving an order between pipelines;
  - archiving old finished cards automatically;
  - a pick per warehouse for an order spanning branches;
  - cancelling a PACKED order (picked goods back to shelves);
  - what backordered quantities become;
  - a receipt printer through the print agent (ADR-0022);
  - the suggested shelf on the pick list before picking (ADR-0058 follow-up);
  - free labels per pipeline beside the payment label.
- **Delivery 3 (done 2026-10-16, ADR-0060):** the credit check without tolerance, invoices from delivered quantities (`docs/modules/finance.md`). No `open_orders` cache: sales sums its own open orders under the customer lock. Still open: CLOSED when the invoice is paid; payments shown in the order panel.
- **Customer app, sales reps:** the 24-hour re-quote applies once a submit no longer confirms at once. (App orders are priced again at the office's confirmation anyway, ADR-0079 #5.)
- **Delivery 7 (rep zones):** `GET /sales-rep/customers/:id` and the customer check of a rep's order read the customer by id; they must go through `CustomersService.visibleTo` once it scopes reps to zones.
- **Delivery 9:** the POS page («ПОС борлуулалт»).

## 11. Orders the system makes and the hall's "never twice" (ADR-0330)

- `sales_orders.auto_reason` (`HALL_MIN`; null for a person's order) is on the board card (`autoReason`, «Автомат: доод үлдэгдэл»).
- `createInTx` checks every order placed on a TRANSFER pipeline against the hall's other open orders (any transfer pipeline into the same warehouse, DRAFT … PACKED, not archived), in its transaction: an automatic order drops what is already asked for (`HALL_NOTHING_TO_ORDER` when nothing is left); a person's order takes its products off an automatic order whose picking has not begun (`withdrawAutoLinesInTx`: lines deleted, totals and reservations replaced, picks synced; an emptied one cancelled by `hall-min`) and drops its own line of a product an automatic order is picking (409 `HALL_ALREADY_ORDERED` when nothing is left). Two persons' orders are not compared.

## 12. The hall's transfer checks (ADR-0375)

Migration `0228_transfer_checks`: `sales_transfer_checks` (one per DELIVERED transfer order and source warehouse; `COUNTING` → `COUNTED` → `DONE`, `RETURNED` when the keeper sends it back; `correction_ids` the ADR-0314 corrections it posted; DELETE/TRUNCATE revoked from `app`) and `sales_transfer_check_lines` (product, `sent_qty`, `arrived_qty` null until scanned). `SalesTransferChecksService` behind `/sales-transfer-checks`: `GET` (today's and every open part, or `?day=`; `mine`), `GET :orderId/:warehouseId`, `PUT …/counts` [`sales.transfers.check`, hall in scope], `POST …/submit` (unscanned → 0; equal → DONE, else COUNTED), `POST …/confirm` and `…/return` (the source warehouse's keeper: `sales.transfers.check` or `sales.orders.pick`, the warehouse in scope). Rules: only orders delivered from `TRANSFER_CHECKS_FROM`; a line or part prepared as 0 is not checked; a count never passes what was sent and a product not sent is refused (`TRANSFER_CHECK_NOT_ON_ORDER`); the keeper's confirm posts the shortfall through `SalesTransferCorrectionsService.postInTx` in the same transaction. Nothing waits on a check; a part older than its day is `late`. Screens: web `/inventory/transfer-checks`, staff app «Цэс → Хөдөлгөөн тулгах» (finger scanner as keyboard input). Suite: `test/integration/sales-transfer-checks.int-spec.ts`.

ADR-0376 (migration `0229_transfer_part_push`): `SalesPicksService.pickInTx` pushes a TRANSFER pipeline order's part into the hall when it is DONE (`sales_order_picks.transfer_id`, `transferred_at`; the lines' `qty_delivered` set); `transferInTx` skips pushed parts; `unpickInTx` refuses a pushed part (`PICK_PART_TRANSFERRED`, so reopen, edit and cancel too); corrections accept PICKING/PACKED orders with pushes; checks list a part from `coalesce(transferred_at, delivered_at)`.

## 13. Voice picking (ADR-0380, a trial)

`SalesVoiceController` (`/sales-voice/understand`, `/sales-voice/speak`, right `sales.orders.pick`)
and `VoicePickFlowService`: a recorded clip plus what the staff app's screen shows → one command
(`OPEN_ORDER`, `TAKE`, `COUNT`, `CONFIRM`, `YES`, `NO`, `NEXT`, `REPEAT`, `STOP`, `NONE`) and a
short reply; Chimege recognises (`CHIMEGE_API_TOKEN`), else ElevenLabs Scribe, else OpenAI `gpt-4o-transcribe` with the connected or
«Маркетингийн зураг» key; Claude Haiku (`LlmGateway.guideClient`) understands; the answer is
sanitised against the screen. No table, no transaction, nothing kept or logged. The phone applies
the counts and confirms through `POST /sales-orders/:id/picks/:warehouseId/pick` as before. App
side: `apps/mobile/src/voice/` (loop, end-of-speech detection, pure helpers with tests).
