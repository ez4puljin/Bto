# ADR-0331: The till's fixed transfer code, read back from bank statements; a shift is closed on its own day

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-11 |
| Decider | Owner (2026-12-11 01:44 UB: «Касс бүр ээлжийн хаалт дээр зөвхөн өөрийнхөө өнөөдрийн борлуулалт харагддаг байх. Шилжүүлэг хийх утга нь {тусгай үсэг тоо орсон 4 оронтой код}{нэр} оруулдаг байх. Тухайн кодыг банкны хуулга шууд таньдаг байх») |
| Builds on | ADR-0310 (till hand-ins, `bank_statement_lines.pos_till_id`), ADR-0064 (edge shifts), ADR-0111 (payment types) |

## Context

A customer who pays a supermarket till by bank transfer writes what they like as the description, so the accountant or floor organiser chose the till of each money-in line by hand («Касс» in «Банкны хуулга», ADR-0310). A till's shift could also stay open over several days, so its close counted more than one day.

## Decision

1. **The code** (`@tugeel/shared/pos` `tillTransferCode`): four characters, letter digit letter digit, worked out from the till's id (1–1023) with a check value (one in six) and a fixed shuffle; never stored. Each till keeps its code for good (owner 2026-12-11 02:31 UB: «4 тэмдэгттэй код нь тогтмол байна. касс тус бүр дээр»; the first build changed it daily), so it can stand on a sign at the counter; «Посын тохиргоо» shows it on the till's page. Letters are only those written alike in Latin and Cyrillic (A B C E H K M P T X), digits 2–9, so a Mongolian phone keyboard types it as well and nothing reads as O/0 or I/1. One code per till, not per sale: four characters cannot name a sale, and the hand-in (ADR-0310) is per till-day.
2. **At the till**: the payment window shows the code when a (non-QPay) transfer row is added, with «код нэр» (a space between, owner 2026-12-11) as the description to write. Computed in the browser from the session's till id; the till server is unchanged.
3. **At the bank statement** (`tillOfTransferText`): on upload, a NORMAL money-in line whose description holds a code anywhere (owner 2026-12-11 «тухайн код агуулсан байвал шууд таньдаг байх»; any case, Cyrillic look-alikes read as Latin) gets `pos_till_id` of that till. Two tills' codes in one line, or none: left to the person, as before. Only new lines are marked; the person may change or clear the mark. The shift's hand-on to the company account carries no code, so it is never counted as the till's transfer twice.
4. **The shift close** names the till and the day it counts. A shift opened on an earlier business day is closed before today's first sale: the till opens on its close without «Болих» once the cart is empty.

## Consequences

- No migration. Till ids above 1023 get no code.
- A transfer booked by the bank on the next day counts in the hand-in of the line's day, as with a mark made by hand.
- The code is not a secret; it only labels the money.
