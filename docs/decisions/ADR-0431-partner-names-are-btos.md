# ADR-0431: A partner's name is Bto's: Erkhet no longer overwrites it, and a supplier and its buyer card bear one name

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-31 |
| Decider | Owner (2026-12-31 «Нийлүүлэгч харилцагч нэрийг засах боломжтой болго»); #1 and #3 are Claude's reading |
| Migration | none |
| Amends | ADR-0296 #2 (Erkhet's name wins), ADR-0277, ADR-0306 |

## Context

A customer's and a supplier's name could be typed in «Үндсэн мэдээлэл → Засах», inside a form of a
dozen fields. On a customer Erkhet also has, the night's full sync then put Erkhet's name back
(`CUSTOMER / NAME_DIFFERS` in `ERKHET_AUTO_ISSUES`, ADR-0296), while the page's own texts and the
guide already said that names are not changed. Since 2026-12-17 the main company no longer keeps
its lists in Erkhet. A supplier that buys from us has a second card (ADR-0306) whose name was
changed apart from the supplier's.

## Decision

1. **Erkhet changes no name.** `NAME_DIFFERS` leaves `ERKHET_AUTO_ISSUES`: neither the night's sync
   nor «Бүгдийг тааруулах» renames a customer. The difference is still listed on «Эрхэт тулгалт»,
   where a person may tick it and take Erkhet's name.
2. **The name alone.** A pencil beside the title of a customer's and a supplier's page opens a
   dialog of one field (`PartnerNameEdit`); `PATCH /customers/{id}` and `PATCH /suppliers/{id}` as before.
3. **One partner, one name.** `SuppliersService.updateInTx` renames the linked buyer card with the
   supplier (imports too). `PATCH /customers/{id}` with a new name on a buyer card renames the
   supplier, and the card follows (`PartnerLinksService.updateCustomer`).
4. **No right widens.** Renaming a buyer card takes `partners.suppliers.manage` beside
   `partners.customers.manage` (403 `FORBIDDEN`): it changes the supplier. The card's other fields
   stay with the customers' right.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Remember which names were typed by hand and let Erkhet win on the rest | A column and a rule nobody sees, for a list the main company no longer edits |
| Let anyone who edits customers rename the supplier through its card | Gives the office a right over suppliers the owner has not given |

## Consequences

A customer renamed in Erkhet keeps its Bto name until someone takes the new one. Pairs whose names
differ today stay so until one of them is renamed. Both cards' changes are audited; the Finance Core
parties take the new name in the same transaction. Receipts already sent keep the name they had.

## Related

ADR-0277, ADR-0296, ADR-0306, `docs/modules/partners.md`, `docs/modules/erkhet.md`.
