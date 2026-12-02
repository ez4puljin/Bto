# ADR-0271: Store receivings — the sellers record the supplier's notes on the phone, the floor organizer approves them into a goods receipt

|           |                                                                                       |
| --------- | ------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                              |
| Date      | 2026-12-02                                                                            |
| Deciders  | Owner (2026-12-02: «Худалдагч нар ажилтны апп ашиглан Нийлүүлэгч сонгож баримт үүсгээд барааг нь баркодоор уншуулж үнэ болон тоо ширхэг хийж сүүлд нь баримтны зургийг дарж хавсаргаж оруулдаг… Заалны зохион байгуулагч хянаж эцсийн байдлаар баталдаг… Өмнө ирсэн үнэ одоо өөрчлөгдсөн бол холбогдох ажилтнуудад анхааруулдаг»), Claude |
| Relates   | ADR-0115 (receipt note photo), ADR-0153 (receipt numbers), ADR-0268 (FIFO), ADR-0270 (the floor organizer's role) |

## Context

Suppliers deliver straight to the supermarket (Mörön), often several delivery notes from one supplier a day with different products. The supermarket so far received goods only by transfer from the wholesale warehouse. The old ERP's «receivings» screen let the sellers type a note and a reviewer check it; the owner wants the same in Bto, the sellers on the staff app and the floor organizer (ЗБ) approving.

## Decision

1. **A store receiving** (`store_receivings`, `store_receiving_lines`, migration 0140) is one delivery note of one supplier into one STORE warehouse: `OPEN` → `SUBMITTED` → `APPROVED`, or `CANCELLED`. A supplier may have any number of them; nothing ties one to another.
2. **The seller** (`inventory.store_receivings.manage`, given to POS_CASHIER and POS_SUPERVISOR) creates it on the staff app («Бараа хүлээн авалт»): the supplier, the note's number if any; then each product by barcode or search with its quantity in the scanned unit and the note's unit price (VAT included), one line per product; last the note's photo (file kind `inventory.receipt_note`). «Хянуулахаар илгээх» needs at least one line and the photo.
3. **The floor organizer** (`inventory.store_receivings.approve`) sees the count waiting on the app's menu and home and on the web («Супермаркет → Бараа хүлээн авалт»), may still fix a SUBMITTED note, returns it with a reason (back to `OPEN`, the seller sees the reason and the count of returned notes) or approves it. Until FLOOR_ORGANIZER (ADR-0270) exists the admin ticks the right on the role that does this.
4. **Approval** makes an ordinary goods receipt in the same transaction (`ReceiptsService.createStoreReceiptInTx`: origin `STORE`, reference `SR-<id>`, lines into the store warehouse at the note's prices, the photo carried over) and posts it at once (an `R-` number, stock in the store, FIFO layers). Nothing touches stock or the books before. Its costing stays PENDING for the accountant's price check, as every receipt.
5. **Changed prices:** each line's previous price is the product's last receipt price (any warehouse) times the line's unit factor; it differs when the two are 1₮ or more apart. The organizer, the price-alert holders (`inventory.store_receivings.price_alerts`, given to ACCOUNTANT; ADMIN has all) and the cost holders see the previous price; sellers do not. At approval each price-alert holder gets one notification (kind `RECEIVING_PRICE`) listing the changed products.
6. Who sees which: the sellers and organizers only the stores in their warehouse write scope; the price-alert and cost holders every store.

## Consequences

- The supermarket's stock can now grow without a transfer; its receipts appear in «Агуулах → Орлого» with origin STORE.
- A wrong approved note is corrected as any posted receipt (a reversing document), never by editing the receiving.
- When PR 97's FLOOR_ORGANIZER role lands it gets `inventory.store_receivings.approve`.
