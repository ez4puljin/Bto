# ADR-0325: A bank line of a day the opening holds is taken back on its own day

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-14 (drafted 2026-12-10, PR 174) |
| Decider | Owner (2026-12-10: «12/4 банкны хуулга бүрэн устга. 12/6 эрхэтийн бүх дансний эцсийн үлдэгдэл дахин шалгаж bto дээр 12/6 эцсийн үгдэгдлээр оруул.»; 2026-12-14: «хуулгын гүйлгээг устга. дансны хуулгыг ч устга. 12/4 өдрөөр хоосон болго») |

## Context

The books start from Erkhet's closing balances of 2026-12-06, and the opening tie-out (ADR-0297) keeps every account × party balance of that day equal to Erkhet's. On 2026-12-08 the bank statements of 2026-12-04 were uploaded and written to the books: 47 lines dated 12-03 and 12-04, money the opening already holds. A line is taken back by its document's reversal dated today (ADR-0169 #7). Dated today, the original stays in the balances of the opening day: the tie-out then corrects the opening by the line's amount, and today's balance is wrong by the same amount the other way. No order of the two steps gives right books.

## Decision

1. **A bank statement line whose day is not after the live opening's day is taken back on its own day.** `BankStatementsService.reverseLine` asks `JournalService.openingDay()` (the accounting date of the newest live `FIN.OPENING` document) and, for such a line, passes the line's `business_date` as the reversal's accounting date to `PaymentsService.voidInTx` / `JournalService.reverseManualInTx` (`reversalDayOfLine`). The original and its reversal then cancel within the day, the balances of the opening day stand as if the line had never been written, and the statement can be deleted.
2. **A manual entry of such a day reversed by hand** (`reverseManualInTx` without a date) is taken back on its own day too: on 2026-12-11 a manual entry dated 2026-12-04 moved two of those lines' payments between a partner's two cards, and it must leave with them.
3. Every other line, and every other reversal in the system, stays dated today (ADR-0169 #7, ADR-0233): the rule is only for a day that belongs to the books before the opening.
4. The core's rules hold as they are: a reversal is never dated before its original, and a closed month refuses it.

## Consequences

A statement uploaded by mistake for a day before the opening is removed without a trace in any balance: take its lines back, then delete it. Both halves share the day, so the ledger reports and «Гүйлгээ» leave the pair out (ADR-0326). No schema, route or contract change.

## Related

ADR-0169, ADR-0233, ADR-0297, `docs/modules/finance.md`.
