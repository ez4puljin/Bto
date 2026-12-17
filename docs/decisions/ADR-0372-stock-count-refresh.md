# ADR-0372: «Үлдэгдэл шинэчлэх» on a product count, and its history

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-17 |
| Decider | Owner (2026-12-17: «Тооллого цонх дээр үлдэгдэл нь буруу байсныг нөхөж орлого, хөдөлгөөн гэх мэт үлдэгдэл өөрчлөх зүйлс хийж зассаны дараа тооллогоны цонх үлдэгдэл шинэчлэх дарахад үүсгэсэн огнооны үлдэгдэл шинэчилдэг байх. Шинэчлэхийн өмнө ямар байсныг түүхээр харагддаг байна. … Гүйлгээ хийсний дараа үлдэгдэл шинэчлэх Зөвхөн өөрчлөгдсөн барааны тохируулганы гүйлгээг засдаг байх. … 10 / 5 … 6 / 5 болоход … 5ш зарлага … 1ш болж өөрчлөгддөг байх. … бүх барааны гүйлгээг дахин хийдэг байсан. Ийм алдаа хийхгүй. Тооллогоны цонх дотор тухайн цонхны түүх байх»); the rest are Claude's defaults, told to the owner |
| Amends | ADR-0176 (a product count's expected quantity), ADR-0369 (the shares follow a refresh) |

## Context

A product count compares the counted quantity with what the warehouse held when the product was first counted (ADR-0176). When that stock was wrong because a receipt or a transfer had not been entered, the documents are entered after the count, and their movements land after the first count: the count still compares with the old, wrong stock. Erkhet's refresh of an approved count re-did every product's adjustment when one product changed; the owner does not want that.

Bto's ledger dates every row by its posting day, so «the stock of the day the count was created» cannot be read from dates alone: a receipt entered today for goods of last week posts today. What separates a late fix from the count's ordinary flow is the document.

## Decision

1. **«Үлдэгдэл шинэчлэх»** (`GET/POST /stock-counts/:id/refresh`, `inventory.stocktakes.approve` and the warehouse's write scope) lists the documents posted after each counted product's first count that no refresh took yet (not the count's own corrections), with what each moved of which product, and takes the ticked ones into the products' expected quantities: expected + taken, never below zero (`countRefreshExpected`). The window ticks by default every document but the selling flow (SO, PK, CN, POS, PR, CV: `COUNT_REFRESH_FLOW_DOCS`), and a receipt only when its delivery-note date is on or before the day the count was created (`countRefreshTakesByDefault`); the person changes the ticks. Each document is taken up to the ledger row the window showed (`throughLedgerId`), once: taken rows leave the «later change» columns and are never offered again.
2. **Before approval** (COUNTING, REVIEW) a refresh moves only the expected quantity; the difference is counted − expected again, and nothing is posted. The approval then works as before.
3. **After approval** a refresh posts, for each product whose expected quantity moved, only the change of its difference: new difference = counted − new expected, correction = new − posted. It is posted under the count's own number (`StockPostingService.post` with `partial: true` on an APPROVED `ST`), on `stocktake_lines` rows of its own (`refresh_id`; the unique key `stocktake_lines_key` widens to it, migration `0226`), leg 1, `COUNT_CORRECTION`, booked through the line's settlement like the approval. Products whose expected quantity did not move are not touched; the line's `difference_qty` becomes the new total. A shortage that grows takes from the shelves holding the product, then (negative stock allowed, owner 2026-12-11) from the fixed shelf; a surplus goes where the approval would put it.
4. **Shares (ADR-0369) follow.** The count's shortage and surplus move by the changed products alone, at today's selling price; the net is split again by the same percents. A rise is deducted from the same month's pay as a new `STOCK_COUNT` source `count:<id>:shares:refresh:<n>` (the count's n-th refresh; the refresh row is insert-only, written whole once); a fall cannot be credited back by payroll, so the share keeps what was deducted (`stock_count_shares.deducted`) and the window shows the excess for the accountant. A charge to a party made at approval (receivable or a person's pay) is not redone; the history names such products.
5. **History.** `stock_count_refreshes` (who, when, before or after approval, the share totals before and after), `stock_count_refresh_lines` (each changed product's counted, expected before and after, difference before and after) and `stock_count_refresh_docs` (the documents taken, up to which row) are append-only (`REVOKE UPDATE, DELETE, TRUNCATE`). `GET /stock-counts/:id/history` reads the count's audit rows (created, status, typed counts, reasons, settlements, sends, approval, refreshes) with each refresh in full; the window opens it as «Түүх».

## Consequences

- An approved count can change after its approval; its number, date and status stay. The variance report shows the new difference.
- The approval dialog's sentence «өөрчлөх боломжгүй» is the owner's wording and stays; the refresh dialog says what changes.
- A product never counted (uncounted lines taken to zero) has no first count and is not refreshed.
