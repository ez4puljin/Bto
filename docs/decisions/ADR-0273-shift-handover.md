# ADR-0273: «Ээлжийн үнэлгээ»: the sellers' evening counter photos and the 16:00 handover review

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-02 |
| Decider | Owner («Худалдагч бүр ажилтны апп ашиглан орой бүр өөрийн тасгийн лангууны зурагнуудыг дардаг байх … 16 цагт ээлж солигддог. Энэ үед заалны зохион байгуулагч … ээлж өгч буй хүнд үнэлгээ өгдөг … Үнэлгээ өгсөн байдлыг худалдагч өөрийн ажилтны апп-аар харах … ЗБ үнэлгээ өгөхдөө баримтжуулж зураг дарж оруулах боломжтой (заавал биш)») |

## Context

Builds on ADR-0271. The store's sellers change shift at 16:00 every day; the floor organiser (ЗБ) rates the one handing over on product facing, fullness, the right order, stock, manner, dress, the price labels and the counter's tidiness. Each seller photographs their counter every evening. The seller sees their reviews; the ЗБ may add photos as evidence. The coordinator asked for the criteria to be editable and the ЗБ's warnings to cover the reviews.

## Decision

1. **Kinds of photo.** `facility_photos.kind` is `CLEANING` (a cleaner's task, ADR-0271), `SHELF` (a seller's counter) or `REVIEW` (the ЗБ's evidence). The same camera-only flow and the same server stamp (date and time, then «Лангууны зураг · name»); `task_id` only for `CLEANING`; `review_id` only for `REVIEW`. The ЗБ sees and rates shelf photos on the day sheet like cleaning photos; evidence photos are not rated and not on the sheet.
2. **No department entity.** A shelf photo belongs to the seller who took it: Bto has no «тасаг» table, and the owner's ask is per seller.
3. **Who is a seller.** The holders of the new right `facility.shelf.photos` (system role SELLER «Худалдагч», or a position that ticks it), the admin-only holders left out; the ЗБ never reviews themself.
4. **The review.** `facility_shift_reviews`: one per seller and day (Ulaanbaatar), a note ≤ 300, who and when; `facility_shift_review_scores`: one «Сайн/Дунд/Муу» per active criterion, every active criterion required. Saved again the same day it replaces the scores and the note (audited with the before); a past day is read only. Evidence photos are uploaded first as `REVIEW` and attached by id when the review is saved (only the ЗБ's own of today, not yet attached).
5. **Criteria.** `facility_review_criteria` (name, order, active), seeded with the owner's eight: Барааны өрөлт, Барааны дүүргэлт, Зөв захиалга хийсэн эсэх, Нөөц, Харилцаа хандлага, Хувцаслалт, Үнийн шошго бүрэн зөв эсэх, Тасгийн цэвэр цэмцгэр байдал. `facility.settings.manage` adds, renames, reorders and archives them; a past review keeps its scores and names.
6. **Warnings.** `GET facility/status` adds, for the ЗБ, the sellers not yet reviewed today and `handoverDue` from 16:00; for the seller, today's shelf photos, `shelfDue` from 18:00 when there is none, and whether they were reviewed. The home card and the menu counts show them until done.
7. **Rights on routes.** `@RequirePermission` requires every right it lists, so the routes open to any one of several rights (`setup`, `POST photos`, `photos/mine`, `handover/criteria`) are `@Authenticated()` and check «any of» in the controller; `POST photos` checks the kind's own right in the service.

## Consequences

- Migration `0143_facility_handover`: the column `kind`, `task_id` nullable, `review_id`, three tables, the eight criteria; `app` may not delete criteria or reviews, and may delete a review's scores only to rewrite them.
- The sellers need the right: the owner gives positions «Худалдагч» the SELLER role or ticks `facility.shelf.photos`. A new staff APK carries the screens.
- The 16:00 and 18:00 hours are constants (`FACILITY_HANDOVER_HOUR`, `FACILITY_SHELF_HOUR`) until the owner asks to set them.

## Amendment 2026-12-02 (owner: the cleaning photos' own menu)

- The ЗБ rates cleaning photos in «Цэвэрлэгээний зураг» (a day, one cleaner or all), no more on «Орчны хяналт», which keeps only the readings; the seller's shelf photos are rated on the handover screen of that seller (`GET handover/shelf`). `unratedPhotos` counts CLEANING photos only.
- `facility.checks.record` may add, rename and archive cleaning tasks (`POST/PUT tasks` take record or settings); the points stay with settings.
- `GET cleaning/month` feeds the web's printable month table «Хүний нөөц → Цэвэрлэгээний үнэлгээ»; a day's grade there is the average of its ratings (Сайн 2, Дунд 1, Муу 0), the score Сайн 100 %, Дунд 50 %, Муу 0 %.
