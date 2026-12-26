# ADR-0408: the till sells on credit up to the limit less the balance on 120101

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-26 |
| Decider | Owner (2026-12-26: «лимит - 120101 эцсийн үлдэгдлээр дүнд багтаж кассаар зээлээр бараа авах боломжтой … Хэтэрвэл борлуулалт амжилттай болохгүй ба барааг хасалт хийж зээлээр авах дүн боломжит дээр очсоноор … борлуулалт гарах боломжтой … Лимиттэй харилцагч боломжит зээлийн дүнг касс дээр харагддаг болгоно», «Бүх зээлийн борлуулалт 120101 байна»); the details are Claude's defaults, told to the owner |
| Amends | ADR-0109 #3, #4 and answer 7 (what the till counts; the offline warning), ADR-0060 #2 (which receivable the wholesale check counts) |

## Context

The till already asked the centre before a credit sale (ADR-0109). Three things were not what the owner wants:
- What was left of the limit also had the customer's confirmed warehouse orders taken off it, so it was not «limit − 120101». An order parked for good in an archive stage took the credit for ever.
- Without the centre the cashier could go on past the limit (the owner's own answer of 2026-10-27).
- The till said what was left only as a small line beside the name, up to a minute old, and refused only after «Баримт хэвлэх»; nothing helped the cashier take off the right amount of goods.

Checked on the live books the same day: every warehouse sale, whether its order says cash, transfer or credit (1,305 orders), and every credit sale of the tills (159) is on 120101 for its full amount; a supplier that also buys (ADR-0306) owes there under its buying card.

## Decision

1. **What is left.** Available = the limit − the customer's balance on the account of the role AR (120101) − this edge's credit the centre has not counted yet. Orders the warehouse has not sold yet are not taken off. A receivable on another account (120103, a personal loan; an advance) is no part of it, at the till and in the wholesale check. `FinReader.exposureInTx` and `partyBalances` take a `postingKey` for this.
2. **No tolerance, online or offline.** Past what is left the sale is 409 `CREDIT_BLOCKED` (`reason` LIMIT, `available`, `excess`). Offline the edge decides the same from the last feed. `POS_CREDIT_OFFLINE_OVER_LIMIT` is gone; an older kiosk's `acceptOverLimit` is taken and ignored.
3. **No limit set** stays unlimited, and a hold stays refused, as before.
4. **On the till.** The chosen customer shows «Боломжит зээл» in large figures with the limit and the balance it comes from. The figure is the centre's of that moment (`GET /edge/v1/customers/:id` asks the credit check with a zero amount, again every 15 s); offline it says it is the last known one. More credit than that cannot be sent.
5. **Taking goods off.** «Бараа хасах» goes back to the cart with the customer kept: a card beside the cart says how much more has to come off, then that it fits, and the payment opens on that customer's credit. Taking goods off asks for the usual approval (ADR-0104).
6. **The wholesale check** (ADR-0060 #2) still counts the customer's other confirmed orders.

## Consequences

- The till's figure can be checked against the 120101 balance by hand.
- A customer with a warehouse order under way may use the same credit at the till; when the order is sold the balance can pass the limit. The next credit is then refused.
- A cash or transfer order whose money is not recorded yet is a balance on 120101, so it takes credit until the accountant records it.
- Offline, a payment recorded after the last feed is not known to the till; the cashier takes cash or a card, or waits for the line.
- `pos_sales.credit_excess` stays for sales made offline while the limit or the balance changed at the centre.

## Related

ADR-0060, ADR-0101, ADR-0104, ADR-0109, ADR-0306; `docs/modules/pos.md` §9.
