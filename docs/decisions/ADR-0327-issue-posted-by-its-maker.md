# ADR-0327: a goods issue is posted by its maker, to an account chosen on it

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-10 |
| Decider | Owner (2026-12-10: «Зарлага дээр бараа нэмэхдээ аль байршилаас борлуулалт хийж байгааг тохируулах боломжтой болго. Мөн Зарлага дээр данс тохируулдаг байх ёстой … нэг зарлагын баримт дээр нэг барааг давхар нэмэх боломжтой байна … Зарлага хийсэн хэн нэгэн батлахгүй шууд хадгалагддаг байх») |
| Amends | ADR-0117 #1 (the keeper's confirmation of each warehouse), ADR-0081 |

## Context

Since ADR-0117 the accountant sends an issue and each warehouse's keeper ticks and confirms their own lines before the goods leave. The owner wants the person who makes the issue to post it at once, to choose the warehouse goods leave from before adding them, and to choose the account the issue books to. One product from several warehouses on one issue already worked (owner 2026-12-08, «өөр агуулахаас нэмэх», PR 203).

## Decision

1. **«Батлах» posts at once** (`POST /issues/:id/post`, `inventory.issues.manage`, `Idempotency-Key`): a DRAFT or RETURNED issue is sent and every warehouse of it confirmed in one transaction; a SENT one has its remaining warehouses confirmed. No keeper's tick is asked; a line without a shelf leaves from the one the posting picks (ADR-0081 #4). Every warehouse must be in the caller's write scope (403 `WAREHOUSE_SCOPE`). The books, «Хүнд тооцох», supplier returns and corrections post exactly as a keeper's confirmation did. The keeper's routes stay for issues sent before; the editor no longer offers «Илгээх».
2. **The entry row chooses the warehouse** of the next lines («Барааны өөрийн агуулах» by default, the product's home). With a warehouse chosen, a scan adds to that warehouse's line of the product or makes a new line there, so one product can leave from several warehouses on one issue.
3. **«Данс» on the issue** (`goods_issues.account_code`, migration `0182_issue_direct_post`, additive): any active account of the chart that takes a line without a party or a money account (`GET /issues/accounts`, finance's `ISSUE_ACCOUNTS` hook). Empty keeps the expense type's account (ADR-0097, ADR-0106 #3). A choice gives the account its own posting key `ISSUE_ACCT_<code>` with a company rule from 2000-01-01, written for the issue's maker with `finance.settings.manage` lent for that call (as ADR-0323 lends its right), so the source still names a key and never an account (ADR-0071). The stock value's counter line books there; a supplier return keeps its payable (ADR-0305) and shows no choice. A correction copies the parent's account. The account of a document with a posted part is fixed.

## Consequences

Goods leave the moment the issue's maker presses «Батлах»; nobody at the warehouse checks them first. The «Батлах хүлээж буй» list empties as old sent issues are posted or confirmed.

## Related

ADR-0081, ADR-0117, ADR-0097, ADR-0106, ADR-0305, ADR-0323, `docs/modules/inventory.md`.
