# ADR-0306: One partner is a customer or a supplier, never both; a supplier that buys from us keeps a linked customer card

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-09 |
| Deciders | Owner (2026-12-09 «Эрхэт дээрхи бүх харилцагч Bto-д байх ёстой ба зөвхөн Харилцагч болон нийлүүлэгч рүү хуваагдаж ордог байх … харилцагч болон нийлүүлэгч дээр зэрэг бүртгэлтэй байж болохгүй», «Нийлүүлэгч мөртлөө + Худалдан авагч гэж болгох ёстой. Тэрнээс шууд нийлүүлэгч байснаа харилцагч болохгүй»; card «Нийлүүлэгч хэвээр»), Claude (a project thread) |
| Amends | ADR-0277, ADR-0296 (the Erkhet customer sync) |

## Context

Erkhet keeps one list of partners; Bto has customers and suppliers. The migration and the nightly sync put 493 of Erkhet's partners on both lists under the same code (e.g. 50188 «Bi Bi цех»), each with its own Finance Core party. 425 of the customer cards carry nothing; 68 carry Erkhet's opening receivable (120101) and 12 of those have Bto orders or collections.

## Decision

1. A code is on one list. `customers.supplier_id` (nullable, unique, FK to `suppliers`; migration `0167_partner_supplier_link`, additive) marks a customer card as the buying side of a supplier. Creating or renaming a customer to a supplier's code, or a supplier to a customer's code, is refused with `PARTNER_CODE_TAKEN` (409); automatic codes step over the other list's codes.
2. «Бараа худалдан авагч» on the supplier page (`PUT /suppliers/{id}/buyer {on}`): on makes the linked card ACTIVE — linking the same-code customer card when one exists, otherwise making one under the supplier's code (company, «Мөрөн» settlement) — so sales reps see it and its credit sales post to the receivables under its own party; off makes it INACTIVE. Balances and history stay where they were posted; nothing is moved between parties.
3. «Нийлүүлэгч болгох» on a customer (`POST /customers/{id}/to-supplier`) makes a supplier under the customer's code (or links the existing one) and keeps the customer card as its buying side, ACTIVE. A supplier is never turned into a plain customer (owner).
4. Both moves are the accountant's (`partners.credit.manage`) and audited (`LINK_SUPPLIER`, plus the cards' own UPDATE/CREATE rows).
5. «Бартер» on the supplier page is a manual journal entry (`finance.journal.manage`): 310101 debited on the supplier, 120101 credited on its buying side, same amount and date.
6. The nightly Erkhet check counts a partner Bto keeps as a supplier (with or without a buying side) as present: it is never added as a customer and its linked card is never reported as inactive or renamed.

## Consequences

- The existing 493 pairs are linked once on the live database: the 425 empty customer cards linked and INACTIVE, the 68 with a balance linked and ACTIVE. Only after the owner's typed go-ahead.
- A new Erkhet partner still comes in as a customer; the owner's «310101 balance → supplier» rule for new partners needs Erkhet's party balances in the nightly run and is left for the accountant's «Нийлүүлэгч болгох» until then.
- The customer and supplier parties of one partner stay two parties in the Finance Core; barter nets them by entry, not by merging. Picking either card in «Авлага өглөгийн тайлан» filters by both parties, so the partner's 120101 and 310101 show together (2026-12-09). Since 2026-12-11 the report merges the two cards' rows on one account into the supplier's row, and a manual entry, a bank line or a voucher that names the buyer card on the role-AP account (310101) posts to the supplier's party, and one that names the supplier on the role-AR account (120101) to the buyer card's party: a partner never splits across its two cards again.

## Related

ADR-0277, ADR-0291, ADR-0296, `docs/modules/partners.md`.
