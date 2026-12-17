# ADR-0374: A receipt's note discount may be reckoned on the lines before their own discounts

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-17 |
| Decider | Owner (2026-12-17, on receipt 293, Бийм трейд's note №3А220056: «сонгосон бараануудын хөнгөлөлт тооцоогүй нийт дүнгээс хувь хөнгөлт бодсон … орлогоны цонх дээр энэ падааны хөнгөлөлтийг хийх боломжтой болго»); the switch's place and wording are Claude's |
| Amends | ADR-0103 (the NOTE discount was always taken on what the lines keep after the LINES discounts) |

## Context

ADR-0103 takes every LINES discount first and the NOTE discount on what the priced lines keep. Some suppliers reckon their «Нийт урамшуулал» on the note's gross instead: lines 5,478,000, product discounts 501,600, «Нийт урамшуулал 10%» 547,800 (of 5,478,000), payable 4,428,600. Bto made it 497,640 (of 4,976,400), 50,160 short of the note.

## Decision

1. `goods_receipt_discounts.on_gross` (migration 0227, boolean, default false; CHECK: only a NOTE discount may set it). Existing receipts keep their numbers.
2. `allocateReceiptDiscounts` (`@tugeel/shared/inventory`): a NOTE discount with `onGross` takes its base from the priced lines' own amounts and spreads by them; LINES still first; a line's discounts together may still not exceed its amount.
3. The api takes and returns `onGross` on every discount (request, detail, costing); a LINES discount with it is refused (422). Revisions and re-costings carry it.
4. The receipt window: the NOTE form and the NOTE row have the switch «Барааны хөнгөлөлтөөс өмнөх дүнгээс бодох»; a read-only row says «Падааны нийт дүн (барааны хөнгөлөлтөөс өмнө)». The party ledger's discount breakdown names it too.
