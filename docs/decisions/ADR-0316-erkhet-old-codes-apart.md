# ADR-0316: Erkhet items with old codes are their own products: found by the code, never by a shared barcode, and brought in by the sync

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-10 |
| Decider | Owner (2026-12-10: «Bto-д байхгүйг оруул», «Тусдаа бараа гэсэн үг. Нэгтгэхгүй тусад нь бүртгэл. Эрхэт дээр ижилхэн баркодтой мөртлөө тусдаа барааны бүртгэлийг тусад нь bto оруулна гэхдээ ижилхэн баркодыг bto бүү оруул») |

Amends ADR-0296 #3 and ADR-0291 #1.

## Context

On 2026-12-10 Erkhet held 1,015 items with an old code with letters («26Q1312»), 591 of them without a barcode. 991 sat in Bto with the code as a barcode. 24 new ones without a barcode (26Q4072 … 26Q4113) were shown as `NO_BARCODE` and never came in; 5 were `AMBIGUOUS`, because 63 barcodes are borne by one such item and another item too (26Q1312 and 26Q1313 both bear 6972689851089), and Bto held those barcodes on one of the products. Between 2026-12-03 and 2026-12-06 the same cause made the sync create 36 products twice.

## Decision

1. **The old code first.** An item whose code has letters is the Bto product holding that code as a barcode, before any barcode is looked at.
2. **A shared barcode tells no such item apart.** For an item with an old code, a barcode another Erkhet item also bears is not used to find its Bto product and is not given to the product the sync creates.
3. **The sync brings them in.** An item with an old code that nothing pairs (no usable barcode, no Bto product of its name left unpaired) is `MISSING_IN_BTO` with `plan.barcodes` = its own unshared barcodes and the code: the full sync creates it under the next Bto code of its category (the code field takes digits only, ADR-0044), the old code as its barcode. Where unpaired Bto products bear its name it stays `NO_BARCODE` for a person, never doubled.
4. Items with numeric codes are compared as before.

## Consequences

Two Erkhet items with the same barcode stay two Bto products, each found by its own code; the shared barcode is in Bto on neither (the 63 were removed from Bto's products by hand on 2026-12-10, the unshared ones moved to their own product). New «26Q…» items arrive by the next night. No schema change: `plan` is `jsonb`.

## Related

ADR-0044, ADR-0098, ADR-0222, ADR-0277, ADR-0291, ADR-0296, `docs/modules/erkhet.md`.
