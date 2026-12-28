# ADR-0414: «Тулгасан» confirms a store receipt's purchase price and makes its payable

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-28 |
| Decider | Owner (2026-12-28: «тулгасан баримт бүр шууд өглөг үүснэ … өртөг буюу ирсэн үнийг ЗБ баталсан болдог байна»; on the decision card: «Өглөгийг үүсгэх» for the 42 receipts already matched) |
| Amends | ADR-0384 (#1, who makes the first price check of a store receipt), ADR-0307 (#6), ADR-0272 and ADR-0115 (the accountant's price check) |

## Context

The floor organizer compares the supplier's delivery note with what the sellers scanned, the total and each unit price, and presses «Тулгасан». The receipt was posted and then waited for the accountant's «Үнэ батлах» to become a payable, days later, for a check that had been done.

## Decision

1. **The match is the first costing.** `StoreReceivingsService.approve` (a receiving day's «Тулгасан» and a seller's own note) posts the receipt and costs it in the same transaction at the approved lines' amounts: version 1, `COSTED`, `costed_by` the approver, the supplier's bill (credit 310101). A line without a price is free goods. If the books refuse, nothing is matched.
2. **Sale prices as at any first costing** (`FIRST_PRICED`): a raise by the supplier's rule applies at once; a fall, or a supplier without a rule even for a raise, waits in «Үнэ хянах».
3. **The accountant corrects afterwards**: a discount or an amount through the re-costing within its deadline, anything else through «Засах»; both move the payable.
4. **No new right.** Who may match (`inventory.store_receivings.approve`) confirms the price of what they match, not of other receipts.
5. **The receipts matched before**: `dist/cost-matched-receipts.js` costs the named ones once, each in the name of who matched it; a dry run without `--apply`. It ran for the 42 receipts of 2026-12-26 the owner approved.

## Consequences

- Every other receipt still waits for the accountant (ADR-0384).
- The pricing lock is taken before the stock's in a match, as in every costing, so matches wait for one another and for a price change being saved.
- No migration.

## Related

ADR-0236, ADR-0307, ADR-0336, ADR-0384, ADR-0403, `docs/modules/inventory.md`, `apps/api/test/integration/store-receivings.int-spec.ts`.
