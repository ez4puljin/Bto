# ADR-0330: Orders from minimums — the home warehouse into «Захиалах бараа», each hall from the warehouse by itself, never twice

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-11 |
| Decider | Owner (2026-12-11 00:01 UB: «Бараа болгонд харьяа агуулах болон супермаркет дээрхи доод үлдэгдэл оруулдаг болго. … агуулах доод үлдэгдэл хүрэхэд шууд захиалах бараанд ордог, Супермаркет дээр доод үлдэгдэл очиход агуулах руу захиалга хийгддэг. Агуулах --> Заал самбар руу. … Захиалгын систем тухайн барааг захиалсан байхад доод үлдэгдэл хүрээд давхар захиалга үүсэх, Худалдагч агуулах руу захиалга хийсэн байхад доод үгдэгдэл давхар захиалга илгээх. Эсрэг тохиолдолд ялгаагүй.»; 00:15 «Доод үлдэгдэл оруулвал ажилдаг, Оруулаагүй үед автомат захиалга ажилдаггүй байх хэрэгтэй. … барааны түүх дээр хэзээ яаж оруулсан, хэзээ өөрчилсөн бүгд харагддаг байх ёстой.») |
| Builds on | ADR-0257 … ADR-0260, ADR-0266 (the reorder window), ADR-0126 (transfer pipelines), ADR-0309 (the hall's order settings), ADR-0298 (additive migrations) |

## Context

`product_locations.min_qty` / `max_qty` existed per warehouse (product page «Байршил засах», the levels import of ADR-0039) and the reorder window summed them over its scope, but nothing ordered by them. The owner wants a minimum per product for its home warehouse and for the supermarket; reaching it orders by itself, and nothing is ever ordered twice.

## Decision

1. **Where the minimum lives.** The existing per-warehouse levels: the home warehouse's row and each hall's (each STORE warehouse, so Үндсэн заал and Заалны have their own). A product without a minimum in a location is never ordered automatically there. The product page shows the home's and every hall's minimum and maximum in «Доод үлдэгдэл, автомат захиалга»; every change stays in the product's «Түүх» (the audit of `product_locations`, warehouse named).
2. **The home warehouse.** In «Захиалах барааны хяналт» a product whose home warehouse is in the scope and whose available there plus what is on the way is at or below the home's minimum is at least «Дуусаж буй» (`atHomeMin`), whatever the other locations hold. A new alert line «Доод үлдэгдэлд хүрсэн» (`MIN`, first) lists them, not «Энэ удаа захиалахгүй». Its suggestion is at least the home's maximum (when above the minimum), else twice the minimum, less available and on the way, so «Саналыг захиалгад нэмэх» takes it. Never twice: what is ordered is on the way and lifts the product out; an existing order line is shown and replaced, never doubled (ADR-0258, ADR-0260). Nothing is written to a purchase order without a buyer.
3. **The hall.** `pos.hallMin`, hourly at :05 from 09:05 to 21:05 Ulaanbaatar time, and «Одоо шалгах» in the conversions' «Тохиргоо» (`POST /pos/conversions/settings/hall-min/run`, `pos.manage`): for each hall with conversion settings (ADR-0309: pipeline, landing stage, card customer) and `auto_min` on (the default; the admin may switch a hall off), the products whose available (sellable − reserved) there is at or below the hall's minimum, not on an open order of the hall, on sale and with stock free in their home, go on one order (200 lines each) through sales' own create path, as the system (`hall-min`), marked `sales_orders.auto_reason = 'HALL_MIN'` («Автомат: доод үлдэгдэл» on the board card). Each line asks for the hall's maximum (when above the minimum), else twice its minimum, less what is available, rounded up to a whole base unit, at least 1, never more than the home has free.
4. **Never twice, both ways** (`SalesOrdersService.createInTx`, every order on a TRANSFER pipeline, in its transaction; the hall's open orders = any transfer pipeline into the same warehouse, DRAFT … PACKED, not archived):
   - an automatic order drops each product an open order of the hall already asks for; nothing left: no order (`HALL_NOTHING_TO_ORDER`);
   - a person's order (a seller's from the app, a conversion order, the office) takes the product off an open automatic order whose picking has not begun (its prices and reservations follow; left empty, the automatic order is cancelled) — the person's quantity stands;
   - a person's order drops its line of a product an automatic order is already picking or has picked; nothing left: 409 `HALL_ALREADY_ORDERED` with that order's number.
   Two persons' orders are not compared: a seller may ask for more on purpose.
5. Migration `0184_hall_min_orders` (additive): `pos_conversion_locations.auto_min boolean NOT NULL DEFAULT true`, `sales_orders.auto_reason` with its CHECK and a partial index.

## Consequences

- A hall without conversion settings orders nothing automatically; the admin saves them once in «Супермаркет → Хөрвүүлэлт → Тохиргоо».
- A product without a price in the hall makes its hall's automatic order fail that hour (the run's answer names the code); the next hour tries again.
- The seller's app does not yet mark products already ordered; the server keeps the rule. A mark needs a new staff APK.

## Addendum 2026-12-11 (owner «Харьа агуулах болон Заал, Заалны архи шууд нэг дор бичиж боломжтой байхаар хий. Харьа агуулах өөрчлөгдсөн ч доод үлдэгдэл нь шинээр харьа болсон дээр хүчинтэй болно.»)

6. **One form.** «Доод үлдэгдэл оруулах» on the product page edits the home's and every hall's minimum and maximum at once (`PUT /product-locations/levels`, `inventory.locations.manage`, each warehouse's scope checked, one transaction; a listed warehouse gets exactly the given levels, null clears one; an unlisted warehouse stays). An empty minimum still orders nothing.
7. **The home's levels follow the home.** Every home change (`setHome`, the bulk home move, the products import) moves the old home's minimum and maximum onto the new home's row, over what that row held, and empties the old row's; the audit row says `carriedWithHome`. A hall's levels never move. Removing a home (no home) leaves the levels where they were.
