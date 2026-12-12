# ADR-0350: «Супермаркетын буцаалт»: the floor organiser takes a till sale back at the office

|           |   |
| --------- | - |
| Status    | Accepted (beside ADR-0104, the till return; uses ADR-0346 for the lent voucher right) |
| Date      | 2026-12-13 |
| Deciders  | Owner (2026-12-12: the menu and its four steps; «буцаасан барааны үлдэгдэл нь тухайн борлуулалт хийсэн байршил дээр нэмэгдэнэ. Өөр бараагаар солих үед солигдож өгсөн барааны үлдэгдэл мөн тэр байршлаас хасагдана»; «1. 100101 данс 2. Солих бараа үнэтэй бол хэрэглэгч зөрүү тэр данснаас орлогоор нэмнэ. Бага бол зарлагаар хасна 3. Бараагаар сольж өгсөн үед нөат гаргаж өгөхгүй. 4. 7 хоногийн хязгаар энэ цэсэнд мөн үйлчлэнэ») |

## Context

A till return (ADR-0104) needs an open shift at a till and books its cash only when the shift closes. The owner wants the floor organiser to take goods back at the office: find the customer receipt by its number, choose the goods and quantities, and either pay the money back or hand other goods over, seeing the difference at once.

## Decision

1. **Menu and right.** «Супермаркет → Супермаркетын буцаалт» (`/pos/office-returns`), right `pos.returns.manage` (FLOOR_ORGANIZER; the admin has every right). The settings (cash box, window) are behind `pos.manage`.
2. **Own document.** Tables `pos_office_returns`, `pos_office_return_lines` (side RETURNED / GIVEN) and `pos_office_return_settings` (one row). Nothing is written into `pos_sales`, so the shifts, their close and the hand-ins are untouched. Number `PR-YYYY-NNNNNN`. Never deleted; a correction is a new document.
3. **Stock.** New stock document type `PR`. The warehouse is the hall of the till that sold the receipt (`pos_tills.warehouse_id`). Returned goods: `RETURN_IN` onto its SALESFLOOR bin, onto DAMAGED when the line is marked damaged. Goods given in an exchange: `POS_SALE` out of the same hall, from SALESFLOOR. One posting, one transaction with the money.
4. **Double returns.** `pos_sale_lines.returned_base` is raised for what came back, the same counter the till return uses, under a row lock of the sale and its lines; the office and the tills cannot take the same piece twice. The money of a partial line is its share of the line total in whole MNT; the last pieces take what is left.
5. **Money.** The cash box of the settings (the owner named account 100101; the migration seeds the CASH box with that code when it exists). CASH: a voucher `OTHER_OUT` for the returned total. EXCHANGE: difference = returned − given; positive pays the customer (`OTHER_OUT`), negative takes from the customer (`OTHER_IN`), zero writes no voucher. The voucher is written with the right lent as for a till hand-in (ADR-0346). Without a cash box a return that moves money is refused (`POS_OFFICE_RETURN_NOT_SET`).
6. **Books.** The other side of the voucher is the SALES_RETURN account. A journal entry (`AUTO_POS_RETURN`, source document `POS_RETURN`) beside it, signed with debit positive: SALES_RETURN = returned net − paid; VAT_PAYABLE = returned VAT − given VAT; POS_SALES = −given net. Together: the returned goods debit sales returns and VAT, the given goods credit sales and VAT, the cash box carries the difference. **TODO-VERIFY (accountant):** that the given goods of an exchange belong on POS_SALES and the returned ones on SALES_RETURN, rather than netting on one account.
7. **Prices of goods given.** The RETAIL price of today at the till of the sale, through the price quote; VAT by the current rates of the company. The returned goods keep the sold price and VAT rate.
8. **e-Barimt.** An exchange touches no receipt (owner). A cash return of a sale with a confirmed receipt is marked `receipt_state = PENDING`: cancelling the receipt and issuing one for the goods kept goes through the store edge, which is phase 2; until then the organiser does it in the tax app as today.
9. **Window.** 7 days by default from the business day of the sale (`window_days` in the settings, apart from the 14 days of the tills).
10. **Not taken at the office (v1).** A sale with a credit part, a partner voucher, bonus points earned or spent, or a line sold from an expiry offer is refused (`POS_OFFICE_RETURN_BLOCKED`) and goes back through its till, where those rules live.

## Consequences

- The cash box balance moves at once, by a voucher the accountant sees in the cash book; the till drawers do not.
- The stock of the hall moves at once; the cost of returned goods follows the rule of the posting service for `RETURN_IN`.
- Office returns are not in the POS sales lists or the shift sums; they have their own list on the page. Adding them to the sales reports is a later step.
- The «тасарсан бараа» list is not written for goods given in an exchange (it needs a till sale).
- The movement filter of the staff app does not list `PR` yet.
