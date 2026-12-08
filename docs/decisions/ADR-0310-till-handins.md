# ADR-0310: What each till handed in, against what it sold, by till and day

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-09 |
| Deciders | Owner (2026-12-09, «доор тухайн кассын тушаасан мөнгөний мэдээлэл харагддаг байна … Сарын нэгтгэлээр касс бүрийн тухайн сарын нийт зөрүү харагддаг байна. Dashboard байна»), Claude (a project thread) |
| Builds on | ADR-0064 #3 (the shift's hand-over), ADR-0169 (bank statements), ADR-0289 (the till's cash box), ADR-0300 (the till party) |

## Context

«Посын борлуулалт» shows what the tills took by kind (cash, transfer, card, credit). The owner wants under it what each till handed in, the difference by kind and in all, the month's difference by till, and a dashboard. The cash already has a hand-over voucher per shift (ADR-0064 #3): the close posts Dr POS_CASH (counted − float) on the till party, the hand-over moves it Dr cash box / Cr POS_CASH. Transfers arrive on the bank statement, closed in «Банкны хуулга хаах». The card terminal settles per terminal and day.

## Decision

1. **The unit is a till and an Ulaanbaatar day** (the bank statement and the card terminal both report per day; a shift belongs to the day it closed). A cashier filter keeps the till-days the cashier sold or closed a shift on; the money compared is the whole till-day's.
2. **Cash**: a closed shift's counted cash less the float it kept is what it hands in, shown at once. The floor organiser confirms it per shift with `POST /api/v1/pos/handins/shifts/{id}/cash` (`pos.handins.confirm`), which is the shift's existing hand-over (ADR-0064 #3): an OTHER_IN voucher into the till's or the store's cash box (ADR-0289) against POS_CASH on the till party (ADR-0300), dated the shift's day, its text «<day> <till name> - тушаасан бэлэн мөнгө» (also for the accountant's own hand-over). No second close entry is ever booked. The amount taken is kept on `pos_shifts.handover_amount` (null on older hand-overs: counted − float kept).
3. **Transfers**: a bank statement line (money in, less money out) can be marked with the till (`bank_statement_lines.pos_till_id`, no foreign key: finance does not reach the POS module). The mark is not posted and never makes a posted line «changed». The till-day's transfers handed in are its marked lines of that business date; with none and transfers sold, «Шилжүүлэг» opens the statement of the till's bank account (`pos_tills.transfer_money_account_id`, set on «Кассын тайлан»; the only active bank account when unset) for that day, or the day's statements.
4. **Card and credit**: the floor organiser types each till-day's amount (`PUT /api/v1/pos/handins/amount`, `pos_till_handins`, one row per till and day); typing is the confirmation (who, when, audited); null takes it back. Nothing is posted.
5. A kind's difference is handed in less sold, shown only once handed in is known (a kind with nothing sold counts as zero handed in). Totals sum the known differences and count the till-days still missing.
6. **«Супермаркет → Кассын тайлан»** (`/pos/handins`, `GET /api/v1/pos/handins/month`): the month's sales, days worked, daily average and total difference; each till's difference by kind; twelve months and the month's days of sales by till (stacked bars); the cashiers' days worked, shifts, sales and shift variances; the till's transfer account (`pos.manage`).
7. New permission `pos.handins.confirm`, held by FLOOR_ORGANIZER (with `pos.read`) and ACCOUNTANT.
8. Migration `0170_pos_till_handins`, additive only (ADR-0298).

## Consequences

- The floor organiser without `finance.read` cannot open the bank statement page the transfer tile leads to; the accountant marks the lines.
- The cash difference is counted cash less float kept against net cash sales: a float carried from one day to the next keeps it equal to the shift's variance.
- Card settlements arriving on the bank statement are not matched to the typed card amount; that is a later change if the owner asks.

## Related

ADR-0064, ADR-0169, ADR-0289, ADR-0298, ADR-0300, `docs/modules/pos.md`.
