# Module: facility («Орчны хяналт», ADR-0271, ADR-0273, ADR-0312, ADR-0393)

The floor organiser's daily check of the store's chillers, freezers and hall, the cleaners' camera photos stamped with the server's date and time, and the organiser's ratings of them; the sellers' evening counter videos (photos before ADR-0312) and the organiser's 16:00 handover review of each seller (ADR-0273); what the kept media weigh by month and the admin's cleanup (ADR-0312); the camera operators' weekly equipment check (ADR-0393). Imports identity only (files, names, audit); only store-kpi imports it.

## Tables (migrations `0140_facility`, `0143_facility_handover`, `0175_facility_video`, `0244_kpi_records`)

| Table | What |
|---|---|
| `facility_points` | A thing read once a day: `kind` CHILLER, FREEZER, HALL_TEMP, HALL_HUMIDITY; `name`; `min_value`/`max_value` NUMERIC(5,1), either open; `sort_order`; `active`. Seeded with the paper sheet's 6 chillers (+1…+5), 10 freezers (≤ −18), the hall (+18…+22 °C, 40…60 %). |
| `facility_cleaning_tasks` | What a photo is of; seeded «Шал угаалт», «Гадаргуу арчих», «Хог хаягдал». |
| `facility_readings` | One per (`check_date`, `point_id`): `value`, `out_of_range` (the standard when typed), `note`, who and when. |
| `facility_photos` | `check_date` (the server's Ulaanbaatar day), `kind` CLEANING/SHELF/REVIEW/EQUIPMENT (a fault's photo, ADR-0393), `task_id` (CLEANING only), `review_id` (REVIEW only, set when the review is saved), `file_id` (a `facility.cleaning_photo`), `taken_at` (the server's clock: the stamp), `device_taken_at`, `rating` GOOD/FAIR/POOR with note, who and when, `purged_at`; `media` IMAGE / VIDEO (a video only on SHELF, its `file_id` a `facility.shelf_video`) and `size_bytes`, the kept file's bytes (ADR-0312). |
| `facility_review_criteria` | The handover's criteria: `name`, `sort_order`, `active`; seeded with the owner's eight. `in_kpi` (ADR-0392, `0243_kpi_measures`): counted in the seller's KPI; the migration marks the display, the price labels and the cleanliness. |
| `facility_shift_reviews` | One per (`review_date`, `seller_id`): `note`, `reviewed_at`, `reviewed_by`. |
| `facility_shift_review_scores` | (`review_id`, `criterion_id`) → `rating` GOOD/FAIR/POOR; rewritten when the day's review is saved again. |
| `facility_equipment_items` | What the weekly check goes through: `name`, `sort_order`, `active`; seeded with the owner's seven. |
| `facility_equipment_checks` | One sheet per (`week_date`, `user_id`), the week's Saturday: `status` SENT / CONFIRMED / RETURNED, `note`, `sent_at`, `decided_at` / `decided_by` (never the sender), `decision_note` (required when returned). |
| `facility_equipment_answers` | (`check_id`, `item_id`) → `state` OK / FAULTY with `note` (required for a fault) and `photo_id`; rewritten when the sheet is sent again. |

DELETE and TRUNCATE are revoked from `app` (the scores and the answers: TRUNCATE only). The store seed copies the points, tasks, criteria and equipment items (seeded) and leaves the readings, photos, reviews and checks empty.

## Rights

`facility.checks.record` (the ЗБ, system role FLOOR_ORGANIZER), `facility.photos.take` (system role CLEANER), `facility.shelf.photos` (system role SELLER, ADR-0273), `facility.equipment.check` (system role CCTV_OPERATOR, ADR-0393), `facility.settings.manage` (ADMIN). `@RequirePermission` needs every listed right, so the routes open to any one of several are `@Authenticated()` and check «any of» in the controller.

## Routes (`/api/v1/facility`)

| Route | Right | What |
|---|---|---|
| `GET setup?includeArchived=` | any of the three | points and tasks |
| `GET status` | signed in | `missingReadings`, `readingsTotal`, `unratedPhotos` (CLEANING, last 7 days), `tasksWithoutPhoto`, `myPhotosToday`; `sellersTotal`, `sellersNotReviewed`, `handoverDue` (from 16:00); `myShelfPhotosToday`, `shelfDue` (from 18:00), `reviewedToday`; `equipmentDue` (this week's sheet not sent, or sent back), `equipmentToDecide`; zeros without the rights |
| `GET day?date=` | record | the day's points with readings, tasks with photo counts, photos oldest first, the counts; a future day is 422 (the staff app shows only the readings since 2026-12-02) |
| `GET cleaning?date=&takenBy=` | record | the active tasks with the day's photo counts, every cleaner (holders of take, and anyone with a photo that day) with photos and unrated counts, the day's CLEANING photos oldest first (one cleaner's with `takenBy`), the unrated count |
| `GET cleaning/month?month=YYYY-MM` | record | per cleaner: the days with photos (photos, good, fair, poor), the month's totals and unrated; the web's printable table |
| `PUT day/:date/readings` | record | `{ readings: [{ pointId, value, note? }] }`, today only (else 422 `date` `today`) |
| `POST photos` | the kind's right, `Idempotency-Key` | `{ fileId, kind?, taskId?, deviceTakenAt? }` (`kind` CLEANING by default, needs `taskId`; SHELF; REVIEW for the ЗБ): the caller's own `facility.photo_upload`; stamps, keeps ~100 KB at 1024 px, lets the upload go → 201 photo |
| `POST photos` with `media: 'VIDEO'` | shelf, `Idempotency-Key` | `{ fileId, kind: 'SHELF', media: 'VIDEO', deviceTakenAt? }`: the caller's own `facility.shelf_video` upload (`video/mp4`, ≤ 95 MiB), kept as it came, nothing stamped; 422 for another kind (ADR-0312) |
| `GET media/usage` | settings | `{ rows: [{ month, kind, media, count, bytes }], count, bytes }`: the kept files by month, newest first |
| `GET media/range?from=&to=&kinds=` | settings | `{ count, bytes }`: what a cleanup would take |
| `POST media/purge` | settings | `{ from, to, kinds }` → `{ count, bytes }`: the files of those days and kinds leave the disk at once, audit `PURGE`; rows, ratings and reviews stay |
| `GET photos/mine?date=` | take or shelf | the caller's cleaning and shelf photos of the day |
| `GET photos/:id` | record | one photo |
| `PUT photos/:id/rating` | record | `{ rating, note? }` within 7 days, a counter's media within 45 (`FACILITY_SHELF_RATE_DAYS`, ADR-0392; else 422 `id` `rateWindow`) |
| `POST points`, `PUT points/:id` | settings | create, rename, change the standard, archive |
| `POST tasks`, `PUT tasks/:id` | record or settings | create, rename, archive a cleaning task (the ЗБ keeps the list since 2026-12-02) |
| `GET handover?date=` | record | any day: the active criteria, the sellers (reviewed?, shelf photos), the day's reviews, and `shelf`, every seller's counter videos and photos of that day (owner 2026-12-09); `unratedDays`: the month's days whose counter media still wait for a rating (ADR-0392) |
| `PUT handover/reviews` | record | `{ sellerId, scores: [{ criterionId, rating }], note?, photoIds? }`: today only, every active criterion, replaces today's review; `photoIds` the ЗБ's own REVIEW photos of today |
| `GET handover/shelf?sellerId=&date=` | record | a seller's SHELF photos of the day, rated on the review screen |
| `GET handover/mine` | shelf | the seller's last 60 reviews |
| `GET handover/mine/videos` | shelf | the seller's own rated counter media of the last 45 days before today, with the reason, newest 30 (ADR-0392) |
| `GET handover/criteria` | record or settings | every criterion, archived too |
| `POST handover/criteria`, `PUT handover/criteria/:id` | settings | create, rename, reorder, archive; `inKpi?` (absent: unchanged) |
| `GET equipment?month=` | record | the month's weeks (Sunday to Saturday, from the week the list of pieces was made; without `month` the running week's month), the holders of the check's right and anyone with a sheet, the sheets with their answers |
| `GET equipment/mine` | equipment check | what is checked, the running week's sheet, and the caller's last ones |
| `PUT equipment/mine/:weekDate` | equipment check | `{ answers: [{ itemId, state, note?, photoId? }], note? }`: every active item; this week's, or one sent back lately (422 `weekDate` `week`); a confirmed one is 409 |
| `PUT equipment/checks/:id/decision` | record | `{ status: CONFIRMED \| RETURNED, note? }`; one's own is 403 `SELF` |
| `GET equipment/items?includeArchived=`, `POST equipment/items`, `PUT equipment/items/:id` | record or settings (reading: the check's right too) | the list; create, rename, switch off |

`CounterFiguresService.days({ from, to })` (exported, read by store-kpi, ADR-0392): per seller and day the review's average over the `in_kpi` criteria, the videos, the unrated ones whose file is still there, and their average.

`EquipmentService.weeks({ from, to })` (exported, read by store-kpi, ADR-0393): who sent the sheet of which week and where it stands.

## Jobs

`facility.purgePhotos` 03:40 Ulaanbaatar: photos older than 90 days let their files go (storage cleanup removes the bytes); rows and ratings stay. Videos go the same way.

## Staff app

«Цэс → Орчны хяналт» (`/facility`, the readings of a day with ‹ › days), «Цэс → Цэвэрлэгээний зураг» (`/cleaning`: the cleaner's camera per task and today's own photos; for the ЗБ a day's photos by cleaner with quick «Сайн/Дунд/Муу», photo → `/facility/photo/:id` for a note, and `/cleaning/tasks` to add, rename and archive tasks), «Цэс → Ээлжийн үнэлгээ» (`/handover`, the sellers of today → `/handover/:sellerId` to rate with optional evidence photos; «Бүгд Сайн» fills the criteria not chosen yet; past days: the reviews are read only, the counter's videos can still be rated, and the month's days that wait for it stand above), «Цэс → Лангууны бичлэг» (`/shelf`: the seller's video camera, 480p, ten minutes a video at most (`FACILITY_VIDEO`), sent by a queue behind the screens with «Дахин илгээх» after three failed tries (`src/facility/shelf-uploads.ts`); today's videos and «Миний ээлжийн үнэлгээ»; in an iPhone's browser the page records with `MediaRecorder`, `video-camera.web.tsx`), and the warning card on «Нүүр» (`src/facility/reminder.tsx`) until the day is done (readings → `/facility`, unrated photos → `/cleaning`). Every thumbnail opens full screen (`src/facility/photo-viewer.tsx`; a video plays in `video-viewer.tsx` with `expo-video`). The seller's shelf photos are rated on `/handover/:sellerId`.

«Цэс → Төхөөрөмжийн шалгалт» (ADR-0393): the operator's own sheet and the earlier ones (`/equipment/mine`), or the organiser's month and the decision (`/equipment`, `/equipment/:id`); «Нүүр» says when the week's sheet is not sent, was sent back, or waits for a decision.

## Web

«Хүний нөөц → Цэвэрлэгээний үнэлгээ» (`/hr/cleaning`, `facility.checks.record`): the month by cleaner and day, the day's grade the average of its ratings (С/Д/М), the month's counts and score, printed on landscape A4.

«Хүний нөөц → Ээлжийн үнэлгээ» (`/hr/handover?date=`, `facility.checks.record`, owner 2026-12-09): any day's reviews by seller with the scores, the note, the evidence photos and the seller's counter videos (played in the page) and photos. The counter's media are rated here too (ADR-0392): «Сайн» at one press, «Дунд» and «Муу» with a reason; the days of the month that still wait stand above. The review itself is given in the staff app only. The staff app's «Ээлжийн үнэлгээ» shows the same for a past day.

«Хүний нөөц → Төхөөрөмжийн шалгалт» (`/hr/equipment?month=`, `facility.checks.record`, ADR-0393): people by week, a press opens the sheet to confirm it or send it back; «Шалгах зүйлс» keeps the list.

«Хүний нөөц → Зураг, бичлэгийн хэмжээ» (`/hr/media`, `facility.settings.manage`, ADR-0312): the kept media by month and kind with their sizes; «Цэвэрлэх» takes a span of days and the kinds, shows what it would take and, after a confirmation, frees the disk at once. The night's backup then drops the purged files from its mirror, the USB disk and the Drive (`deploy/store/backup.sh`, `offsite.sh`).

## Tests

`test/integration/facility.int-spec.ts`: rights, out-of-range kept, replace, yesterday refused, the stamp (JPEG, 1024 px, small), order by time, another's upload refused, rating window, purge, settings; the handover: shelf photo rights, every criterion required, evidence attached once, same-day replace, the seller's own reviews, criteria settings; the ЗБ's tasks, the cleaning day by cleaner, the month's table; a seller's video (rights, another's upload, a video only on SHELF), the public file's byte ranges, the month's usage, the cleanup's preview and purge (ADR-0312). `facility-equipment.int-spec.ts` and the web's `equipment-page.test.tsx`: the weekly check (ADR-0393). `identity/storage/byte-range.spec.ts`: the `Range` header.
