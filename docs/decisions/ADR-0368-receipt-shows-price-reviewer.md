# ADR-0368: a receipt says who reviewed its prices, and a changed price is reviewed again

| | |
|---|---|
| Status | Proposed (pull request; the owner accepts it by merging) |
| Date | 2026-12-16 |
| Decider | Owner (2026-12-16: a receipt's unit price may change at any time; when it does it goes to «Үнэ хянах», and the receipt shows who reviewed it) |
| Amends | ADR-0363 (#3: nothing happened once a person had set the price, or when a later receipt held the product), ADR-0246 (the first costing after a person's price), ADR-0307 (#6: what waits in the price review) |

## Context

The price review stored who answered (`price_reviews.reviewed_by`), and no screen showed it. A receipt's price could also change without reaching the review: at a second or later price check, and, after a person had set the price, at any edit or first costing. And a first costing that confirmed an already answered («Хэвээр үлдээх») price made it wait once more.

## Decision

1. **Every changed supplier price reaches the review**, whichever way it changed: an edit of the posted receipt, the first price check or a later one (`ReceiptsService.costLocked`, version 2 and up, calls the pricing hook with the phase `REVISED` for the products whose price changed). A count alone, or a check that confirms the price, writes nothing.
2. **A person's price is never changed by itself.** After a person has set or accepted a price, a changed receipt price waits. Where the supplier's rule would raise the price the event is SKIPPED with the new reason `RECEIPT_REPRICED` and the rule's price as the proposal; a lower one stays `PRICE_DECREASE`, a supplier without a rule `RULE_NOT_CONFIGURED`. Where no person has set the price, a rule still raises it at once at a posting, an edit or the first price check.
   A later price check stays what it was, a revaluation in the books and no new invoice: it never changes a sale price, its raise waits as `RECEIPT_REPRICED` too.
3. **A receipt a later one replaced** for the product gets a SKIPPED `LATER_RECEIPT` event when its price changes: history only, the product's state and the later receipt's review stay.
4. **The price a later check left is the line's supplier price.** The printed reference stays frozen at the first costing (`receipt_printed_price_guard`); the hook is given the price of the latest costing for a line whose price changed since its first one, and a line an edit replaces takes it as its reference.
5. **The receipt's page** shows under each product, for a posted receipt, where its price stands, and «Үнэ хянасан 8/10» in the header (answered out of those a person answers): `GET /pricing/reviews/receipts/:receiptId`, any signed-in user as the receipt itself, without prices. `REVIEWED` (who, when), `WAITING` (with the earlier reviewer, when there was one), `AUTO` (the rule applied it), `REPLACED` (a later price took its place unanswered). Products that ask nothing of a person are absent.

## Consequences

- No migration: the reasons are text, the reviewer was already stored, so receipts from before show their reviewers too.
- The status is per product, not per line: the review decides a product's price, and a product on two lines shows the same status on both.
- «Одоо дахин бодох» (ADR-0287 #6) still reads the frozen printed reference, not the price a later check left.

## Related

ADR-0246, ADR-0287, ADR-0307, ADR-0336, ADR-0363, `docs/modules/pricing.md`, `apps/api/test/integration/receipt-price-reviewer.int-spec.ts`.
