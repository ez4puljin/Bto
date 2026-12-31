# ADR-0433: An order that waits while its box changes count is confirmed in the box of now

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-31 |
| Decider | Owner (2026-12-31 «зас», order 20261231_0017 refused with «Энэ нэгж хуучирсан байна»); #1 and #2 are Claude's reading |
| Migration | none |
| Amends | ADR-0008 #4 for order lines, ADR-0056 #4 |

## Context

A change of a box's count closes the unit's row and opens a new one (ADR-0008 #4). A draft's lines
keep the old row, and pricing refuses it (`UNIT_SUPERSEDED`), so the order could never be confirmed:
the store's app order of 5 boxes (15 pieces) was sent at 10:50, the box was corrected to 12 at
10:52, and the card stayed on its first stage with a message that names no product.

## Decision

1. **The box stays the box.** Where an order is priced (the confirmation, a cancelled order brought
   back), a line in a superseded unit takes the product's current unit of the same unit of measure
   and keeps its quantity: 5 boxes of 15 become 5 boxes of 12. As with prices, whose whole pack is
   the unit of measure (ADR-0048), the count was corrected, not the wish.
2. **A unit no longer sold becomes pieces:** 2 boxes of 15 become 30 of the base unit.
3. **It is seen.** Pieces that changed are a version of the order's history (75 → 60 in base units)
   and an audit row. A draft's estimate reads the same units.
4. **A save** of a draft or a confirmed order opened before the change is taken the same way.
5. **Confirmed lines do not move by themselves:** their goods are counted. A quantity changed later
   («Засвар») keeps the line's old unit and is priced as its pieces.
6. A new order sent with a superseded unit is still refused: whoever sends it has not seen the new
   count and price.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Keep the pieces (75 = 6 boxes and 3 pieces) | A store orders boxes; the keeper would open one for three pieces |
| Rewrite the waiting orders when the unit changes | Catalog may not write sales' tables, and an order already stuck would stay stuck |
| Name the product in the message only | The office would still have to rewrite each line by hand |

## Consequences

**Positive.** Correcting a box's count no longer stops orders already sent.

**Negative.** The total of such an order differs from what the store saw as «≈» when it sent it.

## Related

ADR-0008, ADR-0048, ADR-0147, ADR-0178, `docs/modules/sales.md`.
