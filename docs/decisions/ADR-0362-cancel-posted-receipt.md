# ADR-0362: a posted goods receipt can be cancelled

| | |
|---|---|
| Status | Proposed (on a branch; the owner lands it) |
| Date | 2026-12-15 |
| Decider | Owner (2026-12-15: «Батлагдсан падаан устгах, засах боломжтой болго») |
| Amends | ADR-0336 (a posted receipt kept at least one line) |

## Context

One delivery was entered several times. ADR-0336 lets a posted receipt be edited in place, but it had to keep one line and only a draft could be cancelled, so the wrong receipts were cut down to one box each and still hold a little stock and payable. The owner asked that a posted receipt can be cancelled. The ledger and the journal stay append-only: nothing is deleted.

## Decision

1. **No line left cancels the receipt.** `POST /receipts/:id/revise` with `lines: []` (the same right, `inventory.receipts.manage`, the same `Idempotency-Key`) needs a `reason` (422 without one). In the window «Засах», taking every line out shows what will happen and turns the button into «Падааныг цуцлах», enabled once the reason is typed.
2. **It is the edit of ADR-0336 with nothing kept.** Every live line is marked superseded and goes out again as `RECEIPT_REVERSAL` (its own cost layer first), the gap between its book value and what left is booked INVENTORY ↔ COGS, and a costed receipt is costed once more with no lines, so its payable returns to zero as a re-costing difference. One `goods_receipt_revisions` row keeps who, when, why and every line removed.
3. **The receipt stays, as CANCELLED.** It keeps its number, its posting time, its date and its costing (migration `0214_receipt_cancel_posted`: only a POSTED receipt must have them, only a DRAFT must not have been posted; no row is rewritten). The audit log gets `CANCEL` after `REVISE`. A cancelled receipt is not edited again (409).
4. **Limits.** Goods that are no longer in the warehouse cannot leave it (`STOCK_INSUFFICIENT`, as for an edit): what was sold is first returned or counted. A line an expiry record names blocks it (`RECEIPT_LINE_EXPIRY`). A receipt that came from a purchase order or a store receiving is refused (`RECEIPT_FROM_ORDER`): it steps back where it came from, in a later phase.

## Consequences

Lists and reports that read POSTED receipts no longer show a cancelled one; its journal entries stay and sum to zero. A receipt already copied to Erkhet is not followed there by this change.
