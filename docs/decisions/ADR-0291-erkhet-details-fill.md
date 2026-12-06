# ADR-0291: What Bto lacks of a product, filled from Erkhet every night (the details' fill)

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-06 |
| Decider | Owner («эрхэтийн бараа болон харилцагчдын бүх мэдээллийг тулгаж бүгдийн bto-д оруул», «өөрөө бүгдийн хий») |

Amends ADR-0277 (what the night's full sync brings) and ADR-0203 #4 (how items are paired).

## Context

A read-only comparison of Erkhet's full lists with live Bto on 2026-12-06 (13,264 items, 1,666 customers): the full sync of ADR-0277 brings missing products, customers and unpriced products, but Erkhet holds more of each product than Bto. On products already paired: 1,483 e-Barimt classifications («Бүт.Үйл код») none of which Bto had, 378 products filed under «Ангилаагүй» in Bto that Erkhet files under a category Bto has, 184 weights, 252 products without a supplier whose «Брэнд код» is a Bto supplier's code, 93 boxes, and barcodes on no Bto product (most of the 679 missing ones are repeated on several Erkhet items and stay out). 576 Erkhet items without a barcode («905 Хятад бараа», «914 Тоглоом», codes like «26Q…») were never paired, because Bto gave them its own codes (ADR-0098) and they bear the same name. The 261 customers left out are Kharkhorin's groups and the suppliers (ADR-0107, ADR-0084); Erkhet's customer list has nothing else Bto lacks in bulk (no registration numbers, credit limits or terms).

## Decision

1. **Pairing by name.** An Erkhet item without a barcode whose code does not settle it (ADR-0277) is the Bto product of the same name (`nameKey`) when exactly one Bto product not paired otherwise bears it and no other such item does.
2. **The details' fill.** After the night's full sync, for every Erkhet item paired with one active Bto product, the worker fills in what Bto lacks, never what Bto holds: the barcodes no Bto product carries and no other Erkhet item repeats (on the base unit); Erkhet's category («Ангилал нэр», a Bto category of that name) for a product filed under «Ангилаагүй»; the weight («Жин») and the classification («Бүт.Үйл код», seven digits) where Bto has none; a box of «Задрах харьцаа» where Bto has no unit beside the base one and Erkhet's base unit is Bto's; and the supplier of «Брэнд код» (an active Bto supplier of that code) for a product without one, as its main supplier.
3. Names, prices (ADR-0287 #4), units that differ, factors, VAT kinds and customers' details stay Bto's; nothing is removed. Such differences stay in the check's list for a person.
4. One product and one transaction at a time, through the catalog's and partners' services, each re-reading the product first; audited as `job:erkhet.sync`; the counts are kept in the run's `summary.details` and shown on the page. A failure leaves the check standing.
5. **«Бүгдийг тааруулах» now** (owner 2026-12-06 «Эрхэт дээр байгаа бүх бараа Bto-д Одоо бүгдийн оруул»): the button starts a fresh check (`POST sync/runs` with `full: true`, carried in the job's payload) that runs the full sync and the details' fill afterwards as the night's does, audited as the job's. A plain check started by hand still changes nothing; `POST sync/apply-all` stays for the latest finished check.

## Consequences

Bto's products take Erkhet's classifications, categories, weights, boxes, suppliers and unique barcodes by the next morning, and keep them in step every night while Erkhet is the books. Supplier rules (ADR-0286) now reach the products whose supplier came this way. No schema change. Erkhet's «Гадаад нэр», account columns and «Төрөл» have no place in Bto and are not copied.

## Related

ADR-0203, ADR-0277, ADR-0287, ADR-0098, `docs/modules/erkhet.md`.
