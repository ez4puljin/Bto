# ADR-0308: Purchase orders: a list of orderers with handover, truck trips loaded by urgency, live stock and one suggested quantity

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-09 |
| Deciders | Owner (2026-12-09 02:33 UB, «захиалга хийдэг ажилтан тохиргоонд нь нэмж оруулдаг байна … ажлаас гарахад өөр ажилтан … бүх нийлүүлэгчийн захиалагч болох», items 1–5 of the same message), Claude (a project thread) |
| Amends | ADR-0115 (orderers), ADR-0121/ADR-0122 (loads), ADR-0259 (truck in «Хүргэх огноо, цаг»), ADR-0257/ADR-0258 (figures reused on the order page) |

## Context

The orderer picker offered every holder of `procurement.orders.edit`, so dozens of keepers. When an orderer leaves, each supplier had to be reassigned by hand. The delivery dialog listed every truck of the company, though a supplier can only ride on a truck named on the order. One truck could stand on an order once, while in practice it goes Ulaanbaatar → Mörön, unloads and goes back for the rest, carrying the most urgent goods first. The order grid showed on hand rather than what is free, nothing of the supermarket's stock, four sales columns without a conclusion, and five columns for one quantity.

## Decision

1. **«Захиалагчид».** A new table `procurement_buyers` (user id, who added, when) lists the people who order from suppliers. Managers keep it in a dialog on the order list (`GET/PUT/DELETE /procurement/buyers[/:userId]`). `orderer-candidates` answers only listed holders of the edit right; while the list is empty, every holder (as before); `?all=true` every holder (to add someone). A person cannot leave the list while they are a supplier's orderer (`PO_BUYER_HAS_SUPPLIERS`, 409). **«Шилжүүлэх»** (`POST /procurement/buyers/handover {fromUserId, toUserId}`, idempotent) moves every supplier of one person to another in one transaction: rows locked, one `supplier_orderer_history` row and one audit `UPDATE supplier_orderers` (with `handoverFrom`) per supplier, the new person added to the list and the old one removed.
2. **Trips.** `purchase_order_loads.trip` (smallint 1–20, default 1); the unique key is now (order, truck, trip). Adding a truck already on the order makes its next trip. Each load answers its own weight `kg` and `unweighted` count from what rides on it. The delivery dialog lists only the order's loads (truck and trip) and `PUT …/truck` takes `loadId`; without it the truck's first trip is used. The truck's day plan (`truck-plan`) takes `loadId` too.
3. **Urgency.** `ReorderControlService.urgencyOf` gives each product `OUT` / `LOW` / null from its company-wide available stock, daily sales and the supplier's attention days (ADR-0257/ADR-0266 rules, on available stock only). `load-lines?sort=URGENCY` puts OUT first, then LOW by days left, and every line carries `urgency`. The loading dialog sorts that way by default and «Яаралтайг санал болгох» fills the urgent lines into the trip up to the truck's remaining kg.
4. **Live stock.** The grid's row carries `stock {available, hall}`: available in the home warehouse, plus available in the ACTIVE warehouses of kind STORE («Заал»). `GET /purchase-orders/live-stock?productIds=` (up to 500) answers the same for the rows on screen; the page reads it every 15 s.
5. **One suggestion.** The row carries `months` (twelve months of outflow) and `suggestion` (the reorder window's suggestion, ADR-0258: daily sales, available, on the way, days left, target days, quantity and unit). The four sales columns become «Санал болгох»: the number opens a dialog with the four figures, a bar chart of the twelve months and how the number was reached, and «Захиалгад оруулах» puts it into the cell.
6. **One order cell.** «Хайрцаг/ш», «Нэгж жин», «Нэгж», «Захиалах», «Ширхэг», «кг» become one «Захиалах» column: the quantity and unit, with «= N ш · X кг» under it (before typing, the box size and the weight per piece).

Migration `0169_po_buyers_and_trips`, additive only while the store is open (ADR-0298): a new table, a new column with a default, the unique key replaced by a wider one.

## Consequences

- With an empty list nothing changes for the staff; the list starts to filter once a manager adds the first person.
- A truck can stand on an order up to 20 times; each trip is a separate load card with its own kg against the truck's capacity.
- The suggestion is the same number as in «Захиалах барааны хяналт», so the two screens never disagree.

## Related

ADR-0115, ADR-0121, ADR-0122, ADR-0257, ADR-0258, ADR-0259, ADR-0266, ADR-0298, `docs/modules/procurement.md`.
