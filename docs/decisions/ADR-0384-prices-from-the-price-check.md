# ADR-0384: a receipt's prices count only from the accountant's price check

| | |
|---|---|
| Status | Accepted, amended by ADR-0414 (a supermarket's «Тулгасан» is the price check of its receipt) |
| Date | 2026-12-22 |
| Decider | Owner (2026-12-22: «Зөвхөн батлагдсан орлого үнийн өөрчлөлтийн мэдээлэл харагддаг байх»; on the decision card «Нягтлан баталсны дараа»: the sale price changes, and is shown, only after «Үнэ батлах») |
| Amends | ADR-0246, ADR-0287 (#1, the moment a receipt prices), ADR-0099 (#5, typed sale prices), ADR-0307 (#6), ADR-0363 and ADR-0368 (an edit before the first price check) |

## Context

The keepers' posting priced the products. A delivery note read by the scanner with a wrong price reached «Үнэ хянах», and could raise a price at the till, before the accountant had looked at it; the owner saw the wrong supplier price there after the unit price had been corrected. A draft whose line carried an amount kept its old price per unit when the quantity was corrected.

## Decision

1. **The posting prices nothing.** It moves the stock. The first price check (`PUT /receipts/:id/costs`, version 1) puts the sale prices typed on the receipt in force and calls the pricing hook with the phase `FIRST_PRICED`, which now decides as the posting did: a raise by the supplier's rule applies, a fall or a supplier without a rule waits in «Үнэ хянах». The accountant's prices are the only ones used.
2. **Until then nothing is seen.** An edit of an unchecked receipt prices nothing; «Үнэ хянах», its count and answers, and the statuses on the receipt's page leave unchecked receipts out; «Одоо дахин бодох» reads checked receipts only.
3. **The order of the receipts stays the order of their postings.** A receipt checked after a later one was writes `LATER_RECEIPT` only. A price a person set between the arrival and the check stands: the rule's price waits as `RECEIPT_REPRICED`.
4. **A quantity corrected on a draft under an unchanged amount** changes the supplier's price per unit too. A count of what arrived (`arrivedQtyBase`) still keeps the invoice's ratio.
5. **SALE_PRICE_NO_TERMS** is still refused at the posting, where the line can be edited.

## Consequences

- Goods sell at the old price, and a new product without a price is not for sale, until the accountant presses «Үнэ батлах» (the owner chose this knowingly).
- No migration. Receipts posted before this kept the prices their posting set; they are priced once, their waiting rows return at the price check.

## Related

ADR-0246, ADR-0287, ADR-0307, ADR-0363, ADR-0368, `docs/modules/pricing.md`, `apps/api/test/integration/receipt-price-reviewer.int-spec.ts`.
