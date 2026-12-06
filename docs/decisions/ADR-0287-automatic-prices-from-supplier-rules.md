# ADR-0287: Prices set by themselves from the suppliers' rules: at a receipt, at registration, and never by Erkhet

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-05 |
| Decider | Owner («Шинэ бараа ирлээ тухайн барааны агуулах болон супермаркет зарагдах үнэ шууд тодорхой болдог. Автомат», «Орлого авахад үнэ нэмэгдсэн байвал шууд үнэ шинэчлэгддэг», «Шинээр бараа таниулахдаа нийлүүлэгчийн үнийн тохиргоо сонгоход зарагдах үнэ нь шууд бодогддог»; on the card about the nightly sync: «Эрхэт үнэ өөрчлөхгүй») |

Amends ADR-0246 (#1, #4, #7: which rule prices a receipt, and what a newly priced product becomes), ADR-0044 (#3: who completes a product) and ADR-0277 (#2: Erkhet no longer wins on prices). Builds on ADR-0286 (the suppliers' rule lines).

## Context

ADR-0246 priced a posted receipt's products from one markup per supplier and left a new product waiting for a price clerk. ADR-0286 gave a supplier lines for all its products, a category or one product, each with a warehouse part and a supermarket part. ADR-0277 set every price that differed from Erkhet's back to Erkhet's each night, so a price Bto worked out lived one day.

## Decision

1. **A receipt prices each product from its own line.** `SupplierPricingService.applyInTx` asks `SupplierMarkupRulesService.resolveMany` for every product of the receipt (its own line, else its nearest category's, else «all») while the supplier's header is enabled. The warehouse part makes the base price from the printed invoice price as before (ADR-0246 #3); the supermarket part reaches the tills as the price profile `profileIdForInTx` finds or makes, and a line without one keeps the product's profile. A product no line covers is skipped as `RULE_NOT_CONFIGURED`, as an unconfigured supplier was. The latest posted receipt still decides, up or down (ADR-0246 #4).
2. **A product a rule has priced is ready for sale.** After the prices, the same transaction completes the receipt's waiting products through `SaleReadinessService.completeManyInTx`; one that lacks something else keeps waiting. No price clerk is needed for a supplier with rules.
3. **Registration prices nothing (withdrawn 2026-12-06).** As built, `POST /product-registrations` took an optional `purchasePrice` and priced the new product at once, with a preview route. The owner does not type a purchase price at registration («Бараа таниулахад дээр Нийлүүлэгчээс авах үнэ гэж оруулдаггүй байна», card «Бүр хасах»): the field, the hook `REGISTRATION_SALE_PRICE` and `GET /pricing/supplier-rules/:supplierId/preview` are removed from the web and the api and are not added to the staff app. A new product is priced only by its first receipt (#1, #2). An event written meanwhile keeps its reason `REGISTRATION` and still reads as `NEW_PRODUCT`.
4. **Erkhet changes no price.** `PRICE_DIFFERS` leaves `ERKHET_AUTO_ISSUES`: the nightly full sync and «Бүгдийг тааруулах» add missing customers and products and price unpriced products, and a price that differs waits on the list for a person's tick.
5. **One list of changes.** `PriceChangesService.list` (pricing's index) reads `base_price_events`: every real change (not `SKIPPED`, old price distinct from new), newest first, by the Ulaanbaatar day it happened, with its cause (`RECEIPT`, `NEW_PRODUCT`, `RULE_CHANGE`, `ERKHET` for a write without a user, `MANUAL`). The price-change screen and the label tracking (ADR-0288) read only this. No table is added.
6. **A changed line reprices on request.** `POST /pricing/supplier-rules/:supplierId/reprice` (`pricing.manage`; `repriceSupplierNowInTx` for a caller's transaction) gives every product whose latest receipt is this supplier's the price its current line makes of that receipt's printed price, from today, with one `MANUAL` event (reason `RULE_CHANGE`) per change. A product another supplier's later receipt priced, or that no line covers, is left. Saving lines alone moves no price.

## Consequences

No migration. Prices are changed in Bto (a supplier's rules, or by hand) and no longer in Erkhet; the two systems' prices drift apart and «Үнэ зөрсөн» shows it. A supplier's rules must cover its products, or their receipts change nothing. A receipt at a lower printed price lowers the selling price too.

## Related

ADR-0246, ADR-0286, ADR-0288, ADR-0044, ADR-0277, `docs/modules/pricing.md`, `docs/modules/erkhet.md`.
