# ADR-0415: the warehouse lead works every warehouse, a keeper sees their own goods alone

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-28 |
| Decider | Owner (2026-12-28 «Агуулахын ахлах бүх агуулахын барааг бэлдэж батлах боломжтой байна. Мөн бусад агуулахын нярав өөрсдийн зөвхөн өөрсдийн барааг хардаг байна. Өөр агуулахын бараа огт харагддаггүй байна.»); #4, #5, #6 and #7 are Claude's defaults |
| Migration | `0260_pick_everywhere` (only adds) |
| Amends | ADR-0126 #3 (`sales.orders.manage` opened every line to a keeper), ADR-0175 and the owner's choice of 2026-12-07 (a keeper with the office's rights edited every line), ADR-0027 #7 (one more read narrowed) |

## Context

ADR-0126 #3 showed a keeper their own warehouse's lines, unless they held `sales.orders.manage`. Since
then the keepers' position took that right, `sales.boards.manage` and `sales.orders.pickLead` for other
work, so every keeper saw every warehouse. The lead, whose write scope is two warehouses, was refused
when confirming the others. No right told the two apart but `sales.boards.overview` (ADR-0388 #1).

## Decision

1. A new right `sales.orders.pickAll`: every warehouse's goods are seen, prepared, confirmed, handed
   out, reopened and edited, whatever the holder's write scope. The migration gives it to the positions
   that hold both `sales.boards.overview` and `sales.orders.pick`; ADMIN gets every code.
2. A **bound keeper** holds `sales.orders.pick`, writes only some warehouses and lacks `pickAll`. No
   other right (the office's, `pickLead`, `moveAny`) opens another warehouse to them.
3. A bound keeper reads an order's lines, parts, taken-off lines and line counts of their warehouses
   alone, on the boards, the list, the order, the batch, the transfer table, the work list and every
   pick list. An order with none of their goods is not there for them (404). Taking, confirming, handing
   out, reopening and editing another warehouse's part is 403.
4. Two exceptions show an order whole: the user entered it, or the user writes the hall its transfer
   board fills (they receive every warehouse's goods there).
5. The customer's sales document is always whole, whoever prints it: `?kind=DELIVERY_NOTE` on
   `GET /sales-orders/:id` and `/sales-orders/batch`, within the orders the user sees.
6. When a bound keeper's move or print sends an order to be prepared, their printout has their goods
   alone, so the other warehouses' pick lists are asked for through `transfer_papers` (ADR-0411): that
   warehouse's 80 mm printer, else the lead's PC.
7. A bound keeper's whole-order save keeps the lines they do not see, as they stand. The customer, the
   stage and the order's total are shown as before; the stock screens are not narrowed.

## Consequences

The staff app needs no new build: the server narrows what it asks for. A new position for a lead needs
the tick «Агуулахын ахлах: бүх агуулахын барааг харж, бэлдэж, батлах». A keeper whose scope names no
warehouse is not bound: the warehouses are chosen on the person, in «Ажилтан».
