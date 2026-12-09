# ADR-0313: An order's sales document is printed again from its prepared quantities, by its own right

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-09 |
| Deciders | Owner (2026-12-09 «Захиалгыг одоогийн бэлтгэсэн тоогоор баримт нөхөж хэвлэх боломжтой болго. Нөхөж хэвлэх эрх тусдаа байна. Одоо зөвхөн админ дээр эрх өгч дурын захиалгын борлуулалтын баримтыг нөхөж хэвлэх боломжтой болго»), Claude (a project thread) |
| Amends | ADR-0056 #7 (the delivery note prints the ordered parts) |

## Context

A stage's «Баримт хэвлэх» prints the delivery note when a card enters it, and the order panel's «Падаан» prints it at any time, both from the ordered parts and the order's total. An order that never passed a printing stage (20261207_0054 on 2026-12-09) had no document, and the panel's note does not say what was actually prepared: the picked counts may be lower or higher than ordered (owner 2026-12-08), and the sale bills the picked counts.

## Decision

1. A new right `sales.orders.reprint`. Only ADMIN holds it (the catalog's default); a position gets it by a tick. It is the whole authorisation: its holder prints any order, on a board or off it, whatever the stages' VIEW rights and a keeper's warehouses.
2. `POST /sales-orders/:id/reprint` (200, no `Idempotency-Key`: it creates no document) answers the order in the detail's shape with every line at its prepared quantity (`qty_picked`; `qty_delivered` for a line that has none) in base units, priced as the sale's invoice prices a delivered quantity (`invoicePartsFor`: the frozen parts packs first, the rest per base unit, discounts following the quantity). A line nothing was prepared for is left out; the header's subtotal, discount and total are the sums of the lines kept (`reprintOf`).
3. It changes nothing: no sale, no stock or ledger entry, no invoice, no VAT receipt, and the order's own lines and totals stay as they are. Each call writes one audit row (`REPRINT` on `sales_orders`: number, status, lines, total).
4. An order with no prepared quantity at all answers 409 `REPRINT_NOTHING_PREPARED`.
5. The order panel shows «Баримт нөхөж хэвлэх» to the holder; it opens the delivery note's print page with `?reprint=1`, which asks the route once, prints with the pipeline's delivery note template (lines in pieces, owner 2026-12-08) and adds «Нөхөж хэвлэсэн» to the heading.

## Consequences

- For a sold order the document equals its invoice's lines; for an order still being prepared it shows only the warehouses that confirmed their counts, so it can be lower than the final sale.
- No migration. The staff app has no such button.

## Related

ADR-0056, ADR-0058, ADR-0060 #3, ADR-0143, docs/modules/sales.md.
