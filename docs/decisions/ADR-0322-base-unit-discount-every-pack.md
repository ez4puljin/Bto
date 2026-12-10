# ADR-0322: A discount on the base unit is a discount on the product

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-10 |
| Decider | Owner (2026-12-10: «Сүүлд газаршимын барааг хямдрал 30% off болгосон … үндсэн дундуур зураас Хямдарсан үнэ харагддаг … Хэдэн хувь хямдарсан харагддаг байх хэрэгтэй», «Ямартай үндсэн үнэ 30% хямдарч үнэ өөрчлөгдөх ёстой») |
| Amends | ADR-0041 #3 (a unit's program reaches only the parts in that unit) |

## Context

A PRODUCT program may name one of the product's units (`product_unit_id`). The quote gave such a program only to the parts of a line in that unit. On 2026-12-10 the owner made «Г/шим 3л майонез 30% off» (program 123) and chose the unit «ш», the base unit, as the form offers. A WHOLESALE line is split into whole packs and loose pieces, and the product is sold by the box of two: every whole box stayed at the full price and only an odd loose piece took the 30 %. The cards of «Оргил» and «ХТ захиалга» showed the badge «−30%» with no struck price, because the card quotes one whole pack. The owner had set a discount and no order of whole boxes received it.

## Decision

1. **A PRODUCT program on the product's base unit reaches every part of the product**, whichever unit the part is in, as a program without a unit does. Its PRICE and AMOUNT are per base unit: a part in a pack takes them times the pack's factor (a new price never above the part's price so far, as before).
2. **A program on a pack still reaches only the parts in that pack** («хайрцгаар авбал …» is unchanged).
3. Thresholds are unchanged: the product's quantity in the cart in base units, or its amount.
4. Nothing is stored differently and no program is rewritten: the rule is the shared resolver's (`priceParts`, `@tugeel/shared/pricing`), so the centre, the tills, the apps' estimates and the cards' pack price follow it together.

## Consequences

On the real system only program 123 named a base unit on the day of the change; every other product program has no unit or is a set. From the deploy on, the mayonnaise is 19,710₮ a piece in a box (39,420₮ a box, rounded down to 10 as the program says) struck from 28,160₮ on both apps, and orders are charged that. Orders submitted before keep their frozen prices. A staff app older than this change estimates an offline cart without the pack's discount; the server's quote is what an order is charged.

## Related

ADR-0041, ADR-0092 #7, ADR-0093, ADR-0159, `docs/modules/pricing.md`.
