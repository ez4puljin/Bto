# ADR-0339: A cashier's handed-in cash typed by hand posts its cash receipt at once; the hand-in posting is set on «Посын тохиргоо»

|           |   |
| --------- | - |
| Status    | Accepted (builds on ADR-0310, ADR-0064 #3, ADR-0289, ADR-0300) |
| Date      | 2026-12-11 |
| Deciders  | Owner (2026-12-11 «ээлжийн хаалт дээр бэлэн мөнгө оруулаагүй үед эрхтэй хүн тушаасан дүнг гараар оруулах боломжтой байна. Бэлэн мөнгө орлого бичилт шууд хийгддэг байна. Кассын тушаасан бэлэн мөнгө хэрхэн … автомат хийгдэхийг тохируулдаг байна»), Claude |

## Context

ADR-0310 counts a till-day's cash from the shifts closed that day. Before ADR-0331 a till's shift could stay open for days (on live, Пос1's shift opened on 2026-12-07 closed on 2026-12-09 for three days of sales by several cashiers), so those days show no cash at all («Оруулаагүй»), and nothing lets anyone record what each cashier actually handed in or book it.

## Decision

1. **Typed by cashier, till and day.** `pos_cash_handins (till_id, day, cashier_user_id)` (migration `0190`) holds the amount, the voucher it posted, who typed it and when, who changed it last and when. `PUT /pos/handins/cash` takes whole tugrik (a positive integer) or null; only for a cashier with a sale at that till that day. The right is the new `pos.handins.cash` (ACCOUNTANT by default; ADMIN has every right).
2. **Posted at once.** Saving posts the cash receipt voucher in the same transaction, the same voucher a confirmed shift gets (`PosShiftsService.handinVoucherInTx`): OTHER_IN into the till's hand-over box (else the store's, ADR-0289), dated the day typed for, text «<day> <till> - тушаасан бэлэн мөнгө», on the till party (ADR-0300), collected by the cashier. A changed amount cancels the voucher and posts the new one (the books stay append-only); null cancels it and removes the row. The same amount again does nothing.
3. **Counted with the shifts.** A till-day's handed-in cash is the shifts' counts plus the typed amounts; it is unknown while a shift of the day is open, or when a cashier sold that day with neither a shift nor a typed amount. Each till-day lists its cashiers (`cashiers`), with their cash sales and whether a shift of theirs is in the day; the screen offers the input to those without one.
4. **The posting is set in one place.** «Посын тохиргоо» gets the card «Тушаасан бэлэн мөнгөний бичилт»: the box (the store's; a till's own stays on its page and is listed), the account on the other side (`pos_settings.handin_gl_account_id`, null = the POS_CASH role's account, as before), the party, the text and when it is written. The chosen account applies to confirmed shifts and typed amounts alike.
5. **Transfer, card and credit by cashier too** (owner 2026-12-11 08:00 UB, card «Кассчин бүрээр»; «Гол касс бүрийн тушаах болон тушаасан нийт зөрүүг гаргах»). On a till-day worked by several cashiers each cashier gets their own card: «Тушаах» (their own sales by kind), «Тушаасан», and «Нийт зөрүү». The floor organiser types each cashier's transfer, card and credit (`pos_cashier_handins (till_id, day, cashier_user_id, kind)`, migration `0191`, through `PUT /pos/handins/amount` with `cashierUserId`; no entry, audited, only a cashier with a sale there that day). The till-day's figure for a kind is: the statement's marked transfers if any; else the sum of the cashiers' typed amounts once every cashier who sold that kind has one; else the old per-till typed amount (`pos_till_handins`). A cashier alone on the till-day takes the till's figures as before; a kind the cashier did not sell counts as zero. Under a cashier filter the figures are that cashier's.

## Consequences

- An account other than POS_CASH's leaves the shift closes' POS_CASH debit uncleared; the card says so.
- The hand-over on shift close still waits for «Батлах»; writing it at the close itself (no confirmation) was not built: the till's sync would need a staff context for the voucher.
