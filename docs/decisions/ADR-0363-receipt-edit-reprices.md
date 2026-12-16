# ADR-0363: an edit of a posted receipt prices its changed products again

| | |
|---|---|
| Status | Proposed (pull request; the owner accepts it by merging) |
| Date | 2026-12-15 |
| Decider | Owner (2026-12-15, bug report: after a posted receipt's wrong unit price is corrected, «Үнэ хянах» must show the corrected price; cases: flour bags typed per kilogram, eggs typed per piece) |
| Amends | ADR-0336 (#2: a changed line kept its printed reference; consequences: «supplier price rules are not applied again»), ADR-0246 (printed references of a posted receipt), ADR-0307 (#6: what waits in the price review) |

## Context

ADR-0336 lets a posted receipt be edited in place. A changed line was a new row that copied the old line's printed supplier reference (`printed_unit_price`, `printed_price_factor`), and pricing ran only at the posting and at the first costing, once per receipt, phase and product. So when a price typed against the wrong unit was corrected on the posted receipt, the stock, the payable and the receipt showed the corrected price, while the receipt's `base_price_events` row, and with it «Үнэ → Үнэ хянах» (the supplier's price and the proposed price), kept the wrong one. A later first costing would have priced from the wrong reference too. A product an edit added never reached the review at all.

## Decision

1. **The printed reference follows a corrected price.** In `ReceiptsService.revise` a changed line whose price per entered unit or whose unit changed takes its printed reference from the new price (`referenceOf`: the price over the unit's factor). A line whose count alone changed, and a bonus line, keep theirs. Lines are still replaced, never updated, so the trigger `receipt_printed_price_guard` is untouched.
2. **An edit prices the touched products again**: after the stock, the books and the re-costing, `revise` calls the pricing hook with the new phase `REVISED` (`SupplierReceiptPricingFacts.phase`, `removedProductIds`), in the same transaction, for the products of the removed, changed and added lines, with the receipt's lines as they stand.
3. **Only while the receipt still decides the product's price.** For a product whose latest receipt (`base_price_states.last_receipt_id`) is this one: nothing happens when a person set the price since (`manual_after_receipt`, which an accepted or set review also raises), when the price in force is no longer the one the receipt left, or when the supplier's price is the same as on the receipt's last event (a count alone). Otherwise a new event is written with the rule frozen at the posting, exactly as the first costing does: a higher price applies at once, a lower one or a product without a rule is SKIPPED and waits in the review (ADR-0307 #6). The new event is the product's latest, so the earlier one stops waiting and an answer to it is `PRICE_REVIEW_STALE`.
4. **A product the edit added** is priced as at a posting (today's rule, the receipt becomes its watermark), unless a later receipt already holds its price.
5. **A product the edit took off the receipt**: while the receipt's own event is the product's latest, a SKIPPED event with the reason `RECEIPT_LINE_REMOVED` follows it, so nothing waits for goods the receipt no longer has. The price in force is not taken back.
6. **Storage** (migration `0221_base_price_events_revised`, widening only): `base_price_events.phase` may be `REVISED`; the unique index one-event-per-receipt-phase-product leaves `REVISED` out, because a receipt can be edited many times.

## Consequences

- Correcting a price on a posted receipt of a supplier with a rule can raise the sale price at once, as a posting does; a lower one waits for a person.
- A price a wrong receipt already raised is not lowered by the correction: the corrected, lower price waits in the review as `PRICE_DECREASE`.
- Events written before this change are not rewritten (the table is append-only). A receipt edited before it shows the corrected price after its next price edit, or after a one-time repair the owner approves.
- An edit that changes a price, or meets a missing or conflicting supplier price, sends the receipt price notification as a posting does (its key is the receipt and the first event).

## Related

ADR-0246, ADR-0287, ADR-0307, ADR-0336, `docs/modules/pricing.md`, `apps/api/test/integration/receipt-revise-prices.int-spec.ts`.
