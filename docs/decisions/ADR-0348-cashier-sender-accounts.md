# ADR-0348: A cashier's transfer hand-in comes from the statement by their own sender account

|           |   |
| --------- | - |
| Status    | Accepted (builds on ADR-0310, ADR-0331, ADR-0339 #5, ADR-0346) |
| Date      | 2026-12-12 |
| Deciders  | Owner (2026-12-12 17:16 UB «Касс бүр 5916280606 данс руу өөрийн ээлжийн шилжүүлгэ тушаадаг. Банкны хуулганы зөвхөн энэ дансны тохиргоо дотор касс бүрт шилжүүлэг тушаадаг данс бичиж тохируулдаг болгох … энэ дансаас мөнгө орж ирсэн үед тухайн өдрийн кассын тушаасан шилжүүлэг дээр … дүн нь автомат бөглөгддөг байх. Хуулга орж ирээгүй үед ЗБ гараар … шилжүүлэг дээр дүн бичих боломжтой байна. Бичсэн дүнгээр зөрүү нь тооцогддог байна.»), Claude |

## Context

Customers pay the supermarket's cashiers by bank transfer; each cashier sends the day's transfer takings from their own bank account to the company account (5916280606). The statement shows the sender's account in «Харьцсан данс» (e.g. «БАТЦЭЦЭГ-с / 5890546593»). The till transfer code of ADR-0331 is not written by the cashiers, so the accountant had to pick the till on every line, and on a till shared by several cashiers the transfer is per cashier (ADR-0339 #5).

## Decision

1. **Setting.** «Банкны хуулга хаах → Тохиргоо» has a card «Кассчдын шилжүүлэг тушаадаг данс»: choose the company bank account, then a row per cashier and sender account number (digits only, 6–30; a number belongs to one cashier of that account; a cashier may have several). Table `bank_cashier_accounts` (finance, migration `0197`, additive), saved whole per bank account with an audit row; reading `finance.read`, saving `finance.journal.manage`; the cashiers come from the till's list (`pos.read`).
2. **Matching, at read time.** A NORMAL money-in line of that account's statement, with no till chosen, whose counterpart (digits only) equals a sender account or ends with it, is that cashier's transfer (`posCashierUserId` on the line view; nothing is stored on the line, so a setting added later applies to statements already uploaded). A line with a till chosen by hand or by the ADR-0331 code stays the till's. Nothing is posted from it.
3. **Day.** The cashier's working day is the transfer's Ulaanbaatar time less 6 hours: a transfer at 22:06 counts for that day, one at 01:30 for the day before.
4. **Several transfers** of a cashier on a day are summed (money in only).
5. **Till.** The amount goes on the till the cashier sold at that day; with several, the one where they took the most by transfer (then the most sales); on their other tills that day their transfer is 0 unless typed. A cashier who sold nowhere that day has it on no till.
6. **Precedence.** For that cashier and till-day the statement's amount wins over the transfer the floor organiser typed (ADR-0339 #5); before the statement arrives the typed amount is the hand-in and the difference follows it. Alone at the till, the till's own marked lines (ADR-0310) add to it.

## Consequences

- The accountant sets the sender accounts once; transfers then fill «Посын борлуулалт» by themselves as statements are uploaded.
- A cashier who sends from someone else's account is not recognised; the line stays for a till to be chosen, or the amount is typed.
- Removing a sender account takes its lines back off the cashier's hand-in (read time).
