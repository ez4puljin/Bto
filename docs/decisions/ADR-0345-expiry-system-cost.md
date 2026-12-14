# ADR-0345: Expiry markdowns take the product's system cost, no receipt is chosen

| | |
|---|---|
| Status | Superseded by ADR-0356 |
| Date | 2026-12-12 |
| Decider | Owner (2026-12-12, «Өртгийг шууд систем дээрхи суурь үнээр тооцдог байна. Орлого огт сонгодоггүй байна. Оронд нь өртөг нь систем үнэ нь харагддаг тооцогддог байна.») |
| Supersedes | ADR-0245 #1 (an unmatched acquisition is unavailable) and #2 (a cost manager selects a receipt line), for new records |

## Context

ADR-0245 made the operator link a posted, costed receipt line and a quantity to an expiry record
before a markdown could be published, so that the staff loss («алданги») is counted from that
batch's own cost. In use nobody knows which receipt an expiring batch came from, and the step
stopped every markdown. The owner wants no receipt to be chosen: the cost is the product's cost as
Bto already holds it, shown in the record and used for the discount and the loss.

## Decision

1. **The system cost.** `ReceiptsService.expirySystemCost(productId)`: the value of the product's
   stock on hand ÷ that quantity over the warehouses that hold some (each balance's
   `warehouse_stock.avg_cost` is its open FIFO layers' value ÷ quantity, ADR-0268), VAT excluded,
   4 decimals. With nothing on hand anywhere, the average of the most recently moved balance that
   has one; null when the product never had a cost (then publication is refused,
   `productId/cost`). It is the figure the stock value and the reports already read.
2. **Commerce detail** returns `costBasis` (`SYSTEM`, or `RECEIPT` for a record linked to a receipt
   line before this decision) and `systemUnitCost`. The web shows «Системийн өртөг (1 ш,
   НӨАТ-гүй)» in whole tugrik and no longer offers the receipt selector or «Орлоготой холбох».
3. **Publication without a source** freezes the cost on the markdown for its own approved quantity:
   `receipt_line_id` NULL, `costing_version` 1, `receipt_qty_base` = the quantity budget,
   `accounting_amount` = round(system cost × budget, 2). The loss formula of ADR-0245 #7 is
   unchanged (`accounting_amount × sold ÷ receipt_qty_base − VAT-exclusive revenue`), so a sale
   and its return follow the frozen cost; a later cost change never rewrites it. Each markdown
   card shows its frozen unit cost. The quantity bound is the observed count (floor + warehouse).
   No drift token is pinned for the system cost: it moves with every receipt and sale, and the
   operator sees the frozen figure on the published card.
4. **Records linked before this decision** keep their receipt line: every later revision of such a
   record is checked exactly as ADR-0245 (`expectedCostingVersion`, `receiptLineId` are now
   optional in the request and required only there). `PUT /expiry/items/:id/source` stays for
   them and for the integration harness; no screen calls it.
5. **Migration `0195_expiry_system_cost`** (additive): `expiry_markdowns.receipt_line_id` loses NOT
   NULL; `expiry_markdown_guard`, `expiry_balance_guard` and `expiry_allocation_consistency` are
   replaced so that a record without a source is bounded by its observed count and a source-less
   markdown must carry `receipt_qty_base = qty_budget` and `costing_version = 1`. A record with a
   source is checked as before.

## Consequences

The loss is counted from the product's average cost, not the expiring batch's own purchase price;
under FIFO the oldest units are usually cheaper than the average, so the loss can read slightly
higher than the batch's true one. The owner accepted the simpler figure. The receipt evidence
chips remain only on records linked before.

## Related

ADR-0245, ADR-0268, ADR-0338, `docs/modules/expiry.md`.
