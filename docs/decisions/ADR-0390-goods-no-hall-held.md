# ADR-0390: «Заалд гараагүй» — goods in the warehouse that no hall ever held

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-23 |
| Decider | Owner (2026-12-23 01:28 UB: «орлого авсан ч заал руу хөдөлгөөн хийгдээгүй байгаа барааны мэдээлэл хэрхэн харагдаж байгаа вэ?»; 01:47 «хий» on the proposal: a choice on «Тасарсан бараа», a way to leave wholesale-only goods out, the warehouse «Зааланд ирдэг» left out) |
| Builds on | ADR-0334 (the outages report), ADR-0337 #6 (its order button), ADR-0309 (a hall's order settings), ADR-0330 (never ordered twice), ADR-0298 (additive migrations) |

## Context

«Тасарсан бараа» lists only what a hall held and ran out of, and the automatic orders ask only for goods with a minimum in the hall or sold there. New goods received into a warehouse and never sent to a hall showed nowhere on the web.

## Decision

1. **What is on the list.** An active product with stock in its home warehouse and not one ledger movement at any STORE warehouse. A product one hall held is not «гараагүй» for another: the halls sell different goods, and a list per hall would hold every drink for the main hall.
2. **Received goods by default.** Only products a goods receipt brought (documents whose rows sum above zero, so a cancelled one does not count); a switch adds the opening stock. The days run from the first such receipt; the last one is shown beside it.
3. **Order.** Ticked rows go to the hall the person picks, by the existing `POST /pos/stock-outs/orders`, with quantities typed on the rows. They start from a hall's own maximum (else twice its minimum), else one box, else 1, never above what is free. A product already on a hall's open order, without a price, or with nothing free is not orderable.
4. **Left out by hand.** «Заалд гаргахгүй» (`POST /pos/stock-outs/hall-skips`, `pos.stockouts.order`, audited) takes a product off the list for everyone; «Заалд гаргахгүй бараа» shows those and puts them back. It changes nothing else: the product can still be ordered to a hall.
5. **A whole warehouse left out.** `pos_hall_skips` may name a home warehouse instead. The migration sets it for «Зааланд ирдэг», whose goods physically lie at the hall; the page names it. There is no screen for it.
6. Migration `0241_hall_skips` (additive): the table `pos_hall_skips` and that one row.

## Consequences

- The ledger starts at the go-live reset of 2026-12-07: a product a hall held before it, with none left that day, counts as never held.
- Stock lying in a warehouse that is not the product's home is not listed; an order is taken from the home only.
- When «Зааланд ирдэг» is emptied and closed, its row has no effect.
