# ADR-0364: «Супермаркетын буцаалт» of a sale sold on credit lowers the customer's debt

| | |
|---|---|
| Status | Proposed (on a branch; the owner lands it) |
| Date | 2026-12-15 |
| Decider | Owner (2026-12-15: in the supermarket return, goods returned from a credit-sale receipt have no choice of «мөнгөөр эсвэл өөр бараагаар»; the stock goes back up, and the customer's receivables report shows an entry «Буцаалт» that, opened, shows which goods came back) |
| Amends | ADR-0350 #10 (a sale with a credit part was refused at the office) |

## Context

ADR-0350 lets the floor organiser take a till sale back at the office, for cash or for other goods, and refuses a sale with a credit part: such a sale went back through its till (ADR-0109), where the return comes off the debt first. The supermarket sells to registered customers on credit, every such sale so far wholly on credit and without an e-Barimt receipt, and the organiser has to be able to take their goods back at the office too. There is no money to give back for goods that were never paid for.

## Decision

1. **A third way, CREDIT.** `OFFICE_RETURN_MODES` is CASH, EXCHANGE, CREDIT. A sale sold wholly on credit (`credit_total = total`, with its invoice) is returned in mode CREDIT and in no other; a sale with no credit refuses CREDIT (422, field `mode`). The organiser does not choose: the screen shows no «мөнгөөр / өөр бараагаар» buttons for such a receipt, only a line saying the customer's debt gets lower.
2. **Partly on credit stays at the till.** A sale with a credit part and a part paid at the till is still refused (`POS_OFFICE_RETURN_BLOCKED`, reason CREDIT): which part of the money a returned piece belongs to is the till's rule. The voucher, loyalty and expiry-offer refusals of ADR-0350 #10 stay, also for a credit sale.
3. **Goods.** As any office return: the stock document `PR`, `RETURN_IN` onto the SALESFLOOR bin of the hall that sold (DAMAGED when marked), `pos_sale_lines.returned_base` raised under the sale's lock, the 7-day window. Goods given are refused.
4. **No money.** No voucher, no cash box (a store without the returns' cash box can still take a credit sale back), no `AUTO_POS_RETURN` entry, `receipt_state` NONE.
5. **The debt.** One credit note on the sale's invoice, written by `PosCreditService.creditReturnInTx` (the same call the till's return of a credit sale makes): its lines are the returned goods, `credit` is the returned total, `cash` is zero, its reason is the office return's number (`PR-…`). It posts `BTO.SALES_RETURN`: Dr sales returns and VAT payable, Cr the customer's receivable. The return keeps `credit_note_id` and `credit_note_number` (migration 0222); a check keeps a credit note to mode CREDIT and money away from it.
6. **The statement.** A sales return on a customer's ledger is labelled «Буцаалт» (`finance.arKinds.CREDIT_NOTE`, before «Кредит нот»); a money refund, which had that word, is «Мөнгө буцаалт» (`finance.arKinds.REFUND`). The row's number opens a panel over the ledger (`GET /credit-notes/:id`, which existed): the goods that came back with quantity, unit, price and total, the invoice, and the document that took them («Эх баримт»: the `PR-…` number or the till return's number).

## Consequences

- The customer's balance falls by exactly the returned money in the same transaction as the stock; the invoice's open amount falls with it.
- **A debt already paid.** The credit note settles the invoice only up to what is still open. When the customer has paid some or all of it, the rest of the returned money stays on the receivable account as an open credit of the customer: the balance goes below zero by that amount (tested: 5,200 sold, 4,000 paid, 2,600 returned leaves the invoice closed and the balance at −1,400). Nothing is paid out by this screen. The accountant pairs that credit with another invoice («Тулгалт хийх») or pays it back with a voucher, as with any overpayment.
- Every till return of a credit sale now also reads «Буцаалт» on the statement and opens the same panel; the invoice panel's list of what settled an invoice shows the same word.
- The actions «Кредит нот» / «Кредит нот үүсгэх» on an invoice keep their names: they are the accountant's own tool, not a statement row.
- A sale partly on credit still cannot be returned at the office.
- No e-Barimt work: credit sales carry no receipt (`pos_sales_credit` check).
