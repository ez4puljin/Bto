# ADR-0338: Expiry-specific buy/get offers and current ordinary prices

Status: Accepted (owner, 2026-12-11)

## Context

The owner wants an expiry approval to offer X paid units plus Y free units. An explicit markdown
price applies to paid units; without one, the sale uses the current ordinary context price and
follows later price changes. ADR-0245's fixed-price-only assumption is extended for this mode.

## Decision

- Immutable approvals optionally hold positive whole base-unit buy/free quantities. The approved
  physical quantity includes both paid and free units. Each marked cart/order line splits its
  actual quantity into complete X+Y bundles and paid remainders. Unrelated discount programs,
  coupons, manual overrides and ordinary lines cannot affect or contribute to this offer.
- An entered price remains fixed. An omitted price selects ORDINARY mode, using the configured
  location/channel price for one base unit at sale time, before ordinary discount programs.
  Existing unit_price remains a publication preview for compatibility, not the dynamic sale price.
  Missing current ordinary pricing refuses checkout. Offline tills use their last received price
  snapshot, as ordinary POS sales do, and see changes on their next successful snapshot pull.
- The edge and central quote use the same shared bonus math. All physical units post stock and
  consume expiry capacity. Wholesale reprices actual picked expiry quantities before finalization;
  order totals, credit validation, invoice, audit and notifications remain in the same transaction.
- Dynamic POS price evidence is written append-only when the server constructs the exact snapshot,
  keyed by authenticated node, snapshot version and approval. Synchronization validates the sale's
  frozen price against that evidence, not today's price. Missing/mismatched evidence produces the
  existing visible unallocated exception without employee charges. Fixed historical labels retain
  their existing validation. Snapshot evidence survives ordinary price changes and restarts.
- Approval checks potential cost over a whole paid/free bundle. Dynamic mode requires frozen active
  liable staff and an explicit payroll month because later ordinary prices may fall. Allocations
  use actual tax-exclusive revenue and the cost of every physical unit, including free ones.
- Returns retain original sale prices, cumulative physical limits, cumulative original-money limits
  and final rounding residuals. They never reprice against a new offer or today's ordinary price.
  Replayed or concurrent returns cannot refund more than the original commercial sale.

## Compatibility

Migration 0189 only adds nullable approval columns and a new immutable evidence table. Existing
labels remain fixed with no buy/get bonus. No existing observation or history is regenerated.
The owner authorized publication on 2026-12-11 after local implementation and testing.
