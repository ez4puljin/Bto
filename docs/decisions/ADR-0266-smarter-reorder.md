# ADR-0266: A smarter reorder window: days in stock, trend and season, learned cycle and safety, what is on the way, the money and suppliers missing

|           |                                                                                       |
| --------- | ------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                              |
| Date      | 2026-11-30                                                                            |
| Deciders  | Owner (2026-11-30: «Анзаарсан сул талыг бүгдийн засаж, ухаалаг системийг улам ухаалаг болго», after the whiteboard of the window's flow and its nine gaps), Claude |
| Relates   | ADR-0257, ADR-0258, ADR-0259, ADR-0260 (the reorder window and its phases); supersedes their constants where named below |

## Context

The whiteboard of «Захиалах барааны хяналт» named nine gaps: an ordered product stayed «Дуусаж
буй»; the sales window was three full calendar months, so this month's sales and new products were
ignored; days out of stock lowered the average; a maximum overrode the sales; no seasonality; the
cycle (15) and safety (7) days were constants for every supplier; the lead was counted from
«Илгээсэн» with at least one day; the suggestion knew neither the plan nor money and there was no
minimum order; products without a main supplier could be neither ordered nor alerted.

## Decision

1. **A rolling window.** Sales are the last `REORDER_SALES_DAYS` = 90 business days ending
   yesterday (Asia/Ulaanbaatar), not three calendar months.
2. **Days in stock.** Inventory's `stockedDays` counts, per product over every location asked, the
   days whose closing balance was above 0 plus the days with a sale while it was not. The daily rate
   is sales ÷ max(days in stock, `REORDER_MIN_STOCKED_DAYS` = 14): a product out for a month is not
   averaged down, a new product is not divided by 90.
3. **Trend.** The last `REORDER_RECENT_DAYS` = 28 days' rate (with at least 7 days in stock) against
   the whole window's, weighted by `REORDER_RECENT_WEIGHT` = 0.5: trend = 1 + 0.5 × (recent ÷ whole −
   1).
4. **Season.** The same 90 days a year ago and the 30 days that followed them: with at least
   `REORDER_SEASON_MIN_SALES` = 10 base units sold then, season = the next-30-days rate ÷ that
   window's rate. Trend and season are each kept within 0.5 … 3 and their product is the factor; the monthly sales, days of cover
   and suggestion use the factored rate (`rate` on each row: `days`, `stockedDays`, `trend`,
   `season`, `factor`).
5. **What is on the way.** «Дуусаж буй» is decided on available + on the way (the minimum and the
   cover): an ordered product no longer stays «Дуусаж буй». `daysWithIncoming` is shown beside the
   days of cover. «Дууссан бараа» leaves out products with anything on the way.
6. **Learned per supplier.** `SupplierLeadTimesService` learns, besides the lead:
   - the lead from the line's `created_at` (opened on an order, «Бэлдэж») to «Ирсэн», at least
     `MIN_LEAD_DAYS` = 0.5, the median of the last 5 deliveries rounded up to one decimal;
   - the cycle: the median of the gaps between its last 6 orders, rounded up, within 3 … 45 days
     (at least 2 gaps; else 15);
   - the safety: with at least 3 deliveries, the slowest beyond the median rounded up + 3, within
     3 … 14 (else 7).
   «Дуусаж буй» is cover < lead + safety; the suggestion's target days are lead + cycle + safety.
7. **Sales before the maximum.** The suggestion's target is the sales over the target days, never
   below the minimum; a maximum caps only a product without sales. A sales target above the maximum
   is kept and flagged `overMax` («Дээд хэмжээнээс их»).
8. **Money.** `supplier_order_rules` (migration `0137_supplier_order_rules`): one row per supplier
   with `min_order_amount`, typed by a manager in «Худалдан авалтын төлөвлөгөө»'s «Доод захиалга»
   (`PUT /procurement/plans/suppliers/:supplierId/min-order`, null or 0 removes it; audited). For
   price readers «Саналыг захиалгад нэмэх» answers each item's `unitPrice` (the last base price × the
   unit's factor) and `money` {this month's plan, what is left of it, the minimum order}; the dialog
   shows the chosen lines' value, the shortfall below the minimum and what is left of, or over, the
   plan.
9. **Products without a supplier.** A new alert line «Нийлүүлэгчгүй бараа» (`NO_SUPPLIER`): products
   «Дууссан» or «Дуусаж буй», not held and without a main supplier; it filters the window like the
   other product lines.

## Consequences

- The window's figures move for every product at once; the owner checks a few known products.
- The OVERSTOCK alert and SURGE's usual week use the factored rate.
- The constants of ADR-0257 … ADR-0259 (15 cycle, 7 safety, 5 lead, three months) remain only as
  defaults for a supplier or product without history.

## Related

ADR-0257, ADR-0258, ADR-0259, ADR-0260; `docs/modules/procurement.md` §3, §5;
`docs/modules/inventory.md` (`stockedDays`).
