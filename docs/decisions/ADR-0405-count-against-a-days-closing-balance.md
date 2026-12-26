# ADR-0405: a product count is compared with the closing balance of a chosen day

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-26 |
| Decider | Owner (2026-12-26: «тооллогоны цонх үүсэх огноо сонгодог болго. … тооллого 12/15 өдрийн эцсийн үлдэгдэлээр тулгах ёстой байсан. Үлдэгдэл шинэчлэх дарсан чинь 12/16 өдрийн гүйлгээнүүд орж ирээд Үлдэгдэл өөр болж зөрүү ихэссэн»); the details are Claude's defaults, told to the owner |
| Amends | ADR-0176 #3 (what a count's expected quantity is), ADR-0372 #1 (what a refresh ticks, and «never below zero») |

## Context

The liquor hall is handed over in the morning: the goods are counted before the shop opens and belong to the evening before. A count compared each product with the stock at its own first count (ADR-0176), and «Үлдэгдэл шинэчлэх» (ADR-0372) ticked every transfer and adjustment posted since, so the count of the morning of 12-16 took in the transfers of 12-16 and its shortage grew.

ADR-0372 did without dates because the ledger dates a row by the day it was posted, and a receipt entered late is dated late. For a handover that is the wanted answer: the day's closing balance as the system held it, with a late document taken by hand.

Also, the expected quantity was cut off at zero, so a product already below zero at its first count was compared with 0 and its count posted too little.

## Decision

1. **`stocktakes.balance_date`** (migration `0252`, additive) is the day a product count is compared with. NULL keeps the way of ADR-0176. It is chosen when the count is created, or later with «Үлдэгдлийн огноо» (`PUT /stock-counts/:id/balance-date`, `inventory.stocktakes.approve` and the warehouse's write scope) while the count is COUNTING or REVIEW. It is a day before today: today's balance still moves.
2. **The expected quantity is that day's closing balance**: the sum of the warehouse's ledger rows with `effective_date` up to the day (`StockPostingService.closingBalances`), whenever the product is counted. `ledger_mark` is the newest of those rows; everything posted on a later day is the count's «later change». An uncounted product taken to zero (`ZERO`) goes down by that day's balance, not by today's.
3. **Setting the day works every counted line out anew** and drops what earlier refreshes had taken (`balance_refresh_id`: only refreshes after it count as taken; their rows stay in the history). The counted quantities stay, nothing is posted, the history says who set which day.
4. **A refresh of a dated count ticks nothing by itself.** It lists what was posted after the day; a document that belongs to the day but was entered late is ticked by hand.
5. **The posting does not change**: counted less expected is added to the stock as it is at the approval, so the movements after the day stay.
6. **The expected quantity may be below zero** (ADR-0341), on every count and refresh from now on: the CHECK `stock_count_lines_first` and `countRefreshExpected` no longer cut it off.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Always compare with the evening before | A count in the middle of a selling day needs the stock at each product's own count |
| Tick receipts whose delivery note is dated up to the day | The goods may have arrived after the shelves were counted; the owner's complaint is about documents that came in unasked |
| Take the day away again | What each product's first count held is overwritten; another day can be chosen instead |

## Consequences

- A sale made after midnight belongs to the next day, as everywhere in Bto.
- A count begun while the shop sells and compared with the evening before shows the morning's sales as a shortage: the day is for counts made before opening.
- What was counted before this change with a negative stock keeps its 0 until a day is set.

## Related

ADR-0176, ADR-0341, ADR-0369, ADR-0372, ADR-0402, docs/modules/inventory.md.
