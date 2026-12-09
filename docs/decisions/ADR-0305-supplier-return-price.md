# ADR-0305: A supplier return's price per line, from the supplier's last receipt, credits the payable

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-08 |
| Deciders | Owner (2026-12-08 «Нийлүүлэгчийн буцаалт дээр нэгж үнэ нь сүүлд яг тухайн нийлүүлэгчээс орлого авсан үнэ default бөглөгдсөн байна гэхдээ өөрчлөх боломжтой», and the choice «Бичсэн буцаалтын үнээр» on the thread's card), Claude (a project thread) |
| Amends | ADR-0117 #2 and #6 (the supplier return's credit), ADR-0091 #3 |

## Context

A supplier return (a goods issue to a supplier, ADR-0117 #6) credited the payable at the average cost of the goods plus the supplier's VAT. The supplier credits what it charged us, which is not our average: the accountant had to correct every return by hand, and the paper had no price.

## Decision

1. `goods_issue_lines` gains `return_unit_price` (per entered unit, VAT included as on the supplier's delivery notes) and `return_amount` (× the entered quantity, 2 decimals), both NULL or both set (migration `0176_issue_return_price`, adds only).
2. A line of an issue to a supplier starts from that supplier's **last receipt price**: the latest POSTED receipt of the supplier with a priced, not free line of the product, its `doc_amount` over its base quantity, × the line's factor. A line without one is filled at the send if a receipt exists by then; a change of recipient clears the prices and fills the new supplier's.
3. The accountant changes the price on the row (`PATCH /issue-lines/:id` `returnUnitPrice`, NULL clears it) until the line's warehouse confirms; only an issue to a supplier takes one (422 otherwise). Under a price that is not the last receipt's, the row shows «Сүүлийн орлогын үнэ: …». Prices and the hint go only to holders of `inventory.costs.manage`, like costs.
4. The books, per confirmed part: a priced line credits the payable its `return_amount`; its VAT is the amount × rate / (100 + rate) at the supplier's rate (none for a supplier without VAT); the stock leaves at its average cost; the price without VAT less that cost goes to the cost of sales (COGS: a credit when the price is above the cost). A line without a price is booked as before (cost + VAT on cost), so earlier returns re-post unchanged.
5. The issue window has no «Үндсэн агуулах» field any more (the default is the user's last warehouse or the first); a row action adds the same product from another warehouse as a second line (owner, the same day).

## Consequences

- The payable falls by what the supplier credits; the accountant pairs the return with the supplier's bill as before (TODO-VERIFY D8).
- The difference between our average and the supplier's price shows on the cost of sales of the return's date.
