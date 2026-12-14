# ADR-0354: A confirmed till cash hand-in is changed or taken back in place, its history kept

| | |
|---|---|
| Status | Accepted (amends ADR-0310, ADR-0339, ADR-0346) |
| Date | 2026-12-14 |
| Deciders | Owner (2026-12-14 «ЗБ баталсан дүнг засах боломжтой болго. Зассанаар 100101 гүйлгээг шинэчлэгддэг байх. Түүх үргэлж үлддэг байна»; «Касс бүрийн бэлэн тушаалт 1 удаа байна»), Claude |
| Related | ADR-0333 (correction in place), ADR-0060 #7 (append-only books) |

## Decision

1. The floor organiser (`pos.handins.confirm`) changes a confirmed shift hand-in («Засах», `PUT /pos/handins/shifts/:id/cash` with a new amount and an optional reason) or takes it back (amount null, «Цуцлах»): the old voucher is reversed **on its own date** and, for a new amount, a new voucher is posted on that date into the same cash box. No day's cash moves but by the difference, and the same-day pair stays out of the journal's lists (ADR-0326/0333). Taken back, the shift is closed and unconfirmed again.
2. A cashier's typed cash (ADR-0339) already re-posts on a change; its reversal is now dated the till-day too.
3. Every change is a row of `pos_handin_changes` (migration 0203; the app role cannot update or delete it): till, day, shift or cashier, old amount and voucher, new amount and voucher (null: taken back), reason, who, when. «Тушаасан бэлэн мөнгө» shows it as «Засварын түүх» under the shift or the cashier.
4. Nothing is deleted from the books (ADR-0060 #7); a hand-in confirmed twice by mistake is taken back this way.
