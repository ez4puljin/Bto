# ADR-0267: «Хуучин үнийн ашиг»: the gain of selling earlier stock at the new price, traced first in first out

|           |                                                                                       |
| --------- | ------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                              |
| Date      | 2026-12-01                                                                            |
| Deciders  | Owner (2026-12-01: «Шинэчлэгдсэн үнээр хуучин байсан барааг зарахад ашиг өндөр гарч байгааг удирдлагууд харах нь чухал … Тайлангаар мөн маш тодорхой харагддаг байх»), Claude |
| Relates   | ADR-0007 (weighted average cost), ADR-0033 (costing versions), ADR-0108 (management reports) |

## Context

Stock bought cheaply sits unsold; a newer receipt of the same product comes in at a higher supplier
price; the accountant raises the selling price; the old stock is then sold at the new price. The
books cost every sale at the warehouse's weighted average (ADR-0007), which blends the old and the
new cost, so the extra profit the old stock earned is spread over later sales and nobody sees it.
Management wants to see it plainly, in a report.

## Decision

1. **A report, not the books.** `GET /api/v1/reports/price-gain?from&to&q` and
   `GET /api/v1/reports/price-gain/:productId/sales?from&to` (`reports.margins.view`), screen
   «Тайлан → Хуучин үнийн ашиг» (`/reports/price-gain`). The books stay on the weighted average
   until a separate decision changes them.
2. **First in first out over the company.** Per product, every ledger movement that brings units
   into or takes them out of the company (`WAREHOUSE_MOVEMENTS` without the transfer legs) up to the
   period's end, ordered by `(posted_at, id)`, forms in-layers and out-layers by running quantity;
   a sale (`DELIVERY_ISSUE`, `POS_SALE`) of the period takes the in-layers its running range
   overlaps. The matching is one SQL function (`matchesSql` in `price-gain.service.ts`).
3. **A layer's cost.** A goods receipt's line costs its latest costing version's `amount ÷ qty_base`
   (ADR-0033, without VAT), else the ledger's unit cost; any other inbound row (opening stock, a
   surplus, a return) its ledger unit cost. Free goods and units that came at no cost are left out
   of the gain (they still take their place in the order).
4. **The new price.** The newest priced, non-free goods receipt of the product posted at or before
   the sale. gain = quantity × (newest receipt's unit cost − the layer's unit cost). Units taken
   from that newest receipt itself, or at its price, count nothing; a sale with no earlier receipt
   counts nothing.
5. **What is shown.** Per product: what was sold out of older stock at another price, all sold,
   the weighted old and new unit costs and the gain; tiles for the gains (older stock cheaper), the
   losses (older stock dearer, after a price fall), the net and the quantity. A row opens its sales:
   the sale, the receipt the units came from and the newest receipt at the sale, each opening over
   the report.

## Consequences

- The report reads the ledger live (no materialized view): it is slower than the profit report on a
  long period with many products, and stands behind the report gate like the others.
- A sale out of negative stock (sold before its receipt) takes the next receipt's layer; units the
  receipts never covered count nothing.
- The FIFO matching is written so that a later decision to cost the books by FIFO can take the same
  layer rule.

## Related

ADR-0007, ADR-0033, ADR-0108, docs/modules/reporting.md §4–§5.
