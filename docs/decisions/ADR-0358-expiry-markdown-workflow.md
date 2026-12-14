# ADR-0358: Expiry markdowns shown apart, a sold-out check, warehouse-to-hall moves and loss from the product's unit price

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-14 |
| Decider | Owner (2026-12-14, plan approved «Хөгжүүлэлт эхлүүлэх»; the rules below quote the owner's words where they decide) |
| Supersedes | ADR-0356 #1–#2 for approvals published after this change (older approvals keep their frozen basis) |

## Context

The owner records, per product and date, the quantity that has an expiry problem — the hall part
and the warehouse part, not the whole stock («Нэг бараа нийт үлдэгдэл нь 1000. Гэхдээ хугацааны
асуудал үүссэн 100 байж болно. Бид тэр 100 гэдэг тоог л оруулна»). The markdown is published from the
record (ADR-0245, ADR-0338, ADR-0349, ADR-0356). Four gaps were named:

1. «Хямдралын тохиргоо» does not show these markdowns, so people look for them there and miss them.
2. Nothing tells anyone when the entered quantity is all sold («бүрэн дууссан байна уу шалгаарай»).
3. The warehouse part has to reach the hall by hand; the hall often sells out first.
4. The loss is computed from the till's ordinary price (hall markup included), the people are set in
   a separate section, there is no percent discount, and the calculation is not shown openly.

## Decision

1. **A tab «Хугацаанаас үүссэн»** on «Хямдралын тохиргоо» (`/pricing/discounts`) lists every expiry
   markdown (`GET /api/v1/expiry/markdowns`): product, expiry date, channel, kind (%, fixed price,
   N+M), budget, sold, remaining, state, loss and the liable people. It is read-only; a row opens the
   record, where the markdown is edited (one place for one fact). Loss figures are shown only to the
   holders of the right that shows them on the record. Visible to whoever sees discount settings.
2. **A sold-out check.** When the record's entered quantity (hall + warehouse) is all sold under its
   markdowns, the record enters a new view `SOLD_OUT_CHECK` («Шалгах»), shows a banner on the record
   and counts on the home attention tiles. «Дууссан» archives the record; «Үлдэгдэл байна» opens the
   quantity edit (a recorded change). A return that brings the remainder above zero clears the check.
3. **Warehouse-to-hall moves** («Тийм, автоматаар шилжүүлнэ»). «Заал руу шилжүүлэх» on the record
   asks a quantity (≤ the warehouse remainder) and places an order on the hall's existing transfer
   pipeline and landing stage (ADR-0309/ADR-0330, the same path as `orderStockOuts`), noted with the
   record. The move counts as done when the card enters the TRANSFER stage and its TR- transfer
   exists (ADR-0125) — the system keeps no «printed» mark, so the transfer is the proof — at the
   picked quantity; a cancelled order cancels the move; a transfer correction (ADR-0314) follows.
   The record shows each move with links to the order and `/inventory/transfers/:id`, and a derived
   remainder per location: warehouse = entered − moved − sold wholesale, hall = entered + moved −
   sold at the till. When the hall's remainder is 0 and the warehouse's is not, the record reminds
   «Заал дууссан. Агуулахаас шилжүүлэх үү?». Each move is its own order, placed as a person's order
   in the same transaction as the move row: the sales path takes the product off an unpicked
   automatic order, and refuses the move with that order's number while the automatic order is being
   picked. A person's open order that already holds the product is left alone and the move still
   gets its own order (built so, not «add the quantity there» as first planned), so each move's
   delivered quantity is its own. The move's state (waiting, moved, cancelled) is read from its
   order, never stored. A move asks free home-warehouse stock and a sale-ready product. A move never
   changes the markdown's budget, price, loss or people. Migration `0208_expiry_item_moves`;
   `GET /expiry/items/:id/places`, `POST /expiry/items/:id/moves`.
4. **Loss from the product's unit price** («Барааны бүртгэл дээр нэгж үнэ гэдэг үнээр бодно … өртөг
   биш»; «тэр үн болон системдэх үн хоёрын зөрүүгээр нь алдагдлыг тооцдог»). The unit price is the
   catalogue's base price in force (`product_prices.warehouse_price`, «Суурь үнэ»), frozen at
   publication; a republish takes the price of that day. Per sold unit: loss = max(0, unit price −
   the price actually charged); a free unit of N+M loses the whole unit price and the markup of the
   paid units never offsets it. Returns reverse proportionally (ADR-0245). New approvals store
   `loss_basis = 'UNIT_PRICE'`; approvals published before keep `PRICE` or their cost basis.
   Migration `0207_expiry_unit_price_loss` adds the basis, the frozen unit price and the percent and
   extends `expiry_markdown_guard` and `expiry_sale_allocation_guard`.
5. **A percent discount.** The form takes a percent besides a fixed price and N+M; the charged price
   is the context's ordinary price × (1 − percent), rounded to a whole tögrög, stored with the
   percent.
6. **People in the form.** «Ажилтанд хохирол тооцох» off: no one is chosen and the markdown starts
   at once. On: one or more staff are picked in the form (the record's «Хариуцлага» pre-selects them,
   and the pick is saved there for next time); the loss is split equally (ADR-0245 rounding) into the
   chosen payroll month's deductions (ADR-0349). Only `expiry.liability.manage` may turn it on.
7. **The calculation is shown, never typed** («Хохирлын хэмжээ оруулахгүй зүгээр харагддаг байх
   хэрэгтэй»). The form shows hall price, percent, discounted price, unit price, loss per unit,
   quantity, total loss and each person's share, live; a 10–50 % comparison row selects a percent;
   «Хохирол 0₮» when the discounted price is above the unit price. The record and the tab show the
   same breakdown with the realised figures.
8. Web first; the staff app tolerates the new view and gets the moves and checks later.

## Consequences

The loss on new approvals is smaller than under ADR-0356 when the hall sells above the catalogue
price, and zero for a small percent. Two additive migrations; no existing row changes.

## Related

ADR-0125, ADR-0172, ADR-0245, ADR-0309, ADR-0314, ADR-0330, ADR-0338, ADR-0349, ADR-0356,
`docs/modules/expiry.md`.
