# ADR-0309: Supermarket conversions — the hall orders through its transfer pipeline and converts the goods it received as stock document CV

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-09 |
| Deciders | Owner (2026-12-09 «bto.puljika.site/conversion цэсийг bto - Супермаркет цэсэн нэм … захиалга илгээх дарахад … Заалны хөдөлгөөний Худалдагч захиалга шатанд автоматаар үүсдэг … Захиалга үүсгэсэн хэрэглэгчийг илгээх дарсан ажилтнаар … 1. Зарим барааг хөрвүүлэлт хийхгүй байх боломжтой. 2. … олон төрлийн бараануудыг багцалж … Супермаркет сонгосон байршил дээрээ хөрвүүлэлт хийгдэнэ … 3. … үнийн баланс харагддаг»), Claude (a project thread) |
| Related | ADR-0125, ADR-0126 (transfer pipelines), ADR-0268 (FIFO), ADR-0298 (additive migrations) |

## Context

The owner's older system (bto.puljika.site/conversion) let the hall order goods from the warehouse as an erxes deal and record, per ordered good, what it was turned into (a box into kilograms or pieces); a manual «Эрхэт рүү илгээх» then posted an issue and a receipt at 03-Заал with the difference on 320101. Bto already moves the warehouse's goods into the hall through the boards' transfer pipelines («{Агуулах ---> Заал} хөдөлгөөн», «{Агуулах --> Архины заал} хөдөлгөөн»: «Худалдагчийн Захиалга» CONFIRM → … → «Хөдөлгөөний баримт Хэвлэх» TRANSFER into the STORE warehouse).

## Decision

1. «Супермаркет → Хөрвүүлэлт» (`/pos/conversions`, right `pos.conversions.manage`: POS cashiers, senior cashiers, the floor organizer, the admin). An order names its hall (a STORE warehouse) and goods in their base units.
2. «Захиалга илгээх» makes the order through sales' own draft path on the hall's settings (`pos_conversion_locations`, `pos.manage`: the transfer pipeline that fills that warehouse, its landing stage — NONE or CONFIRM —, the board card's customer), its creator the sender; on a CONFIRM stage it is submitted at once (prices frozen, stock reserved). The board then picks and transfers it as any transfer order; the ordered quantity stays, the picked one changes (owner's picking rule).
3. A conversion order (`pos_conversions`, one per sales order) shows the order's goods by product: first ordered, now (delivered once transferred, else picked, else ordered). Its conversions (`pos_conversion_groups`) each use one or more of those goods (each good in at most one) and make one or more products in their base unit (`pos_conversion_inputs` / `pos_conversion_outputs`). A good in no group is not converted. The groups are replaced as a whole while OPEN.
4. The balance is at the hall's sale price of one base unit today (the shelf label's price, location settings applied): every ordered good, the converted goods, the products they became, and the difference.
5. «Хөрвүүлэлт батлах» needs the goods in the hall (the order DELIVERED by its TRANSFER stage; `CONVERSION_GOODS_NOT_ARRIVED` otherwise). One CV document, numbered `CV-YYYY-NNNNNN`, posts on the hall's SALESFLOOR: CONVERSION_OUT of each converted good at its delivered quantity (FIFO, ADR-0268), then CONVERSION_IN of each product at the cost the group's goods left at, shared by the products' sale value (by quantity when one has no price). The movements are value-neutral for the books (no journal), like a transfer. A shortage on the floor refuses with `STOCK_INSUFFICIENT`. POSTED is final; CANCELLED leaves the board's order to the board.
6. Migration 0171 adds the tables and widens the ledger's `doc_type`, `movement_type` and sign CHECKs and the reservations' `doc_type` CHECK (additive). The stock books and the movement history show CV as «Хөрвүүлэлт».

## Consequences

- The old system's account 320101 difference disappears: value moves with the goods; the sale-price balance is information, not an entry.
- Each hall needs its settings saved once by the admin before its staff can send an order.
- Conversions without a warehouse order (the old «Захиалгагүй» mode) are not built; they can be added as a hall-only conversion order later.
