# ADR-0336: a posted goods receipt is edited in place, with its history inside it

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-11 |
| Decider | Owner (2026-12-11: «Эрх бүхий хүмүүс засах боломжтой байх»; «Шууд засдаг байна. Нэмэлт засварын гүйлгээ бусад зүйлс хийхгүй, харин тухайн баримт доторхи түүх дотроо хэн яаж зассан нь харагддаг байна») |
| Amends | ADR-0115 (a posted receipt's quantities were final), ADR-0233 (what a receipt books) |

## Context

ADR-0335 lets a posted goods issue be edited in place. The owner asked the same for receipts («Орлого»). Until now a posted receipt's quantities and lines were final; only its prices could change, through the accountant's re-costing until its deadline. The ledger stays append-only, the cost layers (ADR-0268) must keep matching the stock, and the books' INVENTORY account must keep following the stock's value (F4) with the supplier's payable following the receipt.

## Decision

1. **«Засах» on a posted receipt** (`POST /receipts/:id/revise`, `inventory.receipts.manage`, `Idempotency-Key`). The body is the whole new content (each line: the live line it keeps or none, unit, quantity, and for a cost holder the note's price per entered unit and free goods) and an optional reason. A price sent without `inventory.costs.manage` is 403. Same content: nothing happens. A line an expiry record names cannot change (`RECEIPT_LINE_EXPIRY`); a line keeps its product; a line that did not arrive («Ирээгүй») stays as it is.
2. **Lines**: each removed or changed line is marked `superseded_at` / `superseded_by` (migration `0186_receipt_revisions`, additive) and kept as history only; every read of a receipt's lines skips it (the receipt, the lists, the last prices, the supplier-return price, the profit board, the unpriced value). A changed line is a new row with the same warehouse, shelf and printed reference; a new line goes where a draft's line would (its home, or the store warehouse of a store receiving).
3. **Stock, under the receipt's own number** (`partial: true`, status, number and dates unchanged): first the new lines come in (`RECEIPT`), then each replaced line goes out again as the new movement type `RECEIPT_REVERSAL` (sign −1), its own cost layer first (FIFO otherwise), from the shelves that hold the product, one leg per shelf (legs 1–9; the ledger's movement, sign and leg checks are widened `NOT VALID`, so the live ledger is not read again while the store works). Goods already sold can still be counted again as long as the warehouse holds what goes out.
4. **Books, on the receipt's date** (today when its month is closed): what the replaced lines were worth (their latest costing, or before the first costing their provisional value) less what their reversal took out of the layers moves between INVENTORY and COGS (`RECEIPT_RECOST/<receipt>:e<edit>`, nothing when zero). A costed receipt is then costed again in the same transaction as the next costing version (the note's total becomes the new payable, the discounts follow the lines that replaced theirs): the supplier's bill difference is booked as for any re-costing (ADR-0233), whatever the re-costing deadline. An unpriced receipt waits for the price check as before; its note total moves by the typed amounts the edit changed.
5. **History**: one `goods_receipt_revisions` row per save (append-only), the same shape as an issue's (ADR-0335): who, when, the reason, each line added, removed or changed with its quantity and price before and after. Shown under the receipt as «Засварын түүх»; prices only to cost holders.

6. **A line that only changes its place** (owner 2026-12-16, 2026-12-25: «зөвхөн байршлийг өөрчил, бусад зүйлс өөрчилж огт болохгүй»). An office receipt's line may move to another active warehouse or to a store's hall; a store receiving's lines stay in their store. When its unit, count, price and bonus stay, the new row takes the old one's amounts as stored (never price × quantity again), its marks and its costed amount; its product is not priced again, and a receipt whose lines only moved keeps who confirmed its prices, when, and its totals. Such a move is not an edit in the KPI `RECEIPT_EDITS`.

## Consequences

The receipt's quantities, stock and payable change the moment the edit is saved, under the same number. The supplier price rules and sale prices typed on a draft are not applied again for lines an edit adds; the price review covers them. A line moved to another warehouse is removed and added again (a new line goes to its product's home).

## Related

ADR-0071, ADR-0115, ADR-0233, ADR-0236, ADR-0268, ADR-0335, `docs/modules/inventory.md`.
