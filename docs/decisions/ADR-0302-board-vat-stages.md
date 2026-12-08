# ADR-0302: A board's VAT stage says whose receipt it issues; an order sold on one VAT stage never enters another

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-08 |
| Deciders | Owner (2026-12-08, «Бай/РД борлуулалт шат захиалга очиход байгууллага РД оруулж нөаттэй баримт хэвлэгддэг байх. Бэлэн НӨАТ-тэй шат дээр ирвэл хувь хүний нөаттэй баримт хэвлэгддэг байх. Ямар ч баримт энэ 2 шатын аль нэг дээр очсон бол нөгөө шат руу шилжих буюу давхар нөаттэй баримт гарахаас сэргийлэх»), Claude (a project thread) |
| Amends | ADR-0185 #3 and #4 (a stage may choose the receipt's buyer instead of the customer's record), ADR-0129 (VAT stages side by side are stepped over) |

## Context

The pipeline «Бэлэн борлуулалт» has two neighbouring stages after picking: «Бай/РД борлуулалт» (organisations, by their register number) and «Бэлэн НӨАТ-тэй» (citizens). Until now only the second sold, and the type of its receipt came from the customer's record (ADR-0185 #4): a wholesale customer recorded as a company got an organisation's receipt even when a citizen paid, and there was no way to give an organisation's receipt to a buyer not registered as a customer. Nothing stopped a card sold on one VAT stage being dragged to the other (since 2026-12-08 a sold card only moves, but the rule was not stated and the board-wide "move anywhere with a notice" work was in flight).

## Decision

1. **`sales_stages.ebarimt_buyer`** (`CUSTOMER` default, `CITIZEN`, `ORGANIZATION`; migration `0164_ebarimt_stage_buyer`, additive), set in the stage dialog under «e-Barimt гаргах» («Хэний баримт»); kept `CUSTOMER` on a stage without the switch.
2. **An organisation's stage asks for the register number at the move.** The board opens «Байгууллагын НӨАТ баримт»: the user types the number (7 digits, a citizen's 2 letters and 8 digits, or a TIN), «Шалгах» shows the name from the tax office's lookup (`GET /sales-orders/ebarimt-buyer?no=`), and the move sends `ebarimtBuyerNo`. The api looks the number up again before its transaction (`SalesEbarimtBuyerFlowService` → `EbarimtApiGateway.lookupTaxpayer`), with the till's rule moved into `@tugeel/shared/taxpayer` `findTaxpayer` and used by both the store edge and the centre (one lookup, ADR-0065 #8). A move without the number is refused `EBARIMT_BUYER_REQUIRED`; an unknown number `EBARIMT_TAXPAYER_NOT_FOUND`; the lookup away `EBARIMT_LOOKUP_UNAVAILABLE` — the card does not move. A batch cannot move onto such a stage (no number).
3. **The choice travels by value** (`SaleSnapshot.ebarimtBuyer`) and is kept on the invoice (`invoices.ebarimt_buyer`, `ebarimt_buyer_tin`, `ebarimt_buyer_name`, a CHECK ties them), so «Дахин бэлтгэх» builds the same receipt. ORGANIZATION → B2B on that TIN and name; CITIZEN → B2C without a consumer number, whoever the customer is; null → the customer's record as before. A credit order still gets no receipt (ADR-0185 #4).
4. **One VAT receipt per order, for everyone** (`sales.orders.moveAny` too): a sold order moved onto a VAT stage other than the one it was sold on is refused `EBARIMT_STAGE_LOCKED` (409) with both names. The stage it was sold on is the move written in the sale's transaction (same `now()` as `delivered_at`). Moving it elsewhere and back onto its own stage only moves it.
5. **VAT stages side by side are alternatives** for the one-stage-at-a-time rule: the server and the board skip the other VAT stages when they count the distance, so «Бэлдсэн» → «Бэлэн НӨАТ-тэй» and «Бай/РД» → «Ачигдсан» are one step.

## Consequences

The owner's two stages issue the receipts they are named for; no order can get two. A receipt for a buyer who is not the order's customer is now possible on purpose (the receipt list shows the buyer's name). The lookup needs the centre's Mongolian line (the store PC has it); when the internet is down the organisation's stage refuses and the user sells on the citizen's stage. Data: on the real system stage 43 is switched to SALE with «e-Barimt гаргах» and ORGANIZATION, stage 44 to CITIZEN, by the owner's request.

## Related

ADR-0065, ADR-0129, ADR-0185, ADR-0284; `apps/api/test/integration/ebarimt-board-stages.int-spec.ts`.
