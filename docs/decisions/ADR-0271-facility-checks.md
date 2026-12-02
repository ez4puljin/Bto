# ADR-0271: «Орчны хяналт»: the floor organiser's daily checks and the cleaners' stamped photos

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-02 |
| Decider | Owner («Заалны зохион байгуулагч өдөр бүр тоног төхөөрөмж ба орчны хяналт хийдэг. Үүнийг ажилтны апп-аар хийдэг болгоно …», with a photo of the paper sheet) |

## Context

The store fills a paper sheet «Тоног төхөөрөмж ба орчны хяналт, цэвэрлэгээний нэгдсэн хүснэгт» every day: six chillers (+1…+5 °C), ten freezers (≤ −18 °C), the hall's temperature (+18…+22 °C) and humidity (40…60 %), and three cleaning ticks. The owner wants the floor organiser (ЗБ) to do it in the staff app, the cleaner to photograph the cleaning with the camera only, never from the gallery, with the date and time clearly on the picture, the ЗБ to see the photos by the minute and rate them, the app to keep warning the ЗБ while anything is left, and the photos as small as possible.

## Decision

1. A new module `facility` (imports identity only; nobody imports it) owns `facility_points` (kind CHILLER, FREEZER, HALL_TEMP, HALL_HUMIDITY; a name; an optional min and max; order; active), `facility_cleaning_tasks`, `facility_readings` (one per point and Ulaanbaatar day) and `facility_photos`. Migration `0140_facility` seeds the paper sheet's 18 points and three tasks; `facility.settings.manage` changes them through the api (a settings screen is a later step). Nothing is deleted: a point or task is archived.
2. Rights: `facility.checks.record` (the ЗБ: readings, the day sheet, ratings), `facility.photos.take` (the cleaner), `facility.settings.manage`. The new system role CLEANER «Үйлчлэгч» holds the photo right; the ЗБ's right joins the FLOOR_ORGANIZER role of the till-code change (ADR-0270) once both are on main, and any role may be given it meanwhile.
3. Readings are typed for today only, any number of points at a time; typed again the same day they replace the value (the audit keeps the old one). A reading outside its standard is **kept and marked** `out_of_range`: the paper sheet already shows chillers at 11–18 °C, and refusing them would only hide the problem.
4. A cleaning photo is taken by the staff app's own camera view (`expo-camera`); the screen has no gallery picker, so on the native app a stored picture cannot be chosen. The phone scales it to 1024 px and saves a JPEG at 0.6 (a private `facility.photo_upload`, at most 2 MB). The server reads it, **stamps the date and time of its own clock** (Ulaanbaatar), the task and the cleaner's name on a dark band at the bottom (`common/images/stamped-photo.ts`, libvips' Pango as the price labels), re-encodes it at 1024 px, mozjpeg quality 68 (about 100 KB), keeps that as a public `facility.cleaning_photo` under a random name and lets the upload go. The photo's day is the server's day. The phone's clock is kept beside it, and a gap over five minutes is shown to the ЗБ as «Утасны цаг зөрүүтэй байсан». A photo of a printed photo is not detected.
5. The ЗБ rates a photo «Сайн», «Дунд» or «Муу» (GOOD, FAIR, POOR) with an optional note, within seven days of its day, and may change it in that time. The day sheet lists the photos oldest first with their hour and minute.
6. `GET /facility/status` gives the staff app what is left: today's readings not typed and the last seven days' photos not rated (the ЗБ), today's tasks without a photo (the cleaner). The home screen shows a warning card that stays until they are zero, and the menu rows carry the count; it is read again every minute.
7. Pictures are kept 90 days: the job `facility.purgePhotos` (03:40 Ulaanbaatar) marks older ones' files deleted and the storage cleanup removes the bytes; the rows and ratings stay.

## Consequences

The paper sheet's columns are data, so a new freezer needs no code. A web month view like the paper sheet and the settings screen are later steps. The sellers' evening shelf photos and the 16:00 handover rating (owner, same day) build on the same camera, stamp and rating pieces in a following change.

## Related

ADR-0030 (files), ADR-0199 (the staff app's camera), ADR-0226 (Pango on the server), ADR-0243 (positions own roles), ADR-0270 (FLOOR_ORGANIZER).
