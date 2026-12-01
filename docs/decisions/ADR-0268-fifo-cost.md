# ADR-0268: The books cost stock first in first out (FIFO), not at the moving average

|           |                                                                                       |
| --------- | ------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                              |
| Date      | 2026-12-01                                                                            |
| Deciders  | Owner (2026-12-01: FIFO for the books «зөвшөөрч байна», Erkhet's method «хамаагүй»; the changeover «Орлого бүрээр сэргээх»), Claude |
| Supersedes | ADR-0007's cost rules (moving average); ADR-0033's coverage rule (how a costing moves the average) |
| Relates   | ADR-0267 (the price-gain report, the same layer rule), ADR-0035 #4 (TRANSIT), ADR-0097, ADR-0233 |

## Context

Old stock bought cheaply is sold after a dearer receipt; at the moving average its cost blends
into the new price and the extra profit is spread over later sales. The owner wants the books to
show each sale's real cost: first in, first out.

## Decision

1. **Cost layers.** `stock_cost_layers` (migration 0138, hand-written, written only by
   `StockPostingService`): per warehouse balance (warehouse, product, lot), one row per inbound
   piece with `received_at`, its source document line, `unit_cost`, `qty_in` and `qty_left`. The
   open layers hold exactly the ledger's quantity; the reconciliation checks it (level `LAYERS`).
2. **Outbound.** Every movement that takes units out of a warehouse (sale, delivery, issue,
   negative adjustment or count, transfer out, return to a supplier) takes the oldest open layers
   first (`takeFifo`, `@tugeel/shared/inventory`) and its ledger row carries what it took ÷ its
   quantity (4 decimals). A transfer's leg out of TRANSIT takes its own line's layers first and
   keeps ADR-0035 #4's cost. Stock no layer covers (only after a drift) leaves at the average.
3. **Inbound.** A receipt lays a layer at its posting cost (the average until it is costed, as
   ADR-0033); a positive adjustment or count at its cost; a movement whose paired outbound leg of
   the same line took pieces (a transfer's legs) lays those pieces down again with their own costs
   and times, so a transfer moves the layers, not a blend.
4. **Bin moves** inside a warehouse (put-away, bin to bin, picking, dispatch) touch no layer and move
   at the warehouse's average.
5. **The average** (`warehouse_stock.avg_cost`) stays as the open layers' value ÷ the quantity on
   hand: the stock's value, the reports and the books' INVENTORY read it as before.
6. **A receipt's costing** (ADR-0033) puts the line's new unit cost on what is left of the line's own
   layers in its warehouse: absorbed = Σ left × (new − old cost); the rest of the price difference
   (what already left, or moved on by a transfer) is the variance, the cost of goods, as before.
7. **The changeover** (migration 0138): each balance's stock is taken to be what its newest inbound
   rows brought (the layers FIFO would leave), a receipt line at its latest costing; what no inbound
   row covers stays one OPENING layer at the old average. The stock's value per warehouse before and
   after is kept in `stock_fifo_changeover`; the api's start books the difference once
   (`bookFifoChangeover`, source key `BTO/STOCK/FIFO:1:0`, kind `COST_CHANGE` → INVENTORY against
   COGS). Posted ledger rows are never touched.

## Consequences

- A sale of older cheaper stock shows its real, lower cost and the higher profit in the books and in
  every profit report; the price-gain report (ADR-0267) stays as the plain view of that difference.
- Integration tests that asserted averages after an outbound movement now assert FIFO costs.
- `pnpm inventory:rebuild-balances` rebuilds quantities only; a LAYERS drift needs its cause found.

## Related

ADR-0007, ADR-0033, ADR-0035, ADR-0097, ADR-0233, ADR-0267, docs/modules/inventory.md.
