# ADR-0409: an order may be urgent and may have a promised hour; late is measured from them

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-27 |
| Decider | Owner (2026-12-26 «Үргэлжлүүл», on the second proposal of the study «Агуулахын ахлах захиалга удирдахад одоо байгаа сул талыг судалж сайжруулах санал гарга»); the hours, the rights and the sort are Claude's defaults, told to the owner |
| Amends | ADR-0388 (what «Хоцорсон» counts and whom to prepare first), ADR-0132 (the order of the keeper's list) |

## Context

- An order had only a delivery day, by default the day it was entered. Every unfinished order became late at midnight, one entered at 23:00 too, so «Хоцорсон» said nothing.
- Urgency was typed into the note («яаралтай») where nothing sorted by it.
- The keeper's list in the staff app put the newest order of a day on top, against the lead's list.

## Decision

1. **Two facts on the order:** `urgent` and `promised_at` (migration `0256_order_priority`, only adds). Quick choices: today or tomorrow, by 12:00 or by 18:00 (`promiseChoices`); a passed hour is not offered. The api takes any time to come up to 60 days ahead.
2. **Due** (`orderDueAt`, shared): the promised hour; without one, 24 hours after the confirmation (the entry while unconfirmed), and not before the delivery day ends. **Late** is an order still waiting or being prepared after that. A packed order is not late in the overview.
3. **The order of the work** (`byUrgency`): urgent, then due, then the longest wait. The overview's lists and `GET /sales-picks` use it; the server sorts, so the phones already installed follow. A batch with an urgent order goes first. A board's column keeps its own sort with the urgent on top. Urgent counts only until the order is sold, moved or cancelled.
4. **Who:** `PATCH /sales-orders/:id/priority` for a holder of `sales.orders.pickLead`, `sales.orders.manage` or `sales.orders.moveAny` who sees the order. A rep sets both while sending an order from the staff app; one sent late from a phone without the network may name an hour already past.
5. A change is a version of the order's history and an audit row. It does not touch `updated_at`, so nobody's open edit is refused for it.

## Consequences

- An order for a later day is not late by waiting.
- «яаралтай» in a note is still only a note: nothing reads it.
- The app's buttons need a new staff APK; the browser version has them at once.

## Related

ADR-0388, ADR-0399, ADR-0404, ADR-0132, ADR-0280; `docs/modules/sales.md`.
