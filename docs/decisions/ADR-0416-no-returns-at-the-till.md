# ADR-0416: No till takes a return; the floor organiser does it in Bto

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-28 |
| Decider | Owner (2026-12-28: «Кассууд дээр буцаалт цэсийг мөсөн арилга. Ямар ч касс буцаалт хийхгүй зөвхөн ЗБ web-ээр хийнэ») |
| Amends | ADR-0104 (returns by receipt number at the till), ADR-0142 (a scanned receipt opens its return), ADR-0350 (the sales the office leaves to the till) |

## Context

Two places took goods back: the till («Буцаалт», F4, cash out of the drawer) and the office («Супермаркет → Супермаркетын буцаалт», ADR-0350). The owner wants one, in the hands of the floor organiser.

## Decision

1. **The kiosk has no return**: no menu item, no F4, no dialog. A scanned receipt barcode tells the cashier where returns are done.
2. **The edge refuses** `GET /returns/sale` and `POST /returns` with 403 `POS_TILL_RETURNS_OFF`, so a kiosk page still open from before cannot return either. The replay of a return already done answers its receipt.
3. **`EDGE_TILL_RETURNS` (default false)** keeps the code reachable for the integration suites, which alone turn it on; it is not in the compose file and is not a setting for the store.
4. **The centre still accepts RETURN documents**: one may wait in an edge's outbox, and past returns stay in the lists, the day summaries and the figures.
5. **The office no longer sends anyone to the till**: a sale it cannot return says so and stops there.

## Consequences

- A sale paid partly on credit, with a voucher, with the bonus card or holding an expiry offer can be returned nowhere until the office learns it (ADR-0350 blocks them). The owner was told and has the choice in front of them.
- The till corrected the VAT receipt by itself (`inactiveId`, ADR-0065); the office does not (`receipt_state` PENDING, ADR-0350 phase 2), so after a cash return the receipt is corrected by hand. Same choice.
- A till's `return_window_days` (ADR-0289) no longer decides anything there.
- No migration.

## Related

ADR-0065, ADR-0104, ADR-0142, ADR-0289, ADR-0350, ADR-0364, `docs/modules/pos.md`, `apps/api/test/integration/pos-till.int-spec.ts`, `apps/web/src/pos/kiosk-tools.test.tsx`.
