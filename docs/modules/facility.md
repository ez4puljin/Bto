# Module: facility («Орчны хяналт», ADR-0271)

The floor organiser's daily check of the store's chillers, freezers and hall, the cleaners' camera photos stamped with the server's date and time, and the organiser's ratings of them. Imports identity only (files, names, audit); nobody imports it.

## Tables (migration `0140_facility`)

| Table | What |
|---|---|
| `facility_points` | A thing read once a day: `kind` CHILLER, FREEZER, HALL_TEMP, HALL_HUMIDITY; `name`; `min_value`/`max_value` NUMERIC(5,1), either open; `sort_order`; `active`. Seeded with the paper sheet's 6 chillers (+1…+5), 10 freezers (≤ −18), the hall (+18…+22 °C, 40…60 %). |
| `facility_cleaning_tasks` | What a photo is of; seeded «Шал угаалт», «Гадаргуу арчих», «Хог хаягдал». |
| `facility_readings` | One per (`check_date`, `point_id`): `value`, `out_of_range` (the standard when typed), `note`, who and when. |
| `facility_photos` | `check_date` (the server's Ulaanbaatar day), `task_id`, `file_id` (a `facility.cleaning_photo`), `taken_at` (the server's clock: the stamp), `device_taken_at`, `rating` GOOD/FAIR/POOR with note, who and when, `purged_at`. |

DELETE and TRUNCATE are revoked from `app`. The store seed copies the points and tasks (seeded) and leaves the readings and photos empty.

## Rights

`facility.checks.record` (the ЗБ, system role FLOOR_ORGANIZER), `facility.photos.take` (system role CLEANER), `facility.settings.manage` (ADMIN).

## Routes (`/api/v1/facility`)

| Route | Right | What |
|---|---|---|
| `GET setup?includeArchived=` | any of the three | points and tasks |
| `GET status` | signed in | `missingReadings`, `readingsTotal`, `unratedPhotos` (last 7 days), `tasksWithoutPhoto`, `myPhotosToday`; zeros without the rights |
| `GET day?date=` | record | the day's points with readings, tasks with photo counts, photos oldest first, the counts; a future day is 422 |
| `PUT day/:date/readings` | record | `{ readings: [{ pointId, value, note? }] }`, today only (else 422 `date` `today`) |
| `POST photos` | take, `Idempotency-Key` | `{ fileId, taskId, deviceTakenAt? }`: the caller's own `facility.photo_upload`; stamps, keeps ~100 KB at 1024 px, lets the upload go → 201 photo |
| `GET photos/mine?date=` | take | the caller's photos of the day |
| `GET photos/:id` | record | one photo |
| `PUT photos/:id/rating` | record | `{ rating, note? }` within 7 days (else 422 `id` `rateWindow`) |
| `POST points`, `PUT points/:id`, `POST tasks`, `PUT tasks/:id` | settings | create, rename, change the standard, archive |

## Jobs

`facility.purgePhotos` 03:40 Ulaanbaatar: photos older than 90 days let their files go (storage cleanup removes the bytes); rows and ratings stay.

## Staff app

«Цэс → Орчны хяналт» (`/facility`, the day sheet with ‹ › days, photo → `/facility/photo/:id` to rate), «Цэс → Цэвэрлэгээний зураг» (`/cleaning`, the camera per task and today's own photos), and the warning card on «Нүүр» (`src/facility/reminder.tsx`) until the day is done.

## Tests

`test/integration/facility.int-spec.ts`: rights, out-of-range kept, replace, yesterday refused, the stamp (JPEG, 1024 px, small), order by time, another's upload refused, rating window, purge, settings.
