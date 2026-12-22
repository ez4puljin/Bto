# ADR-0342: Every price label at a till's prices, in the till's design, and a right to print them

|           |   |
| --------- | - |
| Status    | Accepted (amends ADR-0182 and ADR-0226 #1, #3) |
| Date      | 2026-12-12 |
| Deciders  | Owner (2026-12-12 «барааны тохируулсан посын үнийн шошго хэвлэгдэг болго. Үнийн шошго 80мм xprinter дээр хэвлэх тохиргоо оруул. Бүх худалдагч нарт үнийн шошго хэвлэх эрх өг. Үнийн шошго Web дээр буруу загвартай байгаа. Зөв нь кассын үнэ шалгах - шошго хэвлэхээр гарч буй загвараар»), Claude |

## Context

Three places printed a shelf label and they did not agree. The till's «Үнэ шалгах → Шошго хэвлэх» printed the till's own price (its location's markup rule, ADR-0286, and its RETAIL plans) in a framed design the owner likes. The office's page (ADR-0182) printed the profile's or a chosen location's price without the plans, in another design. The staff app's labels (ADR-0226) priced with the plans but without the location's rule. Only a till's cashier or the holder of `pos.manage` could print from the staff app; the sellers could not.

## Decision

1. **One price: the till's.** `TillPricesService` applies the till's location rule (`applyLocationPricing`, as the till's server does) before the RETAIL resolver; the staff app's labels and the office's sheet both use it. The office's page asks for a till (remembered on the computer) and calls `POST /price-labels/sheet` with the products; what the till does not sell or price is listed as missing. `POST /product-prices/labels` stays for old callers but the web no longer uses it.
2. **One design: the till's.** `PriceLabelCard` (web `components/price-label-card.tsx`) is the label; the till's slip and every office sheet render it, scaled by its font size alone (all sizes in `em`).
3. **The Xprinter's 80 mm roll** is a fourth sheet, `ROLL_80`: 72 mm wide, the labels one under another, the receipt roll's page rule with black-only ink (`PAGE_RULES.MM80`).
4. **The right `pricing.labels.print`**: its holder prints labels at every active till's prices, in the staff app and on the office's page, like the holder of `pos.manage`. The system role «Худалдагч» (`SELLER`) holds it; on live it is ticked on the sellers' positions.
5. **The server's label too** (owner 2026-12-22 «худалдагч нарын ажилтны аппаар үнийн шошго хэвлэхэд хуучин загвартай үнийн шошго гарч байна. Үүнийг касс дээр гардаг үнийн шошго гаргадаг болго»): `renderLabel`, which draws the staff app's, the LAN printers' and the PC bridge's labels as ESC/POS, draws the same card instead of the old system's template (ADR-0226 #2), in Inter (`fonts-inter` in the api image). No new APK: the phone prints the bytes the server sends.
6. «Баркод шалгах» (`/catalog/scan`) opens the label sheet of the scanned product, or of every product scanned.

## Consequences

- A label printed anywhere shows the price the till charges today; a location rule changed in the office shows on labels within a minute (the book's reading).
- The staff app shows «Үнийн шошго» to the holders of the new right from its next APK; the server already lets them print.
- Prints from the office's page are still not recorded (ADR-0288 #2).

## Related

ADR-0182, ADR-0226, ADR-0286, ADR-0288.
