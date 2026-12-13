# ADR-0351: «Агуулахын буцаалт» — a wholesale customer's goods back against their sale: one return, each warehouse's keeper confirms their own part, the receivable falls once

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-13 |
| Decider | Owner (2026-12-13, by call: «Бөөний худалдан авагчаас бараа буцааж авна … нийлүүлэгчийн буцаалттай холбоотой зүйл энэ цэсэнд байх ёсгүй»; the return window is one month; a sale made in the old system is returned by hand; «буцаалт хийхэд ямар ч мөнгөний дансанд өөрчлөлт орохгүй, бичилт хийгдэхгүй»; a sale with an e-Barimt receipt is not returned in the first version; one return holds goods of several warehouses and «агуулахын няравууд … зөвхөн өөрийн агуулахын барааны хамааралтай буцаалтуудыг» see and confirm; «бүх агуулахын нярав батлах дарж … харилцагчийн авлагаас нийт дүнгээрээ шууд буурдаг»; «батлах бүрд үлдэгдэл нь шууд нэмэгдэх»; the keeper lowers the quantity to what arrived or closes their part as «ирээгүй»; «зарим бараа нь нярвын алдаа, зарим бараа нь харилцагчийн гомдол байж болно»; only the warehouse is shown, never a shelf; the same menu in the staff app) |
| Builds on | ADR-0060 #6 (credit notes), ADR-0090 (the receivables are the Finance Core's), ADR-0185 (wholesale e-Barimt receipts), ADR-0057 (order numbers) |

## Context

A wholesale customer who sends goods back was handled only by the accountant, from the sale's panel under «Санхүү → Борлуулалт» («⋯ → Кредит нот»): one step that put the goods into the warehouse's RETURNS bin and reduced the receivable at once, whether or not anyone in the warehouse had seen the goods. The keeper who receives the goods had no screen, there was no list of returns and no paper.

On screen a wholesale sale is «Борлуулалт»: an order (`sales_orders`, numbered `20261015_0001` at creation) that the SALE stage turns into exactly one sale document (`invoices`, numbered «Н-…»), which freezes the delivered quantities, prices and taxes; each line carries the warehouse it left from. The payment method on it is a label: whatever it says, the sale posts Dr receivable / Cr sales and taxes, and no money account moves until a voucher or a statement match records the money. Stock leaves at the reserve / prepare stages of the order; a return concerns only the final sale document.

## Decision

1. **A menu of its own**, on the web («Агуулах → Агуулахын буцаалт», `/inventory/customer-returns`) and in the staff app («Агуулахын буцаалт», `/customer-returns`). Rights `inventory.customer_returns.enter` (ACCOUNTANT) and `inventory.customer_returns.confirm` (WAREHOUSE). Supplier returns (`goods_issues`, ADR-0328) stay in their own menu and share nothing with it.
2. **One return against one sale.** The accountant finds the sale by its order's number or its own (on the web also from the customer's latest sales) and records, per sold line, how much comes back, with a reason. Never more than sold less what was taken back less what still waits. The lines may belong to several warehouses: the return gets one part per warehouse (`customer_return_parts`).
3. **«Нярвын алдаа» per line.** Each line is marked the keeper's own mistake or left as the customer's complaint (`customer_return_lines.keeper_error`); the list filters the returns that have such a line.
4. **Each keeper closes their own part.** A user who only confirms is sent only the returns, parts and lines of their own warehouses. They confirm what arrived, lowering a line's quantity (never raising it), or close the part as «Ирээгүй» when nothing came. Nobody closes another warehouse's part.
5. **Stock at each confirmation.** A confirmed part's goods go into that warehouse's stock in the same transaction, by a credit note (`CN` / `RETURN_IN`) made with `deferPosting`: its entry is not posted yet (`credit_notes.posting_deferred`).
6. **The receivable once.** When the last part is closed, the deferred notes of all confirmed parts are posted together, dated that day (Dr sales returns and the taxes payable, Cr receivables, each settling the sale up to its open amount): the customer's receivable falls once, by everything received. The return is then CONFIRMED; when every part was «Ирээгүй» it is NOT_ARRIVED and nothing moved. While some parts wait it is PARTIAL. No money account is posted and no screen offers a refund.
7. **Cancel.** The accountant cancels a return only while no keeper has answered (PENDING).
8. **Only the warehouse is shown.** People see the warehouse, never a place inside it. The stock ledger still wants a place: a line goes back where its order line was taken from while that place is in use, else into the warehouse's first sellable place (RETURNS only when it has none), so the goods count in the warehouse's stock that can be sold.
8a. **In pieces** (owner 2026-12-13: «хайрцагын дотроос нэг ширхгээр буцаалт» must be easy). A return counts in the product base unit whatever unit the line was sold in: the sale is offered with its sold, returned, waiting and returnable quantities in base units and the price of one base unit; `customer_return_lines.qty` and `qty_received` are base units. A part of a line sold in a larger unit is written on its credit note in the base unit (factor 1, the price of one), its money the same share of the sold line. Past sales are not rewritten.
9. **Window.** A sale is recorded on a return up to one calendar month after its date (`customerReturnDeadline`); closing the parts of a return recorded in time has no window of its own.
10. **e-Barimt.** A sale that has a receipt (`ebarimt_receipts`, any state but CANCELLED) is refused here until the accountant's answer on partial returns at PosAPI (`docs/modules/ebarimt.md`, open item) is built.
11. **Out of scope:** sales made before Bto (returned by hand), the till's sales (ADR-0350 and the till's own returns), refunds.

## Consequences

- `CreditNotesService.createInTx` runs a credit note inside a caller's transaction, takes a place per line and may defer its entry; `postDeferredInTx` posts deferred notes. `POST /credit-notes` behaves as before. The development re-post skips a deferred note.
- Between a part's confirmation and the last one, a credit note exists whose entry is not posted: the goods are in stock and the sold line counts as returned, the receivable is unchanged. Each warehouse's note is its own line on the customer's statement, all dated the day the last part closed.
- A return whose keeper never answers stays PARTIAL: the receivable does not fall until that keeper confirms or closes the part as «Ирээгүй».
- Migration `customer_returns` only adds: three tables, `credit_note_lines.bin_id` and `credit_notes.posting_deferred`.
- The accountant's «Кредит нот» on a sale's panel stays for price corrections and other cases.
- `test/integration/finance-customer-returns.int-spec.ts` covers the rights, a keeper's own view, the lower received quantity, the two-warehouse return with the receivable falling once, «Ирээгүй», the filters, the cancel, the window and the e-Barimt refusal.
