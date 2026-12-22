# ADR-0386: reps no longer report collected money

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-23 |
| Decider | Owner (2026-12-23: «устга.», after an explanation of what «Цуглуулсан төлбөр» was for and that it had never been used) |
| Supersedes | ADR-0183 #5 and #6, and the result `PAYMENT` of its #2 and #7 |

## Context

A rep could report money taken at a store in the staff app; the accountant recorded or refused it on «Санхүү → Цуглуулсан төлбөр». Between the go-live of 2026-12-07 and 2026-12-22 the real system got no such report, while 622 customer payments all came from bank statements.

## Decision

1. The page «Санхүү → Цуглуулсан төлбөр», the staff app's «Төлбөр авсан» with its «Төлбөр» tab, and the routes `/rep-collections*` and `/sales-rep/collections` are removed. A phone with an older app gets an error instead of a report nobody would read.
2. A visit comes to `ORDERED`, `NO_ORDER` or `CLOSED`. The weekly round and the visit log stay.
3. Money a rep does bring in is an ordinary customer payment voucher on «Санхүү → Төлбөр», the rep chosen as «Тушаасан ажилтан».
4. No migration: the empty table `rep_collections` and the value `PAYMENT` in the check of `rep_visits` stay until a later migration drops them (removals take two pushes, ADR-0298).

## Related

ADR-0183, ADR-0298, docs/modules/finance.md, docs/modules/mobile.md.
