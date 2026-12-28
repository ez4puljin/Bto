# ADR-0421: a receipt may be taken before its goods come

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-28 |
| Decider | Owner (2026-12-28 «Барааг нь ирээдүйд нэг огноонд авахаар орлого авдаг. Өртөг болон тоо ширхэг батлагдаж өглөг үүсдэг. Огноо болоход бараа нь ирсэн эсэхийг баталдаг ба баталсан бол үлдэгдэл нь сонгосон байршил дээрээ шууд нэмэгддэг. Хэрэв ирээгүй бол дахин огноо сонгож хойшлуулах боломжтой байна. Заримдаа Орлого доторхи зарим барааг хойшлуулж болдог байх»); #2, #5, #6, #7 and #8 are Claude's defaults |
| Migration | `0265_receipt_arrivals` (additive: four nullable columns, a partial index, a CHECK) |
| Amends | ADR-0033 (a posted receipt's goods are on the shelf at once), ADR-0384 (when a receipt's prices reach the sale prices) |

## Context

Some goods are bought for a later day: the count and the cost are agreed, the supplier's bill is due,
but nothing stands in a warehouse yet. A receipt put its goods on stock as it was posted, so staff
either waited with the receipt, and the payable was missing, or posted it, and goods that were not
there could be sold.

## Decision

1. A receipt typed in the office has an optional day «Бараа ирэх огноо» (`goods_receipts.expected_on`),
   today or later. Without it nothing changes.
2. Posting such a receipt puts its goods into the TRANSIT warehouse («Замд яваа»), which sells nothing
   and is on the same stock account. Each line keeps where it goes (`arrival_warehouse_id`, set exactly
   while the goods are awaited) and its own day (`expected_on`).
3. The accountant confirms the prices as on any receipt: the supplier's bill and the payable are made
   then, on the delivery note's date, whether the goods are here or not.
4. When the goods come, a holder of `inventory.receipts.manage` who may write to the destination
   confirms them (`POST /receipts/:id/arrive`): the lines named, whole or the part that came, go from
   TRANSIT to their place, or another chosen then, at the cost they wait at and on that day. The
   ledger rows are the receipt's own (`GR`, `TRANSFER_OUT` leg 1, `TRANSFER_IN` leg 2); no other
   document appears. A line of which a part came is split in two inside the receipt; its amount and its
   discounts are shared between the parts and the bill does not change.
5. Goods that did not come take another day (`POST /receipts/:id/postpone`), line by line, with an
   optional reason. No stock and no books move, so the right alone is enough, without the scope.
6. The awaited goods' prices reach the sale prices, «Үнэ хянах» and the supplier's price rules when they
   arrive, not when the bill is confirmed: until then the shelf still holds goods bought before.
7. The reorder window counts awaited goods as on the way, and «Тасарсан бараа» names the receipt, so
   nobody orders them again. The received-goods report counts them on the day they arrive.
8. Not for a receipt made from a purchase order, nor a supermarket receiving: those are counted as the
   goods come, and the order itself already says what is on the way.
9. Both steps go into the receipt's «Засварын түүх» (`ARRIVED`, `POSTPONED`). An awaited line can still
   be edited or taken out with «Засах» (ADR-0336, ADR-0419).

## Consequences

The stock account and the ledger agree at every moment: the goods are the company's from the bill on.
The stock value of «Замд яваа» now holds awaited purchases beside the transfers on the road. The home
page and «Агуулах → Ирэх бараа» list the receipts due by today; nothing arrives by itself. The staff
app has no such screen: arrivals are confirmed on the web.

## Related

ADR-0033, ADR-0336, ADR-0384, ADR-0412, ADR-0419, `docs/modules/inventory.md` §4, §5.
