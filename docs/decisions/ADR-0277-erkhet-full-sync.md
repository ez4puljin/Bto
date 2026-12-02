# ADR-0277: Erkhet's products, prices and customers brought to Bto every night (the full sync)

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-02 |
| Decider | Owner («Эрхэтийн барааны мэдээлэл, харилцагчдын мэдээлэл sync хийж оруулах боломжтой байгаа юу?», «шалгаад бүрэн sync болго.», then «Шөнө бүр, Эрхэт ялна» on the question which side wins and how often) |

Amends ADR-0203 (#6: «Bto-д тааруулах» only by a person's click) and ADR-0222 / ADR-0223 (what a new product takes when erxes does not settle it).

## Context

«Эрхэт тулгалт» (ADR-0203) checked Erkhet's lists against Bto's every night but changed nothing by itself: a person ticked rows and pressed «Bto-д тааруулах». On the live centre on 2026-12-02 the night's check had 2,296 differences open and none settled. A read-only look at that check showed 159 of its 293 products «missing in Bto» already in Bto under the same code and name, without a barcode (158) or with another one (1), each also listed «missing in Erkhet»: Erkhet's barcodes are not on Bto's products, and the code was tried only for an Erkhet item without barcodes. Adding them from the list would have made a second product of each under the next free code. Four Erkhet items without a barcode had the same code and name as a Bto product with barcodes, and were left as «Баркодгүй».

## Decision

1. **Matching.** An Erkhet item whose barcodes no Bto product carries, or that has none, is the Bto product of the same code when that product has no barcode, or bears the same name (`nameKey`). A code alone never pairs two products that both have barcodes and different names (codes differ between the systems, ADR-0098). Barcodes are not copied either way: Erkhet repeats a barcode on different items.
2. **Erkhet wins** for what ADR-0203 #6 and ADR-0222 let a person apply, except a customer's name: a price that differs, a price for an unpriced product, a missing customer, a missing product (`ERKHET_AUTO_ISSUES`, in that order). A customer's name stays Bto's (Bto's names carry phones and stalls the office added). Nothing is switched off or deleted; `AMBIGUOUS`, `NO_BARCODE`, `GROUP_NOT_TAKEN`, `INACTIVE_IN_BTO`, `MISSING_IN_ERKHET` and `NAME_DIFFERS` stay for a person.
3. **Every night.** When the night's check (`NIGHTLY`, the existing switch «Шөнө бүр автоматаар шалгах») has finished, the worker runs the full sync on it through `ErkhetApplyService.applyAll`, the same steps as «Bto-д тааруулах»: one row and one transaction at a time, through the owning services, stale rows left alone. Its changes are audited as the job's (`job:erkhet.sync`), its rows carry no `resolved_by`, and its counts are kept in the run's `summary.auto` (`applied`, `stale`, `refused`, `left`, `failed`). A failure there leaves the check standing and the rest open for the next night. A check started by hand changes nothing by itself.
4. **«Бүгдийг тааруулах»** (`POST /erkhet/sync/apply-all`, `erkhet.sync.manage`) runs the same full sync at once on the latest finished check, as the person.
5. **What a new product takes** when erxes does not settle it (ADR-0223): the Bto category named as Erkhet's «Ангилал нэр», and the price profile «Үндсэн» when it holds values today; without them the row is refused as before. An Erkhet item whose code a Bto product holds under another name is left open for a person (`left`) instead of being added under the next free code.

## Consequences

Erkhet's prices, new products and new customers reach Bto by the next morning without anybody's click; a price changed in Bto alone is set back to Erkhet's the next night, so prices are changed in Erkhet until Bto's own books replace it (ADR-0077). No schema change: `summary` is JSON. When Erkhet stops being the books, the switch is turned off and this ADR is superseded with the rest of the module.

## Related

ADR-0203, ADR-0222, ADR-0223, ADR-0098, ADR-0107, `docs/modules/erkhet.md`.
