# ADR-0314: «Хөдөлгөөний засвар» — a transfer order's moved quantities are corrected by transfers of their own

| | |
|---|---|
| Status | Accepted; #3, #4 and #8 amended by ADR-0432 (the document is edited in place) |
| Date | 2026-12-09 |
| Deciders | Owner (2026-12-09 «Буруу хийгдсэн нь илэрсэн бол Хөдөлгөөний засварын цонх гэж ороод хөдөлгөөний баримтын дугаараар дуудаж хөдөлгөөн хийсэн тоог нэмэх эсвэл хасаж засвар хийгээд тайлбар бичээд гүйлгээ хийх … агуулахаас 10ш хөдөлгөөн, түүний доор заалнаас - агуулах 5ш хөдөлгөөн орж ирсэн харагддаг байх … зөвхөн Хөдөлгөөний самбараас хайдаг байх»), Claude (a project thread) |
| Related | ADR-0125, ADR-0126 (transfer pipelines), ADR-0035 (transfers), ADR-0063 #5 (a shortfall is adjusted in), ADR-0309 (conversions), ADR-0298 (additive migrations) |

## Context

Goods reach the supermarket's halls through the boards' TRANSFER pipelines (ADR-0125, ADR-0126): the card's move into the TRANSFER stage posts one received push (`TR-`) per source warehouse with the keeper's prepared counts. When a keeper prepared a wrong count and the mistake is found after the move, nothing could put it right except a hand-made transfer or adjustment with no link to the order. A posted document is immutable; corrections are documents of their own.

The owner also asked that boards be of two kinds, sales and transfer, and that the correction search only the transfer ones. Pipelines already carry that kind (`sales_pipelines.kind`, ADR-0126 #1), chosen in the pipeline sheet; nothing is added for it.

## Decision

1. **The window** «Агуулах → Хөдөлгөөний засвар» (`/inventory/transfer-corrections`, right `sales.transfers.correct`: the accountant by default, the admin always; any position may be given it). A document number calls the order: the order's own number, the number of one of its transfers, or of an earlier correction's transfer. Only a DELIVERED order of a TRANSFER pipeline is found.
2. **What is shown.** Each of the order's pushes (one per source warehouse) with its products in base units: what the push moved, what it holds now (moved plus every correction since), and a field for the right quantity. A note saying why is required.
3. **The posting** («Гүйлгээ хийх», idempotent). The original push is never changed. Per original push:
   - what was moved too much goes back as a received push of its own, the store's SALESFLOOR to the source warehouse (its fixed shelf, else RECEIVING);
   - what was moved too little follows as another push, from the shelf the order's goods were picked from (else the fixed shelf, else RECEIVING) to the store's SALESFLOOR;
   - both are noted `<original TR> · <order number> · <the note>`, so the stock books show the original movement and the correcting one under it.
   The ledger legs are an ordinary transfer's (ADR-0035 #4): the cost travels with the goods (FIFO from where they leave), and the books see no gain or loss.
4. **A shortage never refuses and never goes below zero.** What the bin the goods leave lacks is adjusted in first as a SURPLUS (noted `TR <original>`), as a till's shortfall (ADR-0063 #5) and the picking (owner 2026-12-08) do; where the push left the warehouse's free stock below zero, that much is adjusted in too.
5. **A posted conversion blocks lowering.** A good a POSTED conversion of the order already turned into other products (ADR-0309) cannot be lowered (`TRANSFER_CORRECTION_CONVERTED`): the products it became would stay on the floor with nothing behind them. It can still be raised. Sales asks through the hook `DELIVERED_GOODS_USE`, bound by pos.
6. **The order follows.** The order lines' `qty_delivered` take the difference (a rise on the product's first line of that warehouse, a fall from its last lines), so the order panel and a conversion not yet posted use the corrected quantity.
7. **Several corrections** are allowed; each works from the quantity the last one left. The request carries the quantity the window showed and is refused when it changed meanwhile (`TRANSFER_CORRECTION_STALE`).
8. **The record.** `sales_transfer_corrections` (order, original transfer, the return and the extra transfer, note, who, when) and `sales_transfer_correction_lines` (product, quantity before and after), written once (UPDATE, DELETE and TRUNCATE revoked from `app`; migration `0177_sales_transfer_corrections`, additive). The same migration widens the CHECK `sales_order_lines_picked`: a line's delivered quantity may pass its picked one, which a raise needs. The window lists an order's corrections and the latest corrections of all orders; audit action `CORRECT_TRANSFER` on the order.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Changing the original transfer's lines and ledger | A posted document is immutable; the owner asked to see the original movement and the correction under it. |
| A new stock document type | A real `TR` keeps every rule (legs, costs, books, reports) with no special case; the link lives in the correction's own tables. |
| Refusing when the floor lacks the goods to send back | The system already treats a shortfall as goods the books did not know (tills, picking); a refusal would send people to a hand adjustment first. |
| A separate board type on `sales_boards` | Pipelines already have the kind, and a board group may hold both kinds. |

## Consequences

- `docs/modules/sales.md`, `docs/modules/inventory.md` (`pushesNoted`, `findByNumber`), `docs/STATUS.md`, the guide article «Хөдөлгөөний засвар», a news entry.
- The integration suite `sales-transfer-corrections` covers the search, both directions, the untouched original, the second correction, the shortage and the conversion block.
- The transfer request flow of ADR-0116 (the store counts by scan) is not corrected here; it has its own count.
