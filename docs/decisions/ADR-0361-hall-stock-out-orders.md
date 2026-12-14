# ADR-0361: A hall orders, by itself, what its tills sold and ran out of

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-15 |
| Decider | Owner (2026-12-14 20:04 UB: «Зааланд зарагдаж байсан мөртлөө дууссан буюу үлдэгдэл 0 болсон барааны захиалга автомаар үүсэж байгаа юу?»; 20:13 on the plan «Бүх шатыг шууд хийж дуусга», taking its proposed settings) |
| Builds on | ADR-0330 (orders from minimums, never twice), ADR-0309 (the hall's order settings), ADR-0337 (the outages report and its manual order), ADR-0298 (additive migrations) |

## Context

ADR-0330 orders a hall's products only where a minimum is set there. A product that sells in a hall but has no minimum is ordered only by hand, from «Тасарсан бараа» (ADR-0337 #6). The owner wants a product that was selling in a hall and ran out to be ordered by itself too.

## Decision

1. **Per hall, off by default.** `pos_conversion_locations.auto_stock_out` (false) and `stock_out_days` (30, 1–365), set in «Супермаркет → Хөрвүүлэлт → Тохиргоо» beside «Доод үлдэгдлээр автомат захиалах».
2. **«Was selling».** A till sale in that hall within the last `stock_out_days` days: a ledger row `doc_type = 'POS'`, out (`qty_base < 0`), in the hall's warehouse.
3. **«Ran out».** Nothing available (sellable − reserved ≤ 0) in the hall now.
4. **Only without a minimum.** A product with a minimum above 0 in the hall belongs to ADR-0330 whether its switch is on or not; the stock-outs leave it alone.
5. **When.** The same hourly check `pos.hallMin` (09:05–21:05 Ulaanbaatar time) and «Одоо шалгах»; a hall runs when either switch is on, the minimums first. Each step fails on its own.
6. **How much.** The hall's maximum (when set) less what is available; else what the hall last received of it (the latest document whose rows into the hall sum above zero); else 1. Rounded up to a whole base unit, at least 1, never more than the home warehouse has free.
7. **Never twice.** As ADR-0330 #4: skipped when an open order of the hall asks for it; the order is the system's (`hall-min`), marked `sales_orders.auto_reason = 'HALL_STOCK_OUT'` («Автомат: тасарсан бараа» on the card), and a seller's order takes the product off it before picking.
8. Migration `0210_hall_stock_out_orders` (additive; 0209 is held on the board): the two columns, their CHECK, and the `sales_orders_auto_reason` CHECK widened to `('HALL_MIN', 'HALL_STOCK_OUT')`.

## Consequences

- Nothing changes until an admin switches a hall on.
- A product with no stock at home is not ordered for the hall (counted as «агуулахад үлдэгдэлгүй»); the home's own minimum orders it from the supplier.
- A product sold once in the window and gone is ordered: the window is the owner's lever (shorter = fewer).
- The last-received quantity can include a till return or a stock adjustment into the hall, whichever came last.
