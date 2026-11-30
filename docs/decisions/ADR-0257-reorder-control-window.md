# ADR-0257: «Захиалах барааны хяналт», the buyer's reorder window (smart ordering, phase 1)

|           |                                                                            |
| --------- | -------------------------------------------------------------------------- |
| Status    | Accepted                                                                   |
| Date      | 2026-11-30                                                                 |
| Deciders  | Owner (2026-11-30: the smart-ordering plan, phase 1), Claude               |
| Relates   | ADR-0039 (the low-stock list), ADR-0115, ADR-0118 (purchase orders, sales) |

## Context

The owner's smart-ordering plan has four phases. The buyer first needs one window kept open all
day that shows, for every product, what is on hand in every location, what is being prepared for
customers, what is free, what is already on the way from suppliers, and which products are out or
running out. The existing «Дуусаж буй бараа» list (ADR-0039) reads one warehouse at a time and knows
neither reservations nor purchase orders; the order grid (ADR-0118) reads one supplier's products at
the home warehouse only.

## Decision

1. **The page.** «Агуулах → Татан авалт → Захиалах барааны хяналт», `/procurement/reorder`, right
   `procurement.orders.read`; the api `GET /api/v1/procurement/reorder` carries the same right.
   Read-only: no edit and no order button in this phase; no costs or prices.
2. **Scope.** The locations are the ACTIVE warehouses of kind WHOLESALE and STORE: all of them
   («Бүгд байршил», the default), one of them, or the supermarket's (`storesOnly`, kind STORE). The
   other filters: status, the main supplier, the category (and below), a search by name or code.
3. **The figures, base units, summed over the scope:**
   - «Бэлэн»: `warehouse_stock.on_hand`, lots summed;
   - «Бэлдэж буй»: `warehouse_stock.reserved` (submitted sales orders being picked);
   - «Чөлөөт»: sellable on hand − reserved per location, never below 0 there, then summed;
   - «Замд яваа»: the lines of open purchase orders — order suppliers in PREPARING, SENT, SHIPPING or
     IN_TRANSIT, orders not archived — at the ordered `qty_base`, or the shipped quantity × its
     factor once the supplier is SHIPPING or IN_TRANSIT and it is typed; it counts at the product's
     home warehouse (`product_locations.is_home`); a product without a home counts it only in the
     window over every location;
   - «Доод хэмжээ»: Σ `product_locations.min_qty` set in the scope (none set: «—»);
   - «Сарын дундаж борлуулалт»: the last three full calendar months (Asia/Ulaanbaatar) of inventory's
     outflow (`StockQueryService.outflowWithTransfersOf`, the same as `outflowOf` with the transfers
     to each store apart): wholesale deliveries less credit-note returns plus transfers to a
     supermarket, and the tills' sales less their returns; Σ ÷ 3. Over several locations a
     transfer whose source and destination are both in the scope is taken out: the store's till
     sale counts those goods (one location alone keeps its own outflow, transfers included);
   - «Хүрэх хоног»: available ÷ (the window's sales ÷ its days), one decimal rounded down; «—»
     without sales.
4. **Status, over the chosen scope.** «Дууссан» when available ≤ 0 and the product sold in the
   window or has a minimum (the scope's summed minimum above 0); else «Дуусаж буй» when available + on the way is below the minimum, or
   the days of cover are below `REORDER_ATTENTION_DAYS` = **12** (the owner's numbers: delivery
   about 5 days + 7 days of safety stock; one named constant in
   `apps/api/src/modules/procurement/services/reorder-control.service.ts`); else «Хэвийн». A product
   appears in a scope only when it has something there: a location row, stock, sales or goods on
   the way.
5. **Order and paging.** «Дууссан» first, then «Дуусаж буй» by days of cover ascending (none last),
   then by name (the catalog's order; a search ranks first); pages of 100 by an offset cursor; the
   answer carries the count of each status under the other filters. The default status is
   «Анхаарах бараа» (out and running low together).
6. **Breakdown.** With several locations in the scope each row carries one line per location where
   the product has anything, with the same figures and status for that location; the page opens
   them under the row on a click.
7. **Live.** The page fetches its loaded pages again every 15 seconds while the tab is visible,
   keeps the rows on screen while loading, and shows «Шинэчлэгдсэн: HH:mm:ss».
8. **How it is read.** Each module's data is read through its own public services in a few
   set-based statements whatever the product count (the catalog's index, inventory's balances,
   levels and outflow in slices of 5,000 ids, procurement's own open order lines); the window is put
   together, sorted and paged in memory, as the order grid's facets are. The past months' sales are
   kept five minutes in the process per window. About 0.4–0.8 s for 12,800 products on the
   development PC.

## Follow-ups (named, not built)

- **Phase 2:** per row «Захиалах» (into a purchase order), «Энэ удаа захиалахгүй» and «Огт
  захиалахгүй».
- **Phase 3:** lead time and safety days per supplier, replacing the one constant of 12 days.
- **Phase 4:** suggested quantities and the orders made from them.

## Consequences

The buyer sees every location's position on one page without opening the order grid; nothing is
written. Every open browser tab asks the api once per 15 seconds, each request reading every active
product's balances and levels: acceptable for a few buyers; a cache or a narrower query is the
remedy if many keep it open.
