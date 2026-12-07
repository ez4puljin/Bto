# ADR-0300: The till's cash and card may stand on party accounts (120104 / 120105) through a till party

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-07 |
| Deciders | Owner (2026-12-07 11:21 UB: «120104 кассын бэлэн мөнгөний орлого нь энэ данс байх. 120105 - Кассир посын борлуулалт (Картын тооцоо). 740101 Кассын зөрүү нээж холбо»; cards «Зөвхөн 120104, 120105» and «Нэг ерөнхий харилцагч»), Claude (a project thread) |
| Amends | ADR-0064 #2 and #3 (the shift's close and hand-over), ADR-0109 (credit sales at the till) |

## Context

On the first day of real use the live chart (Erkhet's) had no account for POS_SALES, POS_CASH, CARD_CLEARING or CASH_VARIANCE: three credit sales were refused (fixed by mapping POS_SALES to 510101 and replaying them), and every shift close would have been refused. The owner wants the till's cash on 120104 «Кассир бэлэн борлуулалт» and its card takings on 120105 «Кассир посын борлуулалт», the accounts Erkhet uses. Both are receivable accounts kept by party (their opening balances stand on parties, and the nightly tie-out of ADR-0297 compares them per party). The façade that posts a shift's close (`postEntryInTx`) refuses a line on a party account (no open item without the intake), and the hand-over voucher named no party.

## Decision

1. **A till party.** `pos_settings.till_party_customer_id` (migration 0163, «Пос → Тохиргоо → Кассын мөнгөний харилцагч») names the customer whose party the till's cash and card stand on. The owner chose one general party, «Хаалт хийх харилцагч» (customer code 30000), not one per cashier.
2. **The close through the intake.** When a till party is named, the close's POS_CASH and CARD_CLEARING lines carry it and the entry is posted through the intake as a JOURNAL document `BTO.POS_SHIFT` (source BTO / POS_SHIFT / the shift's id, numbered by the core in the JOURNAL series); the other lines are as before (ADR-0064 #2). It still reads as `AUTO_POS_SHIFT`. Without a till party the close stays a façade entry.
3. **The hand-over** (ADR-0064 #3): the OTHER_IN voucher's line on the POS_CASH account carries the till party too, so the cash leaves the same party's account.
4. **Credit sales with a cash or card part** (ADR-0109): the invoice's (credit note's) POS_CASH / CARD_CLEARING line carries the till party too. The intake's class rules of ADR-0072 #1 count only the document's own party: a control line of another party (named on the line) is its own open item beside the customer's receivable and never settles. The invoice's open amount follows only its customer's item.
5. **Refused, never jammed.** A close, sale or return whose POS_CASH or CARD_CLEARING account is kept by party while no till party is named is refused `POS_TILL_PARTY_MISSING` (it waits in «Татгалзсан баримт» for a replay) instead of failing the till's whole batch with the core's error.

## Consequences

- On the live system: set the till party first, then give 120104 the role POS_CASH and 120105 CARD_CLEARING; then replay the refused closes.
- Amends ADR-0072 #1: AR_INVOICE / AP_BILL / AR_CREDIT / AP_CREDIT count the document's own party's control lines; another party's control lines are allowed when they do not settle.
- The till party's open items on 120104 / 120105 are not allocated against each other (a close's debit, a hand-over's credit); the account and the party balance are right, the items stay open.

## Related

ADR-0064, ADR-0072, ADR-0109, ADR-0297, docs/modules/pos.md.
