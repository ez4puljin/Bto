# Module: erkhet («Эрхэт тулгалт», ADR-0203, ADR-0222, ADR-0223, ADR-0277, ADR-0353; «Авлага, өглөгийн гүйлгээ», ADR-0219)

Erkhet's customers and items checked against Bto's while Erkhet is still the company's books, and Bto brought to Erkhet for the differences that close safely. Web: `/finance/erkhet`. It never writes to Erkhet. It reads partners, catalog and pricing through their public services and changes customers, products and prices only through them; nobody imports it. Since ADR-0219 it also copies Erkhet's receivable and payable transactions into Bto's books (the second half of this document). It ends with Erkhet on the go-live day (ADR-0077).

## Owned tables (`modules/erkhet/schema.ts`, migration `0104_erkhet_sync`)

| Table | Holds |
|---|---|
| `erkhet_settings` | One row: the address (`https://host`), the company's number inside Erkhet, the name, the password sealed under `ERKHET_KEY_SECRET`, the nightly switch |
| `erkhet_sync_runs` | A check: `QUEUED` → `RUNNING` → `DONE` or `FAILED` with its `failure`; `MANUAL` or `NIGHTLY`; the counts in `summary`. `active_slot` is 1 while it waits or runs (unique: one at a time); a `NIGHTLY` run is unique per `business_day` |
| `erkhet_sync_items` | The rows of a check that differ: Erkhet's side as it stood in the list, Bto's side as it was, the `plan` (a new customer's category, settlement group, kind and phone; for an item missing in Bto, Erkhet's unit code and name, «Задрах харьцаа» and «Жин» as given, ADR-0222), and `resolution` (`APPLIED`, `STALE`, `REFUSED`). Only the last five finished checks keep their rows |

Erkhet's customer and item lists themselves are never stored.

## The integration (`src/integrations/erkhet`)

Erkhet has no API. `ErkhetClient` signs in as a browser would (the form's token from the `csrftoken` cookie, the session cookie from the redirect, both kept by hand), enters the company of the settings, and downloads a list from `/{company}/transactions/trs/to-excel/?source=/{company}/<list>`: `inventory/item/list/` and `customers/list/`. `https` only, no redirect followed to another address, GET only after the sign-in, one client per check. `ErkhetGateway` (global `ErkhetIntegrationModule`, imported by both composition roots) makes clients over `ERKHET_FETCH`, which tests replace with a scripted Erkhet.

## The rules (`@tugeel/shared/erkhet`, `services/erkhet-compare.ts`)

- **Customers by code.** `NAME_DIFFERS` (names compared as Bto stores them), `INACTIVE_IN_BTO`, `MISSING_IN_BTO` (its Erkhet group is an active customer category in Bto; the row carries the plan: that category, and the settlement group and kind most of its customers have, the first phone that reads), `GROUP_NOT_TAKEN` (no such category: Kharkhorin and the suppliers of ADR-0107), `MISSING_IN_ERKHET` (active in Bto only).
- **Items by barcode**, through `lookupCandidates`; when no Bto product carries its barcodes, or it has none, by code (ADR-0277): to the Bto product of that code when it has no barcode, or bears the same name (`nameKey`). `PRICE_DIFFERS` (Erkhet's «Нэгж үнэ» against the warehouse price in force today, more than 0.5 apart; an empty or zero Erkhet price is not compared), `MISSING_IN_BTO`, `NO_BTO_PRICE`, `INACTIVE_IN_BTO`, `AMBIGUOUS`, `NO_BARCODE`, `MISSING_IN_ERKHET`.
- A code repeated in a list is read once. A list without its columns («Код», «Нэр», «Баркод», «Нэгж үнэ»; «Код», «Нэр», «Бүлэг нэр») or without rows fails the check with `UNEXPECTED_FILE`. «Ангилал нэр», «Хэмжих нэгж код», «Хэмжих нэгж нэр», «Задрах харьцаа», «Жин», «Бүт.Үйл код» and «Брэнд код» are read when present.
- **A new product** (ADR-0222, `services/erkhet-new-product.ts`): the base unit by Erkhet's unit name, else its code, among Bto's units (else `PCS`); a `BOX` of n base units when «Задрах харьцаа» is 1/n or n with n whole and ≥ 2 (none when the base unit is the box); the weight from «Жин» above nothing, to four places; Erkhet's code when digits only and no product has that number, else the next free code of its category (the shared code-range rules, as `SkuRangesService.suggest`).
- **Its category and price profile come from erxes** (ADR-0223, amending ADR-0222 #3): before any row, the apply reads erxes once through `ErxesProductFactsFlowService` (module erxes, read only) for the rows of `MISSING_IN_BTO` and `NO_BTO_PRICE` products: the erxes product whose code is Erkhet's code, else the one holding its barcode; its category → the Bto category the product master made of it; its price group (the till's tag plans that reach it) → the profile most Bto products of that group carry. What erxes does not settle (not found, no Bto counterpart, no saved erxes sign-in, erxes down) takes the request's `categoryId` / `profileId`; without one the row is `REFUSED`. The result counts the applied products that took a choice (`fallback`) and says why erxes was not read (`erxesFailure`).

- **The full sync** (ADR-0277, `ERKHET_AUTO_ISSUES`): after the night's check the worker applies, in order, `NO_BTO_PRICE`, customers' `MISSING_IN_BTO` and products' `MISSING_IN_BTO`, through `ErkhetApplyService.applyAll`, as the job `job:erkhet.sync`; counts in the run's `summary.auto`. A new product erxes does not settle takes the Bto category named as Erkhet's «Ангилал нэр» and the profile «Үндсэн»; a product whose Erkhet code Bto holds under another name is left (`left`). A customer's name is never taken; nothing is switched off. Since ADR-0287 #4 (owner 2026-12-05) a price that differs is not taken by the full sync: Bto prices its products from the suppliers' rules, and `PRICE_DIFFERS` waits for a person's «Үнийг тааруулах».
- **The details' fill** (ADR-0291, `services/erkhet-details.service.ts`): after the full sync, every item paired with one active Bto product (`compareProducts(...).pairs`) fills what Bto lacks: barcodes no Bto product holds and no other Erkhet item repeats, Erkhet's category for a product under «Ангилаагүй», «Жин», «Бүт.Үйл код», a box from «Задрах харьцаа» where Bto has only the base unit and the same base, and the supplier of «Брэнд код» for a product without one (`ProductsService.updateInTx`, `BarcodeService.addInTx`, `UnitsService.addInTx`, `ProductSuppliersService.linkManyInTx`); counts in `summary.details`. An item without a barcode whose code does not settle it is paired by a name exactly one unpaired Bto product bears.
- **Held-back customers, names, old codes** (ADR-0296): a customer whose group has no active Bto category comes in under «Bto-д оруулахгүй харилцагчид» (`ERKHET_HELD_BACK_CATEGORY`) when that category exists; `CUSTOMER / NAME_DIFFERS` was auto until ADR-0431: since then a customer keeps its Bto name and the row waits for a person's tick; an Erkhet code with letters (`erkhetCodeAsBarcode`) is looked up among Bto's barcodes before the code and is added as a barcode by the details' fill. Customers Erkhet lacks are never removed by the sync.
- **Old codes apart** (ADR-0318): an item whose code has letters pairs with the Bto product holding the code as a barcode before any barcode is looked at; a barcode another Erkhet item shares (`repeatedBarcodes`) neither pairs such an item nor goes onto the product created for it; one that nothing pairs is `MISSING_IN_BTO` with `plan.barcodes` (its unshared barcodes and the code) and is created by the full sync, unless unpaired Bto products bear its name (`NO_BARCODE`).

## Reads and writes in other modules

The ledger copy adds: `fin-bridge` `FinErkhetBooks` (posting, the copied open items, Bto's own documents), `finance` `PaymentsService.voidInTx`, `JournalService.reverseManualInTx`, `ArLedgerService.heldByBankStatement`, and `partners` `SuppliersService.findByCodes`.

- `partners`: `CustomersService.directory()`, `findByCodes`, `findByIds`, `createInTx`, `updateInTx`; `CustomerCategoriesService.findByNames`.
- `catalog`: `CatalogImportService.directory()` (every product with its barcode count), `barcodeOwners(lookupKeys)`, `reference()`, `productsByIds`, `createManyInTx` (ADR-0222); `CategoriesService.list()` (the chosen category, the code ranges).
- `pricing`: `ProductPricesService.inForce(ids, day)`, `setInTx`; `PriceProfilesService.forImport()` (the chosen profile); `SaleReadinessService.completeManyInTx` (ADR-0222).
- `identity`: `AuditService`, `UserNamesService`.
- `erxes` (ADR-0223): `ErxesFactsModule`, `ErxesProductFactsFlowService.read(keys)`, between transactions.

## Jobs

| Job | When | Does |
|---|---|---|
| `erkhet.sync` `{ runId }` | enqueued with the run | `ErkhetRunFlowService.execute`: sign in, download, compare, store; after a `NIGHTLY` check the full sync (ADR-0277). No retry; a second delivery leaves a finished check alone |
| `erkhet.nightly` | 04:40 Ulaanbaatar | starts the day's check when the sign-in is complete and the switch is on |

## API (`/api/v1/erkhet`)

| Route | Right | Does |
|---|---|---|
| `GET settings`, `PATCH settings` | `erkhet.settings.manage` | the sign-in without its password; a typed address is cut to its origin; a new address clears the saved password |
| `POST settings/test` | `erkhet.settings.manage` | signs in with what is typed (the saved values fill the rest; the saved password only for the saved address), saves nothing: `{ ok, reason, status }` |
| `GET sync` | `erkhet.sync.read` | `{ configured, nightly, active, latest, failed }`: the check under way, the latest finished one with its counts, and a later failed one |
| `POST sync/runs` `{ full? }` | `erkhet.sync.manage` | 202 with the queued run; with `full` (the button «Бүгдийг тааруулах», ADR-0291 #5) the check then runs the full sync and the details' fill as the night's does; 409 `ERKHET_NOT_CONFIGURED`, `ERKHET_SYNC_RUNNING` |
| `GET sync/items?kind&issue&q&open&cursor&limit` | `erkhet.sync.read` | rows of the latest finished check, keyset by id; `q` matches either side's code, name and barcodes and Erkhet's group or category; a row carries `plan` (a customer's) and `productPlan` (Erkhet's units of a missing product) |
| `POST sync/apply-all` | `erkhet.sync.manage` | «Бүгдийг тааруулах» (ADR-0277): the full sync now on the latest finished check: `{ applied, stale, refused, left, failed, at }`; 409 `ERKHET_RUN_SUPERSEDED` with no finished check |
| `POST sync/apply` `{ itemIds }` or `{ kind, issue }`, with `categoryId`, `profileId` (both optional: what a product erxes does not settle takes, ADR-0223) | `erkhet.sync.manage` | brings Bto to Erkhet, up to 500 rows: `{ applied, stale, refused, skipped, fallback, erxesFailure }`; 409 `ERKHET_RUN_SUPERSEDED` for rows of an older check; 422 for a `categoryId` that is unknown or a `profileId` that is unknown, archived or without values today |

## Invariants

- No route, job or client method writes to Erkhet.
- The password is never returned, audited or logged; it reaches only the saved address.
- A check changes nothing in Bto but its own three tables; only `sync/apply`, `sync/apply-all` and the full sync after the night's check change customers, products and prices, one row and one transaction at a time, each audited as the acting person's or the job's.
- A row is settled once: applied, stale or refused, by whoever claimed it first.

## Tests

`integrations/erkhet/erkhet.client.spec.ts`, `services/erkhet-compare.spec.ts`, `services/erkhet-sheets.spec.ts`, `services/erkhet-new-product.spec.ts` (the box either way round, the weight, the unit, the code; synthetic rows only) and `test/integration/erkhet-sync.int-spec.ts` (rights, the sign-in's secrecy, a check end to end against a scripted Erkhet, the three changes of ADR-0203, products added from ticked rows with their code, barcodes, box, weight, price and completion, a stale and a refused row, an unusable choice refused, unpriced products priced and completed with the largest pack whole, products filed and priced as a scripted erxes files them with the choices as the fallback, erxes down and no sign-in counted as fallback, queries only, stale and superseded rows, failures, the nightly start).

## The page («Тулгалт», ADR-0203, ADR-0222)

The issue's list; on an issue «Bto-д тааруулах» acts on, a tick on each open row and «Бүгдийг сонгох» in the head. The button acts on the ticked rows, or on every open row of the issue: «Bto-д нэмэх» and «Нэрийг тааруулах» for customers and «Үнийг тааруулах» for price differences after a confirmation; «Bto-д нэмэх» for products and «Үнийг тааруулах» for products without a price after a dialog (`erkhet-apply-dialog.tsx`, ADR-0223): «Ангилал, үнийн профайлыг бараа бүрээр erxes.bto.mn-ээс авна.», then the fallbacks «Erxes-ээс олдохгүй бол ангилал» (adding only, may be left empty: such products are refused) and «Erxes-ээс олдохгүй бол үнийн профайл» («Үндсэн» proposed). After applying, a toast counts the products that took them. Products show Erkhet's category beside the barcodes.

---

# «Авлага, өглөгийн гүйлгээ» (ADR-0219)

Erkhet's transactions on its accounts of the customers' receivables and the suppliers' payables, copied into Bto's books under each party every night until the go-live day, with each party's balance before the start date. Web: `/finance/erkhet`, the part «Авлага, өглөгийн гүйлгээ». The customer ledger, the supplier ledger, the balances and the settlement SMS then read Erkhet's figures from the books.

## Owned tables (migration `0112_erkhet_ledger_copy`)

| Table | Holds |
|---|---|
| `erkhet_ledger_settings` | One row: Erkhet's two account codes (`120101`, `310101`), the start date (`2026-10-01`), `posting` (on once «Bto-д оруулах» ran, off after a revert), Erkhet's internal ids of the two accounts as the last run found them |
| `erkhet_ledger_runs` | A run: `CHECK`, `POST` or `REVERT`; `MANUAL` or `NIGHTLY`; the state, the failure with what it names, the totals in `summary`, what the person chose for Bto's own documents. One waits or runs at a time; the night's is once a day |
| `erkhet_ledger_trs` | An Erkhet transaction on one account (unique by account code and `tr_id`): its date, totals and hash as Erkhet shows it now, `gone` when the last complete download no longer held it, and where its copy stands (`state`, `posted_hash`, `live_revision`, `last_revision`, `posted_date`, `posted_parties`), the path that opens it in Erkhet |
| `erkhet_ledger_lines` | A transaction's lines on the account in Erkhet's order: party code and name, debit, credit, «Гүйлгээний утга», «Баримтын дугаар» |
| `erkhet_ledger_openings` | A party's debit and credit on an account before the start date, with the same standing columns |
| `erkhet_ledger_opening_reads` | Per account: the day the opening was summed through, the pages and lines read, the totals. A later run reads the history again only when the start date changed |
| `erkhet_ledger_parties`, `erkhet_ledger_allocations` | A party whose copied items want pairing (`dirty`) and the ALLOCATION documents that paired them (`live`) |

## The integration

`ErkhetClient.journalPage` (a page of the general journal filtered to an account), `accountIds` (the filter form's account list: code to Erkhet's internal id) and `transactionPath` (a transaction's `update_url`; `delete_url` is never read). `erkhet.journal.ts` reads a page: the rows of `var items = [ … ]`, or the table by its headings when the script is missing; amounts with thousands separators; a negative amount as the other side; an empty page past the end as no lines; `joinJournalPages` gives the lines a page begins with to the transaction the page before ended with.

## The rules (`services/erkhet-ledger-plan.ts`, `@tugeel/shared/erkhet`)

- `groupJournal`: lines into transactions, numbered in Erkhet's order also across a page break; the hash covers the date and each line's party code, amounts, text and bill number.
- `planCopy`: `POST` (not in the books), `REVISE` (the hash changed), `REVERSE` (gone), `UNMATCH` (posted, but a party is no longer known), `LEAVE_OUT` (a party code is not in Bto, or a line has none), `DROP` (gone before it was posted), `NONE`.
- `trPosting`, `openingPosting`: the document. The party line by key `AR` or `AP` under the party, the other side on key `ERKHET_CLEARING`; nothing for a transaction without amounts.
- `pairOldestFirst`: a party's copied credits against its copied debits, oldest first.

## Books (through `fin-bridge`'s `FinErkhetBooks`, as source BTO)

| Document type | Class | Source key | Number |
|---|---|---|---|
| `ERKHET.TR` | JOURNAL | `ERKHET_TR` / `<account>:<tr_id>` / revision | Erkhet's bill number, else its transaction number |
| `ERKHET.OPENING` | OPENING | `ERKHET_OPENING` / `<account>:<party code>` / revision | `<account>-<party code>` |
| `ERKHET.ALLOCATION` | ALLOCATION | `ERKHET_ALLOCATION` / the row id of `erkhet_ledger_allocations` | the core's allocation series |

The clearing account is «Эрхэтээс хуулсан гүйлгээний тохируулга», found by its key `ERKHET_CLEARING`: `390102` from the chart template on an empty chart; on a chart that is not empty migration 0112 creates it on `390102` or the next free code up to `390199`, and leaves a key that already has a rule alone. The ledgers (`ArLedgerService.ledger`, `ApLedgerService.ledger`) mark a line of these types with `erkhet: { kind, key, billNumber, text }`.

## A run (`ErkhetLedgerFlowService`, job `erkhet.ledger`)

1. **Download** (a check, the night's run, a post once posting is on): sign in, resolve the two account ids, read every page from the start date to today, and the whole history up to the day before the start date when no opening stands for that day. A line of another account or day, or a page that cannot be read, fails the run; the first page is read again at the end and the read repeated when it moved.
2. **Stage**, one transaction: new transactions inserted, changed ones replaced, unseen ones marked `gone`.
3. **Plan**: every copy's action, with the customers and suppliers of the party codes.
4. **Post** (not for a check), oldest first, a transaction per copy; pairings of the parties of copies about to be reversed are taken back first, and every dirty party is paired at the end, also after a failure.
5. **Addresses**, after the run has ended: up to 1,500 transactions without a path are asked for, newest first.

## Jobs

| Job | When | Does |
|---|---|---|
| `erkhet.ledger` `{ runId }` | enqueued with the run | `ErkhetLedgerFlowService.execute`. No retry; a second delivery leaves a finished run alone |
| `erkhet.ledgerNightly` | 03:10 Ulaanbaatar | starts the day's download and post when the sign-in is complete, the night's switch is on and posting is on |

## API (`/api/v1/erkhet/ledger`)

| Route | Right | Does |
|---|---|---|
| `GET` | `erkhet.sync.read` | the settings, the run under way, the latest finished one with its totals, a later failed one, whether a fresh check stands, the copies in the books and the blocked ones |
| `PATCH settings` | `erkhet.settings.manage` | the two account codes and the start date |
| `POST runs` `{ kind, ownDocuments?, reason? }` | `erkhet.sync.manage` | 200 `{ started, refusal, run }`. Refusals: `NOT_CONFIGURED`, `RUNNING`, `NOT_CHECKED` (the first post needs a check of the last 24 hours), `CHOICE_REQUIRED` (Bto's own documents stand and nothing was chosen), `NOT_REVERSIBLE` (one of them cannot be reversed from here: its kind, or a bank statement line holds it), `NOTHING_POSTED` (a revert with no copy in the books) |
| `GET parties?account&unmatched&q&cursor&limit` | `erkhet.sync.read` | per account and party code as Erkhet shows it: the opening, debit, credit, closing, the line count and the Bto customer or supplier (null: not in Bto) |
| `GET own-documents` | `erkhet.sync.read` | Bto's own documents on the receivable and payable accounts with a party, their total, and for each what keeps it from being reversed here (`KIND`, `BANK_STATEMENT`) |
| `GET links?keys=120101:13659251,…` | `finance.read` | the address of each copied transaction in Erkhet, `exact: false` while it is the journal list of the day |

## Invariants

- No request other than GET reaches Erkhet after the sign-in, and no address holding «delete» is ever requested or stored.
- A check posts nothing. A post never creates a party.
- A copy is one live document at most: a new revision posts only after the one before it was reversed.
- Bto's own documents are reversed only by a person's explicit choice, through their own services; none is deleted.
- Every run can be repeated: a stage replaces, a posting is keyed, a pairing clears its `dirty` mark in its own transaction.

## Tests

`integrations/erkhet/erkhet.journal.spec.ts` (the script and table forms, thousands separators, the empty last page, several lines in one transaction, the account list, the update address), `erkhet.client.journal.spec.ts` (the three requests, GET only, never «delete»), `services/erkhet-ledger-plan.spec.ts` (new, changed, vanished, unmatched; the documents; the pairing) and `test/integration/erkhet-ledger-copy.int-spec.ts` (rights; a check posts nothing; a post makes the party balance the opening plus debits less credits; a second run posts nothing; a changed and a vanished transaction follow; an unmatched party is left out and picked up; a revert; the ledger row's address; the SMS balance; a closed month; Bto's own documents; GET only).


---

# The opening tie-out («Эхний үлдэгдлийн тулгалт», ADR-0297)

Bto's books on the opening day (`erkhet_settings.opening_date`, default `2026-12-06`) held against Erkhet's closing balances of that day, per account and per customer and supplier; what differs is posted dated that day.

- **Table** `erkhet_opening_runs` (migration `0160_erkhet_opening_tieout`): one run, `correct` or only looking, its summary (counts by state, the correction's document numbers and amount, Erkhet's own imbalance, the first 1,000 differences). One waits or runs at a time; the night's is once a day. `erkhet_settings` gains `opening_date`, `opening_correct`, `opening_poster`.
- **The integration**: `ErkhetClient.balanceReport('trialBalance' | 'debt', date)` POSTs the read-only «Тайлан авах» forms; `erkhet.reports.ts` reads the tables (`readTrialBalance`, `readDebtReport`, `partySums`).
- **The rules**: `services/erkhet-opening-plan.ts` (pure). 150101, 390101, the clearing account and another company's accounts (`OTHER_COMPANY_ACCOUNT_CODES`: 310104, ADR-0423) are not compared; customer and supplier accounts per party; an account Bto lacks is `NO_ACCOUNT`, a party Bto lacks `NO_PARTY`, neither posted. The ids are looked up for Erkhet's parties and for those only Bto holds (`tieOutPartyCodes`): a party Erkhet settled to zero is not in its report and is corrected all the same (ADR-0435).
- **Books**: `FinanceImportsService.tieOutFacts` (balances by account × party code; with `openingOnly` only what OPENING documents hold, so a document of Bto's own dated on or before the day is never cancelled, ADR-0435) and `postTieOutInTx` (FIN.OPENING documents, source FIN, key `erkhet-tieout:<run>:<n>`, offset 390101, as the run's staff member).
- **Jobs**: `erkhet.opening` (one run, no retry) and `erkhet.openingNightly` at 05:20 (after the 04:40 check), only once `opening_date` is set and the night's switch is on.
- **API** `/api/v1/erkhet/opening`: `GET` (`erkhet.sync.read`), `PATCH settings` `{ correct?, openingDate? }` and `POST runs` `{ correct }` (`erkhet.settings.manage`; a correcting start names the person as the night's poster).
- **Tests**: `integrations/erkhet/erkhet.reports.spec.ts`, `services/erkhet-opening-plan.spec.ts`, `test/integration/erkhet-opening-tieout.int-spec.ts` (a party settled to zero, a late document of Bto's own, a repeat posts nothing).

---

# The October replay's reader (`tools/erkhet-replay`)

`GET /api/v1/erkhet/inventory-lines?date&page&pages` (`erkhet.sync.manage`): Erkhet's inventory transactions («Бараа материал», `/{company}/inventory/trs/?date1&date2&page`, 100 lines a page in `var items`) of one day, up to 20 pages a request, through the saved sign-in (`ErkhetInventoryFlowService`, `ErkhetClient.inventoryPage`, `readInventoryPage`); `{ lines, nextPage }`, `nextPage` null once a page came empty. GET only, nothing stored. The tool `tools/erkhet-replay` makes the lines again in Bto through the staff API (its README); `erkhet.inventory.spec.ts` checks the reading.

---

# Erkhet's last receipt prices («Өмнөх орлого … · Эрхэт», ADR-0353)

Erkhet's last 2026 receipt price of each product, a reference for the receipt window: its line panel shows, as «Өмнөх орлого», the newer by date of Bto's own last receipt price (`GET /receipts/last-prices`, ADR-0099 #3) and this one, Erkhet's marked «Эрхэт»; on the same day Bto's wins. It never moves stock, cost (`avg_cost`, the ledger, cost layers), payables, base prices or sale prices.

- **Table** `erkhet_last_receipt_prices` (migration `0202_erkhet_last_receipt_prices`): one row per product (`product_id` the key, → `products`), `erkhet_code`, `unit_price` NUMERIC(14,4) per base unit as Erkhet's «Нэгж үнэ» (> 0, finite), `receipt_date`, `doc_number`, the partner's and location's code and name, `source` (the loaded file's name), `loaded_at`. The api's role only reads it (INSERT, UPDATE, DELETE and TRUNCATE revoked from `app`); only the loader writes it, as `migrator`. No `ai.*` view: it is cost data.
- **The reader**: `ErkhetLastReceiptPricesService.of(productIds)`, exported with `ErkhetPricesModule` (its only provider): procurement imports it for the purchase order window (ADR-0365); nobody else.
- **API** `GET /api/v1/erkhet/last-receipt-prices?productIds=…` (≤ 50, `inventory.costs.manage`, the right of `GET /receipts/last-prices`): `[{ productId, erkhetCode, docNumber, date, partnerName, locationName, basePrice }]`, `basePrice` with two decimals HALF_UP; a product without a row is left out.
- **Where the two meet**: in the web (`features/inventory/api.ts`: `useErkhetLastReceiptPrices`, `newerLastPrice`), because inventory may not import erkhet (architecture §4) and erkhet → pricing / erxes → inventory would make a cycle. The panel asks both routes and shows the hint once both have answered. `ReceiptsService.lastPrices` and everything built on it (the price alerts, ADR-0272; supplier returns, ADR-0305; read Bto's receipts only; the purchase order window merges both itself (ADR-0365).
- **The loader** `tools/erkhet-last-receipts` (its README): a CSV of the owner's reduced Erkhet export (150101, one row per product), checked row by row (product present, its `sku`, `ACTIVE`, price > 0, a real date, no product twice); a dry run by default, `--apply` upserts in one transaction (refused while a row is refused, unless `--skip-refused`), never deletes, and writes one audit row `cli:erkhet-last-receipt-prices`. `rules.test.mjs` proves the CSV reading and the checks.
- **Tests**: `test/integration/erkhet-last-receipt-prices.int-spec.ts` (the rows answered and rounded; Bto's route and `ReceiptsService.lastPrices` without Erkhet's rows; the cost right; the table read-only to `app`, its price check and key).

# The stock tie-out («Барааны үлдэгдлийн тулгалт», ADR-0370)

Bto's opening stock held against Erkhet's closing stock of the opening tie-out's day, per Erkhet location and the Bto warehouse that holds it (`ERKHET_STOCK_LOCATIONS`).

- **Table** `erkhet_stock_runs` (migration `0224_erkhet_stock_tieout`): one run, `correct` or only looking, its summary (counts by state, the adjustments' numbers, every row with both counts). One waits or runs at a time; no night run.
- **Erkhet**: `ErkhetClient.stockReport(location, date)` posts the read-only report form one location at a time; `readStockReport` (`integrations/erkhet/erkhet.stock.ts`) sums an item's accounts per location.
- **Bto**: `AdjustmentsService.openingTotals(warehouseIds)` (inventory): posted OPENING less OPENING_REVERSAL per warehouse and product, with the newest opening line's shelf.
- **The rules**: `services/erkhet-stock-plan.ts` (pure); pairing by SKU, barcode, then a unique active name in `ErkhetStockFlowService`.
- **Correcting**: only `FOUND` rows, per warehouse an OPENING (up, Erkhet's cost) and an OPENING_REVERSAL (down) through `postSystemInTx`, as the person who started the run, in the run's transaction.
- **API**: `GET /erkhet/stock` (`erkhet.sync.read`: the run under way, the latest, a later failed one, without rows); `GET /erkhet/stock/rows?differs&location&state&q&offset&limit` (the latest run's rows); `POST /erkhet/stock/runs { correct }` (`erkhet.settings.manage`, 200 `{ started, refusal, run }`).
- **Job** `erkhet.stock { runId }`: exclusive, never retried; a run past 45 minutes is closed `INTERRUPTED` by the next start.
- **Tests**: `integrations/erkhet/erkhet.stock.spec.ts`, `services/erkhet-stock-plan.spec.ts`, `test/integration/erkhet-stock-tieout.int-spec.ts` (a look posts nothing; rights; a correction moves only the differing rows at Erkhet's cost; a repeat posts nothing; the ledger reconciles).
