# ADR-0312: A seller's counter evaluation is a video; the admin sees the month's storage and cleans it

|           |                                                                                       |
| --------- | ------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                              |
| Date      | 2026-12-09                                                                            |
| Deciders  | Owner (2026-12-09: «ажилтны апп дээр худалдагч үнэлгээний зураг биш бичлэг оруулдаг болго. Бичлэгийн хэмжээ хэдэн минут ч байж болно гэхдээ 480p. систем дээр сараар нийт бичлэг хэмжээ харагдах ба цэвэрлэх боломжтой байхаар хий. (Сонгосон хугацааны үнэлгээний зураг бичлэг устгах боломжтой болго. SErver storage чөлөөлөгддөг байна)»), Claude |
| Relates   | ADR-0273 (the shelf photos and the handover review), ADR-0271 (the stamped photos), ADR-0282 (the count's clip), ADR-0301 (the staff app in an iPhone's browser), ADR-0292 (the Drive backup), ADR-0014 / ADR-0030 (files) |

## Context

A seller photographed their counter every evening and the floor organiser rated the photos at the
handover (ADR-0273). A photo shows one corner; the owner wants the whole counter walked along on
video, of any length, but small: the store's line is about 9 Mbit/s and the uploaded files already
grow the nightly Drive backup by more than a gigabyte a day. The owner also wants to see what the
evaluation media weigh by month and to delete a chosen span so the server's disk is really freed.

## Decision

1. **A photo row says what it holds.** `facility_photos.media` IMAGE / VIDEO (a video only on
   SHELF) and `size_bytes` (migration `0175_facility_video`, both additive; the existing photos take
   their file's size). `POST /facility/photos` takes `media: 'VIDEO'` with an upload of the new file
   kind `facility.shelf_video` (`video/mp4`, at most 95 MiB, public under its random name like the
   stamped photos, right `facility.shelf.photos`). The server does no video work: nothing is
   stamped on a video, the row's `taken_at` is the server's clock and the screens show it.
2. **480p, any length within ten minutes a video.** `FACILITY_VIDEO`: 480p, 600 kbit/s picture and
   64 kbit/s sound, about 5 MB a minute; the camera stops at ten minutes (about 50 MB) because one
   request through the Cloudflare tunnel carries at most 100 MB (the api gives a request twenty
   minutes instead of Node's five, so a slow phone line can finish one). A longer round is a second video; a seller may send as many as they like. The phone's
   encoder compresses while it records (Android: `expo-camera`, as the count's clip); in an
   iPhone's browser the page records its own camera stream with `MediaRecorder` as MP4 at the same
   bitrates. Neither offers a file picker.
3. **The upload does not hold the seller.** The staff app sends a finished video from a queue
   outside the screens (`src/facility/shelf-uploads.ts`): the seller works on, a failed send is
   tried again three times by itself and then offers «Дахин илгээх». The upload is one request, not
   resumable: a broken one starts again. The queue lives in the app's memory: an app closed
   mid-send loses the video.
4. **Playing.** The public file route answers one byte range (206, `Accept-Ranges`), which an
   iPhone's player requires and seeking needs; the staff app plays with `expo-video` (new
   dependency, SDK 57's `57.0.5`; it plays in the browser copy too). An APK older than this change
   shows a video row with an empty thumbnail.
5. **The month's storage.** `GET /facility/media/usage` (`facility.settings.manage`, the admin):
   the kept files' count and bytes by month of the day, kind and media; «Хүний нөөц → Зураг,
   бичлэгийн хэмжээ» (`/hr/media`).
6. **The cleanup.** `POST /facility/media/purge { from, to, kinds }` (the same right, after
   `GET /facility/media/range` shows what it would take and a confirmation): the rows' files are
   marked deleted and `purged_at` set in one transaction with an audit row `PURGE`, then the bytes
   are removed from the disk at once (`StorageService.purgeDeleted`), not at the night's
   housekeeping. Rows, ratings and reviews stay; nothing brings a file back.
7. **The backups let go of what Bto purged.** `backup.sh` mirrored uploaded files and never
   removed one, so a purged file stayed on the box's own backup folder, the USB disk and the Drive
   for ever. Now, after the mirror, the names of the files purged in the last three days (read from
   `files.purged_at`) are removed from the mirror and the USB copy, and `offsite.sh push` removes
   them from the Drive one named file at a time (into the Drive's trash, 30 days). It is still
   never a sync: a file merely lost on the box stays in every backup. This also covers the photos
   purged after 90 days and uploads nobody attached.

## Consequences

- A seller's evening video of two minutes is about 10 MB; twenty sellers a day about 6 GB a month
  until cleaned. The 90-day purge (ADR-0271) applies to videos as to photos.
- The cleanup frees the live copy at once and the backup copies at the next night's backup; the
  nightly database dumps keep the rows, which hold no bytes.
- A video's resolution and bitrate are the client's: the server checks only the type, the
  signature and the size cap.
- Resumable (chunked) uploads and a queue that survives the app's restart are left for when the
  sellers' videos show a need.

## Related

ADR-0273, ADR-0282, ADR-0292, `docs/modules/facility.md`.
