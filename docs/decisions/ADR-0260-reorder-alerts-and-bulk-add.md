# ADR-0260: The reorder window's alerts and the bulk add of a supplier's suggestions (smart ordering, phase 4)

|           |                                                                                       |
| --------- | ------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                              |
| Date      | 2026-11-30                                                                            |
| Deciders  | Owner (2026-11-30: alerts inside the system only, no Telegram; the draft is «one button»), Claude |
| Relates   | ADR-0257, ADR-0258, ADR-0259 (the reorder window), ADR-0118 (the grid's save), ADR-0039 (store transfer requests) |

## Context

ADR-0258 named phase 4: orders made from the suggestions in bulk. The owner added alerts so the
buyer is told what needs attention without scanning the list: inside Bto only, no Telegram, and the
draft order made with one button.

## Decision

1. **Alerts, computed live.** `ReorderAlertsService` reads the same data as the window — the
   window over every ACTIVE wholesale and store location (`ReorderControlService.window`, the
   list's own computation, split out of `list`) — and stores nothing. Six lines, texts exactly:
   - «Дууссан бараа» (`OUT`): status «Дууссан» over every location, not «Огт захиалахгүй» (left out
     of the window) and not «Энэ удаа захиалахгүй» on an open order (`held`).
   - «Хоцорсон хүргэлт» (`LATE`): order suppliers in «Бэлдэж» … «Замд» on orders not archived whose
     `expected_delivery_at` has passed (ADR-0259's «Хоцорсон»), earliest first, each linking to its
     order.
   - «Борлуулалт огцом өссөн» (`SURGE`): the last `ALERT_SURGE_DAYS` = 7 business days' sales (today
     included; inventory's outflow over every location, transfers between them taken out, as the
     window) ≥ `ALERT_SURGE_FACTOR` = 2 × the usual week (the window's three full months' daily
     average × 7) and ≥ `ALERT_SURGE_FLOOR` = 5 base units. A product without sales in the three
     months is never a surge (corrected 2026-11-30: 2 × 0 = 0 flagged every new product once it
     sold the floor).
   - «Хэт их нөөц» (`OVERSTOCK`): days of cover over every location > `ALERT_OVERSTOCK_DAYS` = 90,
     with sales in the window.
   - «Шилжүүлэх боломжтой» (`TRANSFER`): a STORE location whose own figures are «Дууссан» or
     «Дуусаж буй» (the window's per-location rule) while a WHOLESALE location has the product free;
     the wholesale location with the most free is offered, with the quantity a request would ask:
     the window's suggestion rule on the store's own figures (its maximum, else its sales of the
     target days) less its free, at least up to its minimum, at least 1, rounded up, never above
     the source's free. «Шилжүүлэг үүсгэх» calls the existing `POST /transfers` (origin REQUEST, a
     draft, the base unit) with that endpoint's own rights; the web shows it to holders of
     `inventory.transfers.manage` who may write the store. Every reader sees the line and its
     count, but it adds to `total` (the badge) only for a holder of `inventory.transfers.manage`
     (corrected 2026-11-30). Inventory is not changed.
   - «Төлөвлөгөө хэтэрсэн» (`PLAN`): only for `procurement.prices.read` — this Ulaanbaatar month's
     suppliers whose received + ordered (`PurchasePlansService.month`) exceed a plan they have.
     Without the right the answer carries `plan: null` and counts 0 for it.
   The thresholds are named constants in `reorder-alerts.service.ts`. A line answers at most
   `ALERT_ITEMS` = 200 items; its count is whole (TRANSFER counts products, its items are per store).
2. **Routes.** `GET /procurement/reorder/alerts?categoryId` (read right): counts, total, the items,
   computed afresh. `GET /procurement/reorder/alerts/count` (read right): the total only, for the
   menu's badge. `GET /procurement/reorder?alert=OUT|SURGE|OVERSTOCK|TRANSFER`: the window limited to
   that line's products (the web sends status `ALL` with it).
3. **Cache.** The badge and the list's alert filter may reuse an answer up to `ALERTS_TTL_MS` = 30 s
   old, kept in the process (as the window's sales cache); the panel always computes afresh and
   refreshes it; every decision and bulk add forgets it. The cached answer is the same for every
   viewer: the viewer's rights (the plan line, the transfer line's share of the total) are applied
   after reading it, never stored per user. `forget` raises a generation; a computation that began
   before it answers its caller but does not store its answer (corrected 2026-11-30: it could keep a
   stale answer for the TTL).
4. **The panel.** «Анхааруулга» at the top of the window, collapsible, one line per kind with its
   count (0: disabled; PLAN only with the price right), read every 60 s. A product line filters the
   list (`?alert=`, shown «Зөвхөн: …» with «Шүүлтийг арилгах»); LATE and PLAN open their orders /
   suppliers under the lines; TRANSFER filters and lists the stores with «Шилжүүлэг үүсгэх». The
   menu entry «Захиалах барааны хяналт» shows the total as a badge, read every 60 s (TRANSFER in it
   only with the transfer right).
5. **«Саналыг захиалгад нэмэх».** With the supplier filter naming one supplier, a holder of
   `procurement.orders.edit` opens a dialog:
   - `GET /procurement/reorder/suppliers/:supplierId/bulk?orderId` (read right): the open orders
     holding that supplier in an editable status, orders not archived, newest first (the rule of
     «Захиалах», ADR-0258), each with `canEdit` (the grid's `editRight`); for the chosen one (else
     the newest) the products whose main supplier it is with status «Дууссан» or «Дуусаж буй» over
     every location, a suggestion above 0, not never-ordered and not «Энэ удаа захиалахгүй» in that
     order, in the window's order, with the suggestion in the default purchase unit, the line there
     now and `blocked` (`NOT_EDITABLE`, `NO_HOME`, `SCOPE`) by the grid's rule.
   - `PUT /procurement/reorder/suppliers/:supplierId/bulk {orderId, replace, lines[{productId,
     productUnitId, qty, previousUnitId, previousQty}]}` (edit right): one request, at most
     `MAX_PO_CHANGES`, one line per product, quantities above 0. A never-ordered product is left
     (`NEVER_ORDER`); a line the dialog showed is left (`EXISTS`) unless `replace`
     («Одоогийн тоог солих»); the rest go through the order grid's `saveLines` in one transaction —
     its rights (409 `PO_NOT_EDITABLE`), write scope, home, main supplier, skip and stale checks,
     its audit. The answer: `added`, `replaced`, `skipped[{productId, reason: EXISTS | SKIPPED |
     NEVER_ORDER}]`, `refused[{productId, reason: SCOPE | NO_HOME | NOT_SUPPLIER | CHANGED, current}]`
     (CHANGED: the line someone wrote since, with its value; nothing written for it).
   The dialog ticks every writable product, its quantity editable; after «Нэмэх» it shows the
   result with each reason and reads the products again.
6. **Nothing stored, no migration, no new right.**

## Consequences

The buyer sees what needs attention at a glance and fills a supplier's order in one step, through
the same checks as a typed cell. Each panel read computes the window over every product once more
(about the window's own cost) plus seven days of outflow; the badge's reads are absorbed by the
30-second cache. A line's items stop at 200. The transfer quantity is a draft's starting value,
checked on the transfer page before it is sent.
