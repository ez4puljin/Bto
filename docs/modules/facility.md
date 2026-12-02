# Module: facility («Орчны хяналт», ADR-0271, ADR-0273)

The floor organiser's daily check of the store's chillers, freezers and hall, the cleaners' camera photos stamped with the server's date and time, and the organiser's ratings of them; the sellers' evening counter photos and the organiser's 16:00 handover review of each seller (ADR-0273). Imports identity only (files, names, audit); nobody imports it.

## Tables (migrations `0140_facility`, `0143_facility_handover`)

| Table | What |
|---|---|
| `facility_points` | A thing read once a day: `kind` CHILLER, FREEZER, HALL_TEMP, HALL_HUMIDITY; `name`; `min_value`/`max_value` NUMERIC(5,1), either open; `sort_order`; `active`. Seeded with the paper sheet's 6 chillers (+1…+5), 10 freezers (≤ −18), the hall (+18…+22 °C, 40…60 %). |
| `facility_cleaning_tasks` | What a photo is of; seeded «Шал угаалт», «Гадаргуу арчих», «Хог хаягдал». |
| `facility_readings` | One per (`check_date`, `point_id`): `value`, `out_of_range` (the standard when typed), `note`, who and when. |
| `facility_photos` | `check_date` (the server's Ulaanbaatar day), `kind` CLEANING/SHELF/REVIEW, `task_id` (CLEANING only), `review_id` (REVIEW only, set when the review is saved), `file_id` (a `facility.cleaning_photo`), `taken_at` (the server's clock: the stamp), `device_taken_at`, `rating` GOOD/FAIR/POOR with note, who and when, `purged_at`. |
| `facility_review_criteria` | The handover's criteria: `name`, `sort_order`, `active`; seeded with the owner's eight. |
| `facility_shift_reviews` | One per (`review_date`, `seller_id`): `note`, `reviewed_at`, `reviewed_by`. |
| `facility_shift_review_scores` | (`review_id`, `criterion_id`) → `rating` GOOD/FAIR/POOR; rewritten when the day's review is saved again. |

DELETE and TRUNCATE are revoked from `app` (the scores: TRUNCATE only). The store seed copies the points, tasks and criteria (seeded) and leaves the readings, photos and reviews empty.

## Rights

`facility.checks.record` (the ЗБ, system role FLOOR_ORGANIZER), `facility.photos.take` (system role CLEANER), `facility.shelf.photos` (system role SELLER, ADR-0273), `facility.settings.manage` (ADMIN). `@RequirePermission` needs every listed right, so the routes open to any one of several are `@Authenticated()` and check «any of» in the controller.

## Routes (`/api/v1/facility`)

| Route | Right | What |
|---|---|---|
| `GET setup?includeArchived=` | any of the three | points and tasks |
| `GET status` | signed in | `missingReadings`, `readingsTotal`, `unratedPhotos` (last 7 days), `tasksWithoutPhoto`, `myPhotosToday`; `sellersTotal`, `sellersNotReviewed`, `handoverDue` (from 16:00); `myShelfPhotosToday`, `shelfDue` (from 18:00), `reviewedToday`; zeros without the rights |
| `GET day?date=` | record | the day's points with readings, tasks with photo counts, photos oldest first, the counts; a future day is 422 |
| `PUT day/:date/readings` | record | `{ readings: [{ pointId, value, note? }] }`, today only (else 422 `date` `today`) |
| `POST photos` | the kind's right, `Idempotency-Key` | `{ fileId, kind?, taskId?, deviceTakenAt? }` (`kind` CLEANING by default, needs `taskId`; SHELF; REVIEW for the ЗБ): the caller's own `facility.photo_upload`; stamps, keeps ~100 KB at 1024 px, lets the upload go → 201 photo |
| `GET photos/mine?date=` | take or shelf | the caller's cleaning and shelf photos of the day |
| `GET photos/:id` | record | one photo |
| `PUT photos/:id/rating` | record | `{ rating, note? }` within 7 days (else 422 `id` `rateWindow`) |
| `POST points`, `PUT points/:id`, `POST tasks`, `PUT tasks/:id` | settings | create, rename, change the standard, archive |
| `GET handover?date=` | record | the active criteria, the sellers (reviewed?, shelf photos), the day's reviews |
| `PUT handover/reviews` | record | `{ sellerId, scores: [{ criterionId, rating }], note?, photoIds? }`: today only, every active criterion, replaces today's review; `photoIds` the ЗБ's own REVIEW photos of today |
| `GET handover/mine` | shelf | the seller's last 60 reviews |
| `GET handover/criteria` | record or settings | every criterion, archived too |
| `POST handover/criteria`, `PUT handover/criteria/:id` | settings | create, rename, reorder, archive |

## Jobs

`facility.purgePhotos` 03:40 Ulaanbaatar: photos older than 90 days let their files go (storage cleanup removes the bytes); rows and ratings stay.

## Staff app

«Цэс → Орчны хяналт» (`/facility`, the day sheet with ‹ › days, photo → `/facility/photo/:id` to rate), «Цэс → Цэвэрлэгээний зураг» (`/cleaning`, the camera per task and today's own photos), «Цэс → Ээлжийн үнэлгээ» (`/handover`, the sellers of today → `/handover/:sellerId` to rate with optional evidence photos; past days read only), «Цэс → Лангууны зураг» (`/shelf`, the seller's camera, today's photos and «Миний ээлжийн үнэлгээ»), and the warning card on «Нүүр» (`src/facility/reminder.tsx`) until the day is done.

## Tests

`test/integration/facility.int-spec.ts`: rights, out-of-range kept, replace, yesterday refused, the stamp (JPEG, 1024 px, small), order by time, another's upload refused, rating window, purge, settings; the handover: shelf photo rights, every criterion required, evidence attached once, same-day replace, the seller's own reviews, criteria settings.
