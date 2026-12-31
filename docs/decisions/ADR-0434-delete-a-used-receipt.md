# ADR-0434: A posted receipt whose goods were partly sold or moved on is deleted too

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-31 |
| Deciders | Owner (2026-12-31 «Нийлүүлэгч нэг орлого давхар авсан байсныг одоо устгах гэхэд энэ орлогоноос гүйлгээс гарсан гээд устгаж болохгүй байна. Яагаад? мөн устгадаг болгомоор байна. Асуудал үүсэх үү?»), Claude (a project thread: how it is confirmed and booked) |
| Related | Amends ADR-0362 #7 (`RECEIPT_GOODS_USED`) and #6 (the average of what stays); ADR-0336 (edited in place), ADR-0341 (negative stock), ADR-0268 (FIFO cost layers) |

## Context

ADR-0362 deletes a posted receipt only while none of its goods has left. The oldest cost layer is taken first, whatever box the seller took, so a receipt entered twice is «used» within days: on 2026-12-31 about nine of ten posted receipts were. A doubled receipt is exactly the one noticed late. Since ADR-0341 the stock may go below zero, so the reason for the refusal is gone: what the doubled receipt lent to later sales can be taken from the other layers, or be owed until the next delivery.

## Decision

1. **`POST /receipts/:id/delete` takes `goodsUsed`.** Without it the refusal `RECEIPT_GOODS_USED` stays as it was. With it a receipt whose goods were partly sold, issued or moved on is deleted. Same right (`inventory.receipts.manage`), same required reason, same whole copy in «Архив».
2. **All its pieces leave, not the ones that remain.** Before the rows are removed, `ReceiptsService.takeOutInTx` posts every live line out of its warehouse: from the receipt's own layers first, then the oldest others, and what no layer covers goes negative at the average. The shelves then hold what they would hold had the receipt never been entered. Sales, movements, counts and their documents are not touched.
3. **`purge_goods_receipt`** (migration `0269_receipt_delete_used`, the function alone) accepts a receipt whose rows net to nothing in a warehouse and removes them. Goods still held are guarded as before.
4. **The books keep only a real difference.** What the receipt put into the stock account less what its goods took out again is booked on the receipt's own day as `RECEIPT_RECOST` (number `<receipt>/x`, «Устгасан орлогын өртгийн зөрүү»), stock against the cost of goods. A true double at the same price leaves nothing. When the doubled one was dearer or cheaper than the goods that covered it, the sales in between were costed at its price, and that is the difference. The stock report gets the same value as a value-only row (`stock_valuation_adjustments`), so books and stock agree.
5. **Shown first, then allowed.** `GET /receipts/:id/deletion` answers, per product and warehouse, what the receipt brought, the stock now and afterwards, whether some of it was used and what counts and adjustments changed since. «Засах» with every line taken out shows the products that were used, go below zero or were corrected, and «Падааныг устгах» answers only after the tick «Үлдэгдэл ингэж өөрчлөгдөхийг зөвшөөрч байна». A refused delete reads the numbers again and asks for the tick again.
6. **A count since the receipt is a warning, not a refusal.** If a stocktake already wrote off the surplus the double made, deleting takes it a second time. The system cannot know which it was, so it shows what was corrected and the person decides.
7. **Still refused:** `RECEIPT_PAID`, `RECEIPT_PERIOD_CLOSED`, `RECEIPT_LINE_EXPIRY`, `RECEIPT_FROM_ORDER`. Sale prices the receipt set stay (ADR-0362 #8).

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Take only the pieces that remain | The surplus already sold on paper would stay as a lack nobody can explain, and a double would never be fully gone |
| Cancel by a reversing document | The owner refused it twice: a deleted document is simply gone (ADR-0362) |
| Re-cost the sales in between | It rewrites the profit of past days for a difference that is nothing in a true double |
| Refuse when a count came after | Most products are counted often; the receipt would be stuck again for a reason the person can judge |

## Consequences

- Deleting a receipt that was NOT a double makes the stock of what was sold negative. The preview shows it in red.
- An expiry date or a supermarket receiving still keeps its receipt; those doubles are put right by editing.

## Related

`docs/modules/inventory.md` («Deleting a posted receipt»), ADR-0362.
