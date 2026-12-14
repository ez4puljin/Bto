# ADR-0353: Erkhet's last receipt price as a reference hint in the receipt window

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-14 |
| Decider | Owner (2026-12-14: «Лавлах үнэ болгож шинээр»; «аль шинэ буюу сүүлийн огноотой нь харагддаг болго») |

Amends ADR-0099 #3 (the line panel's last receipt price).

## Context

The receipt window's line panel shows «Өмнөх орлого», a product's last receipt price (ADR-0099 #3), from Bto's own posted goods receipts only. Receipts were booked in Erkhet all of 2026, so only about 594 of 13,400 products had one. The owner had Erkhet's 2026 receipts on 150101 reduced to one row per product: its latest receipt's unit price.

## Decision

1. **A reference price only.** Erkhet's last receipt price is kept in a new table, `erkhet_last_receipt_prices` (erkhet module, migration `0202`): one row per product, the price per base unit as Erkhet's «Нэгж үнэ», its date, document number, partner and location, and the file it came from. It never moves stock, cost (`avg_cost`, the ledger, cost layers), payables, base prices or sale prices. The api only reads it.
2. **The newer one is shown.** The line panel shows the newer by calendar date of Bto's last receipt price (the delivery note's date, else the posting's) and Erkhet's, Erkhet's marked «Эрхэт» (`{{base}}₮/ш · {{date}} · {{supplier}} · Эрхэт`); on the same day Bto's wins; when only one exists it is shown. Only cost holders see either, as before.
3. **The web makes the choice.** Erkhet's rows have their own route, `GET /erkhet/last-receipt-prices` (`inventory.costs.manage`), and the panel asks it beside `GET /receipts/last-prices`, waiting for both. The merge is not in inventory's route because inventory may not import erkhet (architecture §4), and erkhet → pricing / erxes → inventory would make the dependency graph a cycle. `ReceiptsService.lastPrices` and what is built on it (the price alerts, ADR-0272; supplier returns, ADR-0305; purchase-order estimates, ADR-0122) stay on Bto's receipts only.
4. **Loaded once, by the tool.** `tools/erkhet-last-receipts` loads the export as `migrator`: a dry run first, then one transaction that inserts and updates and never deletes, refused while a row is refused (product missing, another `sku`, not active, price not above 0, a bad date, a product twice), with one audit row. The owner's file paired Erkhet's items with Bto's products by barcode first, then by a lettered Erkhet code kept as a Bto barcode (ADR-0296 #3), then by code and name together. Promotion rows («урамшуулал») and the rows of the user «test test» were left out, and so were doubtful pairs.

## Consequences

Most products show a previous price at receiving from the first day, marked as Erkhet's so nobody takes it for a Bto receipt. Once a product is received in Bto, Bto's price takes over on that receipt's date. The panel makes two small requests instead of one. A later file can be loaded again; products left out of it keep their rows. The table ends with Erkhet's role in the books (ADR-0077) and can be dropped then.

## Related

ADR-0077, ADR-0099, ADR-0103, ADR-0122, ADR-0272, ADR-0291, ADR-0296, ADR-0305, `docs/modules/erkhet.md`, `tools/erkhet-last-receipts/README.md`.
