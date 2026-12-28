# ADR-0423: another company's account stays in the books and out of the party report and the tie-out

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-28 |
| Decider | Owner (2026-12-28 «310104 данс харагддаггүй байхгүй болго. Эрхэт тулгалтаас эхний үлдэгдэл оруулж ирдэггүй болго»; asked what happens to the balance on it, chose «Зөвхөн тайлангаас нуух») |
| Migration | none |
| Amends | ADR-0297 #2 (what the opening tie-out compares), ADR-0133 (the receivables and payables report) |

## Context

310104 «Компанид өгөх өглөг Хархорин» is the payable of Kharkhorin, a separate company with its own
books. It came with Erkhet's closing balances of 2026-12-06 (679.2M₮ net over 230 suppliers), and
because Kharkhorin still works in Erkhet, the nightly tie-out kept changing it. In «Авлага өглөгийн
тайлан» it stood beside Mörön's payable and swelled each supplier's total. After go-live 364.8M₮ of
real bank payments were booked on it, so it cannot simply be taken away.

## Decision

1. `OTHER_COMPANY_ACCOUNT_CODES` (`@tugeel/shared/finance`) names such accounts: today 310104.
2. The receivables and payables report never shows them: not as rows, not in the totals, not when
   picked, not among the accounts to pick, and not among a line's counter accounts. Its Excel follows.
3. The Erkhet opening tie-out neither compares nor corrects them (as 150101). What the opening put on
   them stays; nothing more comes in from Erkhet, and a misread sum of theirs stops no run.
4. Nothing in the books moves. The trial balance, the statements, the journal, the chart of accounts
   and the supplier report still have the account, and the accountant can still post to it.

## Rejected

- Taking the opening off through 390101 and moving the payments to 310101: the paid suppliers would
  look overpaid by the whole amount.
- Merging it into 310101: two companies' payables to 113 suppliers would become one number.

## Consequences

The party report's total is smaller than the payable group of the trial balance by the balance of
310104. When Kharkhorin's own Bto takes its payable over, the account is emptied there and this list
can go.
