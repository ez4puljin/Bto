# ADR-0371: «Хөдөлгөөн», goods already moved, confirmed by both sides before the stock moves

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-16 |
| Decider | Owner (2026-12-16: «Хөдөлгөөн батлахдаа шууд илгээх тоогоо хянаад баталдаг болго. Тавиурын мэдээллийг бүрэн мөсөн хас. … Хөдөлгөөний захиалга хийгдэхгүйгээр амьдрал дээр барааны хөдөлгөөн хийгдсэн байвал хөдөлгөөн үүсгэж бараа бүрт аль байршлаас аль байршил руу хэдэн ш … нярав, хүлээн авч буй худалдагч нар баталж байж үлдэгдэл зөөгддөг байхаар хий.»; the card of the same day chose «Тохирох хүртэл хүлээнэ» for differing numbers); the rest are Claude's defaults, told to the owner |
| Amends | ADR-0035 (the sender no longer scans a shelf), ADR-0116 (stays as «Хөдөлгөөний захиалга») |

## Context

Goods often move between the warehouses and the halls with nobody making a transfer order first. Such moves stayed out of Bto, or were typed as two documents by one person. The owner wants them written down afterwards and confirmed by the people on both ends, and no shelf anywhere in it.

## Decision

1. **A document of its own, `location_moves` (`MV-YYYY-NNNNNN`)**, beside the transfer order (ADR-0035, ADR-0116), under «Агуулах → Хөдөлгөөн»; the transfer order's menu becomes «Хөдөлгөөний захиалга». Lines (`location_move_lines`) hold a product, its own source and destination (WHOLESALE or STORE, different), and a quantity in the product's base unit; one line per product and route; at most 500. The home rule stands: a wholesale destination other than the product's home is refused when the line is saved (`PRODUCT_NOT_IN_WAREHOUSE`). The page shows the product's home location and its stock at the chosen source as a hint.
2. **Statuses.** `DRAFT → SENT → POSTED`, `CANCELLED` from DRAFT or SENT; a SENT move may be taken back to DRAFT («Засахаар буцаах»), which clears every confirmation. The screen names the owner's steps from the confirmations (`stage`): «Ноорог», «Хүсэлт илгээсэн» (nobody confirmed yet), «Хүлээлгэн өгсөн тал баталж байна n/m» (a source location has not confirmed), «Хүлээн авсан тал баталж байна n/m», «Гүйлгээ хийгдсэн».
3. **Confirmations (`location_move_signoffs`).** Sending makes one row per source location (side SOURCE, the keeper) and per destination location (side DEST, the sellers). Both sides confirm at any time after sending, in any order. A location confirms all of its lines at once, each with the quantity it sent or received (0 allowed). Who: a holder of `inventory.transfers.manage` whose write scope holds that location (unscoped people any location). A location may withdraw its own confirmation while the move is SENT.
4. **Differing numbers wait (the owner's card).** When a location confirms a quantity on a line that differs from the other side's confirmed quantity, the other side's confirmation is taken back; the line shows both numbers in red. So a move with every confirmation in agrees on every line.
5. **Posting.** When the last location confirms, in the same transaction, the agreed quantities move: one received push (`TransfersService.pushInTx`, a `TR-` transfer noted with the move's number) per source → destination pair; lines with 0 move nothing. The shelf is chosen by `TransfersService.sourceBinsOf` (fixed shelf, the store's sales floor, the sellable shelf holding the most, else RECEIVING) and the push's own destination rule. Negative stock is allowed (ADR-0341); nothing is adjusted automatically.
6. **No shelf in the transfer order either.** While the shelves are on hold (`BINS_SOON`), the transfer order's ship, receive, count and confirm steps show and scan no shelf; the sender only checks the quantities, and `sourceBinsOf` picks the shelf (before, a wholesale product without a fixed shelf had to be scanned).

## Consequences

- Movement history, reports and costs see ordinary `TR-` pushes; the move links each line to its push.
- The staff app's «Цэс → Хөдөлгөөн батлах» lists the moves waiting for one's locations and confirms them (made on the web only); Android phones get it with the next staff APK, `/m` at once.
- Audit: `location_moves` CREATE, UPDATE, REQUEST (sent), SUBMIT (a location's confirmation, with the confirmations it took back), RETURN (withdrawn or back to draft), CANCEL, POST.
