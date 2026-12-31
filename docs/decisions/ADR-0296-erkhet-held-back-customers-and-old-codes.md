# ADR-0296: Erkhet's other groups come in held back, Erkhet's customer names win, old codes pair as barcodes

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-07 |
| Decider | Owner (2026-12-07 02:32 UB: «Авахгүй бүлэг гэснийг Bto-д оруулахгүй харилцагчид гэсэн бүлэг үүсгэж оруулах буюу sync хийдэг бай», «Нэр зөрсөн бол Эрхэтийн нэрээр шинэчлэгддэг бай», «Эрхэтэд байхгүй харилцагчийг bto-оос устга», «давхцал үүсгэхгүй байхаар шалгадаг болго») |

Amends ADR-0277 (customers' names stay Bto's; a group Bto never took stays out), ADR-0291 #1 (pairing) and ADR-0203 #4.

## Context

After the go-live check of 2026-12-07 the page listed 261 customers «Авахгүй бүлэг» (mostly Kharkhorin's groups), 5 customers whose Bto name differs from Erkhet's, 3 Bto customers Erkhet does not have, and 179 products «Эрхэтэд байхгүй». 143 of those products carry an old Erkhet code with letters («26Q3285») as a Bto barcode: Bto gave them its own code at the first import (ADR-0098), so the check saw neither the code nor a barcode in common.

## Decision

1. **Held-back customers.** A customer whose Erkhet group has no active Bto category comes in under the category «Bto-д оруулахгүй харилцагчид» (`ERKHET_HELD_BACK_CATEGORY`) when an active category of that name exists; without it such customers stay out as before (`GROUP_NOT_TAKEN`).
2. **Erkhet's name wins** (until ADR-0431, 2026-12-31). `CUSTOMER / NAME_DIFFERS` is in `ERKHET_AUTO_ISSUES`: the night's full sync and «Бүгдийг тааруулах» give the customer Erkhet's name.
3. **Old codes as barcodes.** An Erkhet code with letters is looked up among Bto's barcodes before the code itself: the one Bto product holding it is the item's pair. The details' fill (ADR-0291 #2) adds such a code as a barcode of a product paired otherwise (by name), when no Bto product holds it and no other Erkhet item repeats it. All-digit codes are never treated as barcodes (they collide with Bto's own codes).
4. **Customers Erkhet lacks are not removed by the sync.** Bto creates customers of its own (the customer app, sales reps); the three the owner named on 2026-12-07 were switched off (`INACTIVE`) by hand. Bto has no hard delete of a customer, since documents point at it.

## Consequences

The 261 customers arrive in a group of their own, kept out of everyone's lists by that category; the 143 renamed products stop showing as «Эрхэтэд байхгүй» and are never created twice. Names typed in Bto on a customer Erkhet also has (phone numbers, notes) are replaced by Erkhet's every night while Erkhet is the books. No schema change.

## Related

ADR-0098, ADR-0203, ADR-0277, ADR-0291, `docs/modules/erkhet.md`.
