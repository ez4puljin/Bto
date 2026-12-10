# ADR-0316: An order is reserved whole, whatever the stock; the system never lowers a count by itself

|           |                                                                                       |
| --------- | ------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                              |
| Date      | 2026-12-10                                                                            |
| Deciders  | Owner (2026-12-10: «систем огт захиалгасан нөөц болон бэлтгэсэн тоог өөрчилдөггүй байх ёстой. Үлдэгдэлгүй байсан ч нөөц хасагддаг, нөөц илүү бэлтгэж болдог байх. Эцсийн борлуулалт үргэлж бэлтгэсэн тоогоор …»; on the card: «Тийм, үргэлж бүтэн нөөцөл») |
| Relates   | ADR-0055 (reservations and backorders; its #3 «never reserves more than is free» is superseded), ADR-0056 (picking), ADR-0060 #3 (the sale bills the picked quantity), PR 188, PR 194 (a pick goes through without stock), PR 227 (the delivery note at prepared quantities), PR 235 |

## Context

The books Bto opened with on 2026-12-07 are not yet trusted line by line, and goods are often
ordered before their receipt is entered. Under ADR-0055 a confirmation reserved only what was
free and wrote the rest as a backorder that nothing reserved again. Every pick screen then
prefilled «Бэлтгэсэн» with the reserved count. On live, order 20261207_0044 was confirmed 31
minutes before its goods' receipt was posted: five lines were reserved 0 (one 270 of 300), the
keeper confirmed the prefilled counts with the shelf full, and the sale and the receivable went out
1,490,700₮ short. Of the 269 orders sold between 2026-12-07 and 2026-12-09, 50 lines on 30 orders
were confirmed at exactly the reserved count below the ordered one (6,057,890₮ at the frozen
prices; 16 invoices). The stock decided what was sold, and the stock was wrong.

## Decision

1. **The system never lowers a quantity by itself.** The ordered quantity stays as ordered
   (PR 188), the reservation is the whole ordered quantity (#2) and the prepared count is what the
   keeper confirms: every pick screen (the order panel, the batch dialog, the phone's part and
   batch) prefills the ordered quantity and an uncounted line confirms at it (PR 235).
2. **A confirmation reserves every line whole**, whatever the stock: `ReservationService` adds the
   line's whole `qty_base` to `warehouse_stock.reserved` and to its ACTIVE `stock_reservations`
   row, creating a zero `warehouse_stock` row for a product never received in that warehouse.
   `reserved` may stand above `sellable_on_hand` (no CHECK ties them, since delivery 1); what is
   free is `max(0, sellable − reserved)` as before. Goods that arrive later are therefore already
   promised to the orders that wait for them.
3. **The line keeps saying what the stock covered.** `sales_order_lines.qty_approved` and
   `qty_backordered` stay as the split of the moment of the confirmation (covered by free stock /
   lacking), computed in line order exactly as before. They are information: «Дарагдсан» of the
   stock problems (ADR-0230), the store's notice of the lines that wait for goods (ADR-0079 #8),
   the Excel export. Nothing prefills, prints or picks from them any more: the order panel's «to
   pick» count, the pick list and the phone show the ordered quantity.
4. **Picking and selling are unchanged**: any count from 0 up, more than ordered included; what
   the shelf lacks is adjusted in as SURPLUS before the pick posts (PR 194); the sale, the invoice,
   the e-Barimt receipt and the delivery note use the prepared quantity (ADR-0060 #3, PR 227).
5. No migration. Orders confirmed before this decision keep their smaller reservations until they
   are edited, reopened or picked; their pick screens prefill the ordered quantity all the same.

## Consequences

- An order for goods not in the books holds them from the moment they are received; the apps show
  such a product as finished to everyone else until then. This is what the owner chose.
- The integrity rule «`reserve()` never oversells under concurrency» becomes «the covered split is
  never given twice, and the cache equals the ACTIVE rows» (`sales-races`, `sales-rep-races`,
  `sales-picking` integrity suites).
- The reserved total of a warehouse can exceed its stock; the nightly reconciliation still compares
  the cache with the ACTIVE rows only.
- The invoices under-booked before this decision are not corrected by it: each needs the owner's
  word (list: the project's `order-check/hasalt-jagsaalt-2026-12-09.xlsx`).

## Related

ADR-0055, ADR-0056, ADR-0060, ADR-0230, docs/architecture.md §5.3, docs/modules/inventory.md.
