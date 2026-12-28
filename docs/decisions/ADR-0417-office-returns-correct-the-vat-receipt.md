# ADR-0417: The office takes back every kind of till sale and corrects its VAT receipt

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-28 |
| Decider | Owner (2026-12-28, on the card «Оффисын буцаалтыг бүх баримтад ажилладаг болгох уу?»: «Хоёуланг нь нэмэх») |
| Amends | ADR-0350 (the sales it blocks, phase 2 of the receipt), ADR-0185 (the relay also replaces a receipt) |

## Context

Since ADR-0416 the office is the only place a till's sale is taken back. It refused a sale partly on credit, paid by a partner voucher, with a bonus card or holding an expiry offer, and it left the VAT receipt to be corrected by hand. The tills did both.

## Decision

1. **The tills' rules, at the office.** A money return of a sale partly on credit lowers the debt first and pays the rest; a partner voucher's part is never paid back (409 `POS_RETURN_VOUCHER_PART` with what still can be); a bonus card gets its spent points before any money, and gives back what it earned on the money returned; an expiry offer's goods go back to its budget. What the tills' and the office's earlier returns of the sale settled counts together (`officeReturnSettlement`, `@tugeel/shared/pos`).
2. **Money only** for a sale with credit, a voucher or a bonus card: a debt, a voucher's part or points never turn into other goods. An expiry offer's goods may be exchanged. (Claude's choice, told to the owner.)
3. **The books.** With credit: one credit note for the whole return, whose money part stands on SALES_RETURN and meets the cash voucher there. Points: LOYALTY_LIABILITY and LOYALTY_EXPENSE on the return's own entry, since no shift close books an office return.
4. **The receipt is corrected by itself.** A money return of a sale with a receipt asks for a new one of what the customer keeps, for the money they paid less the money returned, with `inactiveId` the ДДТД in force; when nothing is kept, the receipt in force is taken back (`DELETE`). It is a row of `ebarimt_receipts` with the source `POS_OFFICE_RETURN` / the return's id and leaves through the relay (ADR-0185), so the accountant's list, the refusals and the unanswered calls work as for a wholesale receipt. An exchange still changes no receipt (owner 2026-12-12).
5. **It waits, never guesses.** While the till's receipt is on its way, or an earlier correction is unanswered, the return is QUEUED; every claim of the store edge first settles what can be. All returns that wait are corrected by one receipt.
6. **An older edge is never handed a replacement**: `inactive_id` rows go only to an edge that says `replaces` when it claims; without it the edge would issue a second receipt beside the first.
7. **Corrected by hand stays so.** Returns from before this (`receipt_state` PENDING) were corrected by staff in the e-Barimt app; neither they nor a later return of the same sale is corrected automatically.
8. **The organiser prints the new receipt** from the returns' list with `pos.returns.manage` alone, lottery and QR included (sealed as in ADR-0340), and sends a refused one again.

## Consequences

- Migration `0261_office_return_receipts`, additive: columns on `pos_office_returns` and `ebarimt_receipts.inactive_id`.
- Needs `EBARIMT_WHOLESALE_RELAY` on at the store edge, as the wholesale receipts do.
- Not confirmed with the tax office: whether a citizen who registered the old receipt must agree to its replacement, a time limit, and the DELETE of a company's (B2B) receipt. A refusal shows on the return and on the accountant's list with PosAPI's words.
- `POS_OFFICE_RETURN_BLOCKED` is gone.

## Related

ADR-0065, ADR-0110, ADR-0112, ADR-0185, ADR-0284, ADR-0340, ADR-0350, ADR-0364, ADR-0416, `docs/modules/pos.md` §12, `docs/modules/ebarimt.md`.
