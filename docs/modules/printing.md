# Module `printing` — contract (price labels, picking slips and movement documents on 80 mm printers, ADR-0226, ADR-0410, ADR-0411)

A staff member a till names as its cashier prints supermarket price labels from the staff app: the till's «Үнэ шалгах» label (ADR-0342 #5; the old system's until 2026-12-22), drawn by the server, at the price and bulk price that till charges today. The bytes go back to the phone (its Bluetooth printer), to an 80 mm printer on the LAN, or to a printer on a Windows PC through its print bridge.

Since 2026-12-27 the board's 80 mm pick lists print here too, each warehouse's part on its own printer (§8).

Status: the api side, the print bridge and the office's page, built 2026-11-20. The staff app's screen is the task `label-print-app`.

- **Code:** `apps/api/src/modules/printing/`; the bridge in `tools/print-bridge/`; the office's page in `apps/web/src/features/printing/`; the guide's article `apps/web/src/features/guide/content/system/10-price-labels.md`.
- **Decisions:** ADR-0226 (everything here), ADR-0207 and ADR-0159 #5 (how a till prices), ADR-0124 (a till's lists), ADR-0069 #7 (the module's own error catalog).
- **Tests:** `src/modules/printing/label/label-render.spec.ts` (the label and its ESC/POS; writes `tmp/labels/sample-label.png`), `test/integration/printing.int-spec.ts`.

printing depends on these modules, always through their `index.ts`; only notifications imports printing, for the label follow-up's counts (ADR-0288):

- `identity`: the route decorators, `AuditService` (the stations), the foreign key to `users`.
- `catalog`: `CatalogService.posCatalogue` (what the store's snapshot sells), `CategoriesService.subtreeIds`.
- `pricing`: `ProductPricesService.inForce`, `PriceProfilesService.versionsInForce`, `DiscountProgramsService.inForce`, `ProgramTargetsService.productSets`; the pure `resolveQuote` and `programServes` of `@tugeel/shared/pricing`.
- `sales` (ADR-0410): `SalesOrderQueryService.batch`, `SalesBatchesService.detail` and `pickInfo`, `SalesDocumentTemplatesService.forPrint`, `SalesAccessService.load`: what the caller sees of the orders whose slips are drawn.
- `pos`: `PosTillsService.list` (a till's lists and categories), `PosCashiersService.tillsByCashier`; the foreign key to `pos_tills`.

## 1. Owned tables (migration `0115_printing`)

| Table | Holds |
|---|---|
| `print_stations` | A printer: `name` (1–80), `kind` BRIDGE / NETWORK, `host` and `port` (NETWORK: both), `key_hash` (BRIDGE: the sha-256 of the whole key `bps_<id>_<secret>`), `printer_name` (the Windows printer the bridge last named), `width_dots` 576 / 384, `status` ACTIVE / DISABLED, `last_seen_at`, `printer_state` OK / OFFLINE / NO_PAPER / ERROR / MISSING (what the bridge last said; null: it does not say), `created_by`, `created_at`, `updated_at` |
| `print_station_warehouses` | `0257_warehouse_printers`: whose picking slips a station prints; `warehouse_id` is the key (one printer a warehouse), `station_id`, `created_by`, `created_at`. Settings: rows are replaced |
| `print_jobs` | A print: `kind` LABEL / PICK_LIST (then `warehouse_id`, and `labels` counts slips), `station_id`, `till_id` (the till whose prices; null for the office's test label), `payload` (the ESC/POS bytes, null once ended), `labels` 1–100, `status` QUEUED / PRINTING / DONE / FAILED, `error` (exactly when FAILED: a code, optionally «: » and the printer side's words), `created_by`, `created_at`, `picked_at`, `finished_at` (exactly when ended). Partial index of the QUEUED ones per station |
| `transfer_papers` | `0258_transfer_papers`: the papers of hall movements that print by themselves (§9); an operational log, app may not DELETE |

The app's role may not DELETE or TRUNCATE stations or jobs. The store seed leaves all empty.

## 2. Services

| Service | Use |
|---|---|
| `TillPricesService.search(till, q)`, `byCode(till, code)`, `items(till, productIds)` | the till's products at its prices today (`LabelItem`: name, code, barcodes, base unit, `price`, `bulkQty`, `bulkPrice`): the snapshot's inputs read once a minute per process, one base unit priced alone with the RETAIL plans that serve the till; the bulk price is a unit's price at the smallest quantity (the profile's bulk quantity or a step of the product's own quantity plan) that costs less. Search: a barcode, an exact code, then names that match strictly, then by sound, then barcodes containing the digits |
| `PriceLabelsService.tillsOf(ctx)`, `till`, `search`, `byCode`, `escPos`, `stationsFor`, `print`, `test` | who may print (§3), the labels' bytes (≤ 100 labels), queueing on a station, the office's test label |
| `PrintStationsService.list / get / active / create / update / newKey / authenticate / touch` | the stations; a key is made with the row and shown once; `authenticate` checks a bridge's key in constant time and marks the station seen |
| `PrintJobsService.create / get / next / finish / expire` | the jobs: a NETWORK job is sent right after it is written (`label/raw-socket.ts`, outside any transaction, 8 s); `next` is the bridge's long poll (`FOR UPDATE SKIP LOCKED`); `expire` fails the late ones (§4) and runs whenever jobs are read |
| `label/label-render.ts` `renderLabel(face, widthDots)`, `labelPng`; `label/escpos.ts` `labelEscPos` | the label (ADR-0226 #2) and its bytes |

## 3. Rules

- **Who.** A staff member is the till's when the till's own list (`pos_till_users` CASHIER) or theirs (`pos_cashier_tills`) names them and both lists admit them (an empty list admits everyone); only ACTIVE tills. None: `PRINT_NO_TILL` (403); a till not theirs: `PRINT_TILL_NOT_YOURS` (403).
- **What.** Products ready for sale and priced today, inside the till's categories when it has a list. Anything else: `PRINT_PRODUCT_NOT_FOUND` (404).
- **How many.** 1–100 products, 1–20 copies each (422 VALIDATION_FAILED otherwise), at most 100 labels a print (`PRINT_TOO_MANY_LABELS`, 422, `params.count`, `params.limit`).
- **Online.** A station whose bridge called, or that the api reached, within 60 s.
- **Late jobs.** QUEUED for 2 minutes, or PRINTING for 2 minutes since taken: FAILED `PRINTER_OFFLINE`.
- **Fonts.** The api's image must have Arial or Liberation Sans (`fonts-liberation`, `fontconfig`).

## 4. REST surface (`/api/v1`)

| Route | Access | Notes |
|---|---|---|
| `GET /price-labels/tills` | authenticated + a till | `[{ id, code, name, storeName }]`; every active till for `pos.manage` or `pricing.labels.print` (ADR-0342) |
| `POST /price-labels/sheet` | authenticated + that till | the office's sheet (ADR-0342): `{ tillId, productIds (≤ 5000) }` → `{ till, date, labels: items in the order asked, missing }`, 200; nothing recorded |
| `GET /price-labels/products?tillId&q` | authenticated + that till | ≤ 30 `{ productId, name, code, barcodes[], unit, price, bulkQty, bulkPrice }`; empty `q` → `[]` |
| `GET /price-labels/barcode/{code}?tillId` | authenticated + that till | one item, or `PRINT_PRODUCT_NOT_FOUND` |
| `POST /price-labels/escpos` | authenticated + that till | `{ tillId, items: [{ productId, copies }], widthDots? }` → `{ data (base64), labels }`, 200 |
| `GET /print-stations` | authenticated + a till | `[{ id, name, kind: bridge/network, online }]` (the active ones) |
| `POST /price-labels/print` | authenticated + that till, Idempotency-Key | `{ tillId, stationId, items }` → `{ jobId, labels }`, 201 |
| `GET /print-jobs/{id}` | its maker or `pos.manage` | `{ id, status: queued/printing/done/failed, error, detail, labels }` |
| `GET /printing/stations` | `pos.manage` | the office's list (with host, port, printerName, widthDots, status, lastSeenAt, createdAt) |
| `POST /printing/stations` | `pos.manage`, Idempotency-Key (the key is not stored in the replay) | `{ name, kind, host?, port?, widthDots? }` → `{ station, key }` (key: BRIDGE only), 201 |
| `PUT /printing/stations/{id}` | `pos.manage` | `{ name?, host?, port?, widthDots?, status? }` |
| `POST /printing/stations/{id}/key` | `pos.manage` | a BRIDGE's new key `{ station, key }`; the old one stops |
| `POST /printing/stations/{id}/test` | `pos.manage`, Idempotency-Key | one sample (a warehouse's printer: a slip) → the job |
| `GET /print-bridge/next` | `@Public()` + `Authorization: Bearer bps_…`, optional `X-Printer-Name`, `X-Printer-State` | `{ job: { id, labels, data } | null }` after ≤ 25 s |
| `POST /print-bridge/test` | the same key | one sample on that printer → the job, 201 |
| `POST /print-bridge/jobs/{id}/done` | the same key | `{ ok, message? }` → the job; a job not PRINTING at this station → `PRINT_JOB_STATE` (409) |

## 5. Error codes (the module's own catalog, `printing.errors.ts`)

`PRINT_NO_TILL` 403, `PRINT_TILL_NOT_YOURS` 403, `PRINT_PRODUCT_NOT_FOUND` 404, `PRINT_TOO_MANY_LABELS` 422, `PRINT_STATION_NOT_FOUND` 404, `PRINT_KEY_INVALID` 401, `PRINT_JOB_NOT_FOUND` 404, `PRINT_JOB_STATE` 409; a job's `error`: `PRINTER_OFFLINE`, `PRINTER_UNREACHABLE`, `PRINTER_REFUSED`. Texts in mn.json `errors.*`.

## 6. Audit

`print_stations` CREATE, UPDATE (before and after, never the key's hash) and TOKEN_ISSUED (a new key). Jobs are not audited: the row is the record.

## 7. Price changes and their labels (ADR-0288)

- **Table** `price_label_prints` (migration `0157_price_label_prints`): `product_id`, `till_id`, `job_id` (null: a phone's Bluetooth print), `price` (what the label says), `copies` 1–20, `printed_by`, `printed_at`; index `(product_id, printed_at)`. App may only INSERT and SELECT.
- **Recording.** `PriceLabelsService.escPos` and `.print` write one row per product after the bytes are made; a station's rows count once their job is DONE; a failed insert is logged and never stops the print.
- **`LabelFollowUpService`** (exported): `changes({ dateFrom, dateTo })` reads pricing's `PriceChangesService.list` (500 a page, at most 5,000 events, then `truncated`), keeps each product's newest change and answers `PRINTED` (a counted print after the change's moment), `PENDING` or `NOT_SOLD` (no active till sells and prices it today, `TillPricesService.soldAt`), with who printed and at which till; `countsOn(day)`; `pendingFor(ctx, tillId)`: the till's waiting products of the last 14 days (≤ 200) at the till's prices.
- **Routes.** `GET /price-labels/changes?dateFrom&dateTo` (`pricing.labels.followup`; ≤ 92 days, 422 otherwise) → `{ counts: { changed, printed, pending, notSold }, rows, truncated }`; `GET /price-labels/pending?tillId` (authenticated + that till) → `PriceLabelItem` + `changedAt`, `oldPrice`.
- **Screens.** Web «Үнэ → Үнийн өөрчлөлт» (`/pricing/changes?from&to&view`); the staff app's «Үнийн шошго» shows «Үнэ өөрчлөгдсөн, шошго хэвлээгүй» with «Бүгдийг нэмэх».
- **Notice.** notifications' job `notifications.labelFollowUp` (08:30) tells the holders yesterday's counts when a label waits (`docs/modules/notifications.md`).
- **Tests.** `test/integration/label-follow-up.int-spec.ts`.

## 8. Pick lists on the warehouses' printers (ADR-0410)

- **`PickPrintsService.print(ctx, ask)`**: orders or a batch, cut by warehouse, drawn (`slip/pick-slip.ts` says what is on a slip, `slip/slip-render.ts` draws it) and queued on the warehouse's station, at most 20 slips a job. Everything is drawn before anything is queued. The answer's `left` names the parts for the browser: `no_printer`, `not_ready`, `door`.
- **`PrintStationsService`**: `byWarehouse()`, `probe()` (LAN printers that serve a warehouse, 1.5 s, at most twice a minute), `health` on every station (§3 «Online», then the bridge's state).
- **`WarehousePrintersService.list()`**: the active WHOLESALE warehouses with their printer, health and today's slips.
- **Routes.** `POST /printing/pick-lists` (`sales.orders.read`, Idempotency-Key) `{ orderIds (≤ 100) } | { batchId, warehouseId? }` → `{ jobs, left }`, 201; `GET /printing/warehouses` (`sales.boards.overview`). `POST` and `PUT /printing/stations` take `warehouseIds` (all of them; left out of a PUT: unchanged).
- **The web.** `features/sales/pick-printers.ts` sends an 80 mm pick list, waits up to 15 s, has the browser print the rest and tells the board once (ADR-0399). «Бэлтгэлийн хяналт» shows the printers.
- **Tests.** `slip/pick-slip.spec.ts` (writes `tmp/slips/*.png`), `test/integration/pick-prints.int-spec.ts`, `print-host.test.tsx`, `printers-page.test.tsx`.

## 9. A hall movement's papers by themselves (ADR-0411)

- **Table** `transfer_papers` (migration `0258_transfer_papers`): `order_id`, `warehouse_id`, `kind` PICK_LIST / MOVEMENT, `target` WAREHOUSE / LEAD, `claimed_at` (the worker began), `job_id` or `miss` NO_PRINTER / NOT_READY, `taken_at`, `taken_by`. App may not DELETE.
- **A batch’s paper** (ADR-0413, migration `0259_transfer_paper_batches`): `batch_id` names the batch, `order_id` its first order; a pick list is the batch’s sheet of that warehouse, a movement document its goods by who ordered (`batchMovementSlip`, `movementByOrderer`). A notice without a target prints where the same part’s pick list went, else on the lead’s PC. On the web a paper of target LEAD prints on A4.
- **`TransferPapersPrintService`** is bound to sales' hook `TRANSFER_PAPER_PRINTER`: `request(tx, userId, papers)` inside sales' transaction closes the older paper of the same part and kind, writes the rows and enqueues `printing.transferPapers` for the warehouses' own; `print(ids)` (the worker) claims each row once, so a repeated job prints nothing twice; `list(ctx, waiting?)`; `take(ctx, ids)`: the papers nobody took before, the caller prints them.
- **States:** `lead`, `no_printer`, `not_ready`, `failed`, `late` (nothing for a minute) wait for the lead's PC; `printing`, `printed`, `taken` do not. A pick list is listed until its part is DONE, a movement document from then on; both while the order is CONFIRMED, PICKING or PACKED, for 48 hours, at most 200.
- **The movement document** is `slip/movement-slip.ts`: what was prepared, in base units, with the ordered count under a shorted line, the door lock's barcode and two signatures. The browser's is `features/sales/movement-paper.tsx`.
- **Routes** (`sales.boards.overview`). `GET /printing/transfer-papers?waiting=true`, `POST /printing/transfer-papers/take` `{ ids }`.
- **The web.** `features/sales/transfer-papers.tsx`: the section on «Бэлтгэлийн хяналт», the strip above the boards, and `AutoPaperPrinter` in the shell for the PC where the switch is on (`tugeel.autoPapers.v1`).
- **Tests.** `test/integration/transfer-papers.int-spec.ts`, `slip/movement-slip.spec.ts`, `transfer-papers.test.tsx`.
