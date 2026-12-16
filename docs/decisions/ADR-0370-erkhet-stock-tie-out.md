# ADR-0370: The opening stock is held against Erkhet's closing stock of the opening day per location, and only what differs is corrected

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-16 |
| Decider | Owner (2026-12-16 11:27 UB «барааны үлдэгдэл тулгалт хий.», after 2026-12-15 «Яг бодитоор эрхэт дээрхи эцсийн үлд, bto дээрхи үлд харагддаг байх. Зөрүүтэй байгаа мөрүүдийг filter хардаг байх. Зөвхөн зөрүүтэй байгаа мөрүүдийг эхний үлдэгдэл шинэчилдэг байхаар хий.» and 2026-12-16 10:22 UB «… 12/6 эцсийн үлдэгдлээр орж байх ёстой? Бүх тулгалт»); the read from the server allowed on the card «Тийм, серверээс уншиж ол» |

Builds on ADR-0297 (the opening balances' tie-out, whose day it uses and whose point 5 left stock for later), ADR-0293 (every Erkhet location's stock goes in where it is) and the go-live opening load of 2026-12-07.

## Context

Bto's opening stock was loaded on 2026-12-07 from Erkhet's stock of 2026-12-06 per location (import job #5 and opening adjustments ADJ-2026-000008…14). Erkhet stays in use and its people still post into earlier days, so its 12-06 closing stock moves after the load. The owner wants Erkhet's closing count and Bto's side by side, the differing rows filterable, and only those corrected.

Erkhet's «Бараа материалын тайлан /өртгөөр/» (`inventory/report/generate/`, `get_kind=location_account`, `get_tr_kind=all`, one `inv_location`) is a read-only form whose POST answers an HTML table per location and account: an item's code, name, opening, in, out, closing count and amount, and unit cost. A location takes Erkhet 5 to 15 seconds; the store's hall (03) about three minutes; all locations in one request did not answer within five minutes, so the run asks one location at a time.

## Decision

1. **The locations** (`ERKHET_STOCK_LOCATIONS`, the owner's mapping of 2026-12-07): 01 → WH3, 02 → WH6, 03 → S1, 08 → S2, 10 → WH8, 11 → WH1, 12 → WH4; 13 has no Bto warehouse yet (its rows are `NO_WAREHOUSE`); Kharkhorin's 04 and 05 are another company and are not read. A report whose location heading is not the one asked for stops the run.
2. **A run** (`erkhet_stock_runs`, job `erkhet.stock`, migration `0224_erkhet_stock_tieout`) signs in with the saved Erkhet account, reads the report of the opening tie-out's day (`erkhet_settings.opening_date`, default 2026-12-06) per location and holds it against Bto's opening stock: per warehouse and product, the posted OPENING adjustments less their OPENING_REVERSALs (`AdjustmentsService.openingTotals`), in base units. An item under two accounts of one location is one count; two Erkhet codes that are one Bto product are summed.
3. **Pairing** Erkhet's item with Bto's product: its code as a SKU, else its code as a barcode (old codes kept on renewed products), else its name when exactly one active product bears it (as the opening import paired 126 items). States: `FOUND` (differs), `AGREED`, `NO_PRODUCT`, `NO_WAREHOUSE`, `INEXACT` (a fraction of a product counted in whole pieces), `BTO_ONLY` (Bto's opening holds a product Erkhet does not list at that location), `CORRECTED`.
4. **Correcting** («Шалгаад засах», `erkhet.settings.manage`): only `FOUND` rows, in one transaction, as the person who pressed it: per warehouse one OPENING adjustment for the rows Erkhet has more of (cost Erkhet's closing amount ÷ count when both are positive, else the average) and one OPENING_REVERSAL for the rows it has less of; on the shelf of the product's newest opening line, else the hall's floor or the warehouse's «Тавиургүй». Stock cannot be backdated, so the adjustments are dated today; they count as opening stock in the stock books. Nothing else is posted: `NO_PRODUCT`, `NO_WAREHOUSE`, `INEXACT` and `BTO_ONLY` are shown for a person. A repeat after a correction finds nothing to post.
5. **No night run.** The store's report takes Erkhet minutes and a correction moves stock; a person starts it from «Санхүү → Эрхэт тулгалт → Барааны үлдэгдлийн тулгалт».
6. **The erkhet module may import inventory** (`eslint.config.mjs`, architecture §4) for `AdjustmentsService` and `BinsService` alone.

## Consequences

The page shows each item and location with Erkhet's count, Bto's opening count, the difference and its state, filtered by location, by text and «Зөвхөн зөрүүтэй» (on by default). A correction changes today's stock by the difference, so stock that sold or moved since the opening keeps its movements. A negative Erkhet count is followed (negative stock is allowed since 2026-12-11). When Bto replaces Erkhet for good this tie-out has nothing left to follow and is retired with ADR-0297.

## Related

ADR-0297, ADR-0293, ADR-0203, docs/modules/erkhet.md «The stock tie-out», docs/architecture.md §4.
