# ADR-0334: «Тасарсан бараа»: what ran out where it had been in stock, read from the ledger

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-11 |
| Decider | Owner (2026-12-11 03:42 UB: «Тасарсан барааны тайлан авдаг байх. Үлдэгдэл нь 0 болоход шууд цаг нь бүртгэгддэг байх … Барааны харьа агуулах болон үндсэн заал, заалны архи тус бүрээр … Өмнө үлдэгдэл байж байгаад тухайн байршил дээр 0 болсон бол харагддаг байна … Огт зараагүй барааг 0 болчихлоо гэж гарч ирэхгүй») |
| Builds on | ADR-0007 (the append-only ledger), ADR-0039 (low stock), ADR-0192 (report replica), ADR-0330 (orders from minimums) |

## Decision

1. **The locations**: a product's home warehouse (`product_locations.is_home`) and every active STORE warehouse (the halls). Other wholesale warehouses only mirror Erkhet's places (2026-12-07) and are left out.
2. **Nothing is recorded**: the moment is read from `stock_ledger`. Stock never goes below zero, so a location at zero now reached it with its last outgoing movement; «0 болсон» is that movement's `posted_at`, exact to the second, and covers what was already out before this report existed. A location with no outgoing movement never had stock and never shows (the owner's «огт зараагүй»).
3. **Any way out counts** (a till or wholesale sale, a transfer to a hall, a stocktake, a goods issue): the owner's meaning is «it was there and now it is gone». The row says which document emptied it («Юугаар дууссан»), so a transfer or a count is told from a sale.
4. **«Одоо дууссан»** (default) lists the locations out now, longest first, with days and hours. **«Түүх»** lists the periods that began in the last 7, 30 or 90 days and when the goods came back, walking back from today's balance over the window's movements (netted per document, so a shelf move inside a warehouse is ignored).
5. Each row shows the location's minimum, what is already asked for (a home warehouse: open purchase orders, as «Захиалах барааны хяналт» counts them; a hall: its open orders on its transfer pipelines, as ADR-0330 does) and, for a hall, the free stock at the home warehouse.
6. Route `GET /reports/stock-outs`, `@Authenticated` like the stock and the low-stock list (no costs), under `/reports` so it runs on the report replica and its gate. Menu «Агуулах → Тасарсан бараа».

## Consequences

- No migration, no change to stock posting or the tills.
- An outage that began before the history window shows in «Одоо дууссан» while it lasts, but not in «Түүх».
- If a product's home warehouse changes, its old home's outages leave the report.
