# ADR-0341: Stock may go below zero; nothing is adjusted in automatically

|           |   |
| --------- | - |
| Status    | Accepted (supersedes the «no negative stock» rule of architecture §5.3 and ADR-0063 #5's POS_SHORTFALL adjustment; reverses the owner's 2026-12-08 choice for picks and ADR-0314's surplus) |
| Date      | 2026-12-11 |
| Deciders  | Owner (2026-12-11 «Тохируулга огт хийгдэхгүй, Үлдэгдэл нь шууд хасах руу ордог болго», and on the card «Bto-д хасах үлдэгдлийг бүх агуулахад зөвшөөрөх үү?» → «Тийм, хасах үлдэгдэл зөвшөөр»), Claude |

## Context

Since delivery 1 no balance could go below zero. A till that sold what the shelf lacked posted a `POS_SHORTFALL` adjustment first (ADR-0063 #5); since 2026-12-08 a pick beyond the shelf (PRs 188/194/197) and a transfer correction (ADR-0314) posted a `SURPLUS` adjustment. On live, «Заалны архи» showed 33 such adjustments in five days, «Үндсэн заал» about 3,000. The owner did not expect them, and two cases counted goods twice: the till's adjustment brought them in, then the late transfer brought them in again.

## Decision

1. **Balances may go below zero, everywhere.** Migration `0193` drops `bin_stock_nonneg`, `warehouse_stock_nonneg` and `warehouse_stock_sellable` and adds `warehouse_stock_reserved_nonneg` (`reserved >= 0`). `StockPostingService.post` no longer refuses with `STOCK_INSUFFICIENT`; every leg's balance rows are inserted when missing.
2. **No automatic adjustment.** The till's `POS_SHORTFALL` adjustment, the pick's and the transfer correction's `SURPLUS` are gone. A till sale still lists what the shelf lacked in `pos_shortfalls` (its `adjustment_id` and `adjustment_number` are null since 0193), so «Асуудалтай бараа» and the sale's «Үлдэгдлийн зөрүү» keep working. Deliberate documents (manual adjustments, stocktakes, opening stock, the morning sheet's approval) stay.
3. **Cost (FIFO, ADR-0268).** A negative balance holds no layer. What leaves beyond the layers is costed at the warehouse average (0 for a product never received). What arrives into a negative balance fills the hole first and lays a layer only for the rest; the hole's value difference, its quantity × (the average it left at − the cost it arrives at), is booked with the arriving document as `COST_CHANGE` (against the cost of sales), so the stock account again equals the layers' value. The reconcile compares the layers with `greatest(on_hand, 0)`.
4. **Seen, not hidden.** The stock list, a product's bins, a bin's content, a stocktake's frozen lines and a product count include negative rows; a bin with a negative row is not archived.

## Consequences

- A negative number is the sign that goods were sold or moved before they were received or transferred in Bto; a receipt, a transfer or a count fixes it.
- The sale's cost of a product sold from a hole is provisional (the average, or 0) until the goods arrive; the books correct it on arrival, on the arrival's date.
- Integrity tests now prove that no update is lost when concurrent postings overdraw (`stock-posting`, `issues-races`, `pos-races`, `stock-mixed-races`) and that holes fill first (`stock-posting`).
- The live «Заалны архи» automatic adjustments are removed separately, with the owner's approval.

## Related

ADR-0063 #5, ADR-0268, ADR-0314, ADR-0316, docs/architecture.md §5.3, docs/modules/inventory.md.
