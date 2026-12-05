# ADR-0286: A supplier's markup lines by all products, category and product

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-05 |
| Decider | Owner: «Нийлүүлэгчийн суурь үнэ гэхгүй Нийлүүлэгчийн үнийн тохиргоо болго … Бүх бараа эсвэл ангилал тус бүр, зарим бараа дээр … нийлүүлэгчийн бүх бараа дээр тохиргоо хийсэн байх ёстой, нэмэгдэлгүй үнэ бодогдох барааг ч нэмэгдэлгүй гэж сонгосон байх ёстой» |
| Amends | ADR-0246 #1 (one markup per supplier); its receipt flow, events, watermark and location rules stand |

## Decision

1. A supplier's price settings are a set of lines in `supplier_markup_rules` (migration `0156_supplier_markup_rules`): scope ALL («Бүх бараа»), CATEGORY (a category and what is below it) or PRODUCT, at most one line per target. A product takes its own line, else the line of its nearest category walking up the tree, else the ALL line; a product no line reaches is **not configured**. A line of 0 % and 0₮ is the explicit «нэмэгдэлгүй»: the absence of a line never means "no markup".
2. A line has two parts. The warehouse part (percentage, whole tugriks, rounding) makes the warehouse price of one base unit from the last received printed price, in the exact ratio arithmetic of ADR-0246 #3; it is the same for every warehouse. The supermarket part is optional as a whole: a percentage, whole tugriks and a rounding on the warehouse price, and optionally a bulk price (from a quantity of base units, a markup below the supermarket's). Without it the product keeps the price profile it has.
3. The supermarket part reaches tills, quotes, labels and the offline snapshot as an ordinary price profile: `PriceProfilesService.ensureForValuesInTx` finds the live profile that carries exactly those values or makes one named by them («AUTO 15% / 5+ 10% UP_50»). Nothing downstream of `product_prices` changes.
4. `retail_till_ids` (null: every till) is stored for a later decision; tills do not read it and the screen always saves null. One supermarket exists today; pricing per till would have to pass through the till's offline price snapshot.
5. `supplier_price_rules` stays the supplier's header: `enabled` and the `version` of the whole set (a save advances it by one and replaces every line; a form opened on an older version is refused, 409 `PRICE_VERSION`). Its own markup columns are kept in step with the ALL line, and the old `PUT /pricing/supplier-rules/:supplierId` writes the ALL line too. The migration copies each existing rule into an ALL line without a supermarket part.
6. A supplier's products are the active products linked to it (`product_suppliers`) and those its posted receipts brought. «Сүүлд ирсэн үнэ» is the newest priced line among the supplier's posted receipts, on the basis a posting hands pricing (the printed pair, else the typed unit price, else the line amount; `ReceiptPriceQueryService` in inventory). It is shown only with `inventory.costs.manage`.
7. `/pricing/settings` opens on the suppliers' numbers: every product covered (FULL), some uncovered (PARTIAL), none covered (NONE), among active suppliers with products. A number narrows the list; a supplier opens its lines and its products grouped by category with the last received price, the line each takes, what the line makes of that price and the price in force; uncovered products are marked and can be listed alone.
8. Lines are kept and resolved by `SupplierMarkupRulesService` (`resolveMany`, `resolveForCategory`, `profileIdForInTx`); the shared `supplierRulePrices` and `pickSupplierRule` are the one arithmetic for the api and the screen's preview. Putting prices in force stays with `SupplierPricingService` (a receipt's posting, a product's registration: ADR-0287).
9. Rights: reading and saving the settings need `pricing.manage`.

## Validation

Shared unit tests (`supplier-rule.test.ts`): the line a product takes, a zero line, a box price to the warehouse, supermarket and bulk price. Web: the dashboard's numbers and filter, a supplier's lines saved with the version shown, the request key kept for a repeated intent. The fresh-database migration suite runs in CI.

## Related

`docs/modules/pricing.md`, ADR-0246, ADR-0207, ADR-0048, ADR-0287.
