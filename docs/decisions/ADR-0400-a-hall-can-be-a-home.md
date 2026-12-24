# ADR-0400: A store hall can be a product's home

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-25 |
| Amends | ADR-0033 #2, ADR-0051 #1, ADR-0099 #1 (a home was a WHOLESALE warehouse only), ADR-0173 #1 (nothing ticked counted every warehouse) |

## Context

3,795 products had the warehouse «Зааланд ирдэг» as their home, a place that does not exist: their goods are brought straight to the main hall. Every office receipt of them therefore entered stock where nobody works, while the tills sold them below zero in the hall. The owner had the received lines moved to «Үндсэн заал» (ADR-0336 #6) and then: «Зааланд ирдэг барааны үндсэн байршлыг Үндсэн заал болго».

## Decision

1. **A home is a WHOLESALE warehouse or a STORE hall.** TRANSIT and vehicles stay refused (`WAREHOUSE_KIND_NOT_ALLOWED`). The product page, the bulk «Харьяа агуулах солих», the registration on the web and in the staff app, the product import and a home-less receipt line offer both.
2. **An office receipt goes to the home as before**, so for these products straight into the hall. They may still not be brought into a wholesale warehouse (`PRODUCT_NOT_IN_WAREHOUSE`).
3. **Nothing asks a warehouse for goods that live in the same hall.** The hall's automatic orders (minimum, sold out) pass them over; an order on that hall's transfer pipeline and a transfer request are refused with `HALL_OWN_PRODUCT`.
4. **The apps do not start selling the hall's stock** (Claude's choice). With no warehouse ticked in «Апп», an app counts every warehouse but the halls; ticking a hall opens its goods.
5. **A home that leaves a hall keeps the hall's row while goods remain there**, as a wholesale home's does. In the purchase order grid a hall-homed product's stock shows under «Заал», not under the warehouse.

## Consequences

No migration. An office receipt and a seller's receiving of the same delivery now both land in the hall, so a delivery entered twice shows there as double stock. An office order of such a product takes it from the hall. Tests: `hall-home.int-spec.ts`.

## Related

ADR-0033, ADR-0099, ADR-0173, ADR-0309, ADR-0330, ADR-0336.
