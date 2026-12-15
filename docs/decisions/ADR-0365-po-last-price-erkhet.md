# ADR-0365: The purchase order window's last price includes Erkhet's

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-15 |
| Decider | Owner (2026-12-15: «Захиалгын цонх дээр сүүлийн орлого авсан үнэ харагддаг болго») |

Amends ADR-0353 #3 (purchase-order estimates read Bto's receipts only).

## Context

The purchase order window shows each line's «Сүүлийн үнэ» and «Тооцоолсон дүн», and at receiving the price check's «Үнэ зөрүү» («Хуучин: …»), from Bto's own posted receipts only (`ReceiptsService.lastPrices`, ADR-0099 #3, ADR-0122). Bto took receipts from 2026-12-07; until then they were booked in Erkhet. On PO-2026-000008 every line showed «—» and «Өмнө үнэ байхгүй»: none of its 31 products had a Bto receipt with a price, while 16 had Erkhet's last 2026 receipt price (ADR-0353), which the receipt window already shows.

## Decision

1. **The newer of the two, as the receipt window.** Procurement's `OrderLastPricesService.of` gives each product the newer by calendar date of Bto's last receipt price and Erkhet's (`erkhet_last_receipt_prices`); on the same day Bto's wins; when only one exists it is the one. The grid row carries it as `lastBasePrice`, `lastPriceDate` and `lastPriceSource` (`BTO` | `ERKHET`); the web marks Erkhet's with «· Эрхэт» under the price. The supplier's «Тооцоолсон дүн» (`estimatedCost`) sums the same prices.
2. **The previous price at receiving.** A receipt line's `previousUnitPrice` stays the costing's (the receipt posted before it) once the receipt is posted; with none, Erkhet's stands in (its date is always earlier). Before posting, the last price stands in, Bto's or Erkhet's, per the line's unit; `previousSource` says whose, and the web writes «Хуучин: … · Эрхэт» for Erkhet's. A line without a receipt shows nothing there instead of «Өмнө үнэ байхгүй». The supplier's «Үнэ зөрүү» count stays the costing's.
3. **Procurement imports erkhet's `ErkhetPricesModule` only.** It provides `ErkhetLastReceiptPricesService` and needs nothing but the database; procurement's `MODULE_DEPS` gains `erkhet`. No cycle: nothing that erkhet imports imports procurement. Inventory still may not import erkhet, so the receipt window keeps merging in the web (ADR-0353 #3).
4. **Display only.** What a receipt made from the order is prefilled with («Ирсэн», `createInTx` with the last price), the price alerts (ADR-0272), supplier returns (ADR-0305) and purchase plans stay on Bto's receipts only.

## Consequences

Products bought in 2026 before go-live show a price and an estimate in the order window at once, marked as Erkhet's. Products neither received in Bto nor in Erkhet's 2026 file still show «—». The grid reads one more small table per page.

## Related

ADR-0099, ADR-0115, ADR-0122, ADR-0353, `docs/modules/procurement.md`, `docs/modules/erkhet.md`.
