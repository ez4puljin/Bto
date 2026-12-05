# ADR-0288: The products whose price changed, their labels and the morning notice

|           |                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                                          |
| Date      | 2026-12-05                                                                                        |
| Deciders  | Owner (2026-12-05: «үнийн өөрчлөлттэй барааны жагсаалт огноогоор шүүгдэж харагддаг байх ба худалдагч бүр үнэ өөрчлөгдсөн барааны үнийн шошго Ажилтны аппаар хэвлэсэн байх ёстой. Эрх бүхий хүмүүс мэдэгдэл авдаг байх. Өчигдөр 200 барааны үнэ өөрчлөгдснөөс 100 барааны үнийн шошго хэвлэгдээгүй гэх мэт»), Claude |
| Relates   | ADR-0246 (`base_price_events`), ADR-0286 (supplier markup rules), ADR-0287 (automatic prices, `PriceChangesService`), ADR-0226 (price labels), ADR-0062 (the staff inbox) |

## Context

Since ADR-0287 a goods receipt changes selling prices by itself. The shelf then carries the old
label until a seller prints a new one, and nobody could see which labels were still old: a label
print left no trace (ADR-0226 stored only a station's job, never its products).

## Decision

1. **One record of a price change.** The list reads pricing's `base_price_events` only through
   `PriceChangesService.list` (ADR-0287 #5): real changes of the base selling price, whatever
   caused them (a receipt, a new product, a changed rule, Erkhet, a person). Printing keeps no
   copy of them.
2. **A label print is recorded.** `price_label_prints` (printing, migration 0157; append-only for
   app) gets one row per product of a print: the till, the price printed, the copies, who and
   when. The phone's Bluetooth print is recorded when the api hands the bytes over (the phone
   prints them itself; this also covers the installed app); a station's print is recorded with its
   job and counts once the job is DONE. Recording never stops a print: a failure is logged.
3. **Printed or not.** A product's newest change in the asked days is PRINTED when a label of it
   left a printer after the change's moment, at any till; PENDING otherwise; NOT_SOLD when no
   active till sells and prices it today (no label is needed). `GET /price-labels/changes?dateFrom&dateTo`
   (at most 92 days, right `pricing.labels.followup`) answers the rows and the four counts; the web
   page is «Үнэ → Үнийн өөрчлөлт» (`/pricing/changes`). `GET /price-labels/pending?tillId` gives a
   seller the till's waiting products of the last 14 days at the till's prices; the staff app's
   «Үнийн шошго» lists them with «Бүгдийг нэмэх».
4. **The morning notice.** The worker's `notifications.labelFollowUp` (08:30 Ulaanbaatar) counts
   yesterday's changes and tells every active holder of `pricing.labels.followup` «N барааны үнэ
   өөрчлөгдсөн, M барааны шошго хэвлээгүй» when M > 0: one row per day and person in
   `user_price_notifications` under the key `labels:<day>` (kind `PRICE_LABELS` in the inbox). The
   web opens that day's waiting list, the staff app «Үнийн шошго».
5. **The right** `pricing.labels.followup` is new; POS_SUPERVISOR and FLOOR_ORGANIZER hold it by
   default, an admin ticks it on any position.
6. **Dependencies.** notifications → printing, only for `LabelFollowUpService.countsOn`.

## Consequences

- Labels printed on A4 from the office's «Үнийн шошго» page are a browser print and are not
  recorded; the follow-up is about the supermarket's 80 mm labels.
- A Bluetooth print that the printer then fails still counts as printed: the phone does not
  report back. A seller who sees a failed print prints again; the list cannot tell.
- Labels are per till price, the list is per product: a print at any till marks the product.

## Related

docs/modules/printing.md §7, docs/modules/notifications.md, docs/architecture.md §4.
