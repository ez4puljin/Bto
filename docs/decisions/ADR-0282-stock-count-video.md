# ADR-0282: A product count may take a short clip of every product as it is counted

|           |                                                                                       |
| --------- | ------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                              |
| Date      | 2026-12-04                                                                            |
| Deciders  | Owner (2026-12-04: «барааг тоолох 5-10 сэк бичлэг хийж, барааны тоог оруулдаг байх. Гар утасны камерийг ашиглана. Сервер илгээхдээ бичлэг маш бага хэмжээ, гэхдээ чанар нь бараг өөрчлөлтгүй байхаар … Боломжтой бол шууд хий»), Claude |
| Relates   | ADR-0176 (product counts), ADR-0281 (the recount), ADR-0014 (files), ADR-0271 (the cleaning photos' camera) |

## Context

A counted number is a person's word. The owner wants to see the product being counted: a few
seconds of video from the counter's phone with each number, small enough that a count of 3,000
products loads neither the phones nor the server.

## Decision

1. `stocktakes.require_video` (migration `0152_stock_count_video`), chosen when the count is made
   («Бичлэгтэй тоолох», off by default): filming every product roughly doubles the time a count
   takes, so it is the count's choice, not a rule of every count.
2. File kind `inventory.count_video`: `video/mp4`, at most 6 MiB, any signed-in staff member may
   upload one, public under its random name like the cleaning photos (the window plays it with a
   plain `<video>`; a clip of a shelf holds nothing secret). Its stored name ends in `.mpeg`
   because stored names take letters only; the type served is the row's `video/mp4`.
3. `stock_count_entries.video_file_id`: `POST :id/session/entries` takes `videoFileId`; the upload
   must be the caller's own (403), is confirmed in the entry's transaction, and a count with
   `require_video` refuses an entry without one (`COUNT_VIDEO_REQUIRED`, 409). A quantity typed in
   the window (ADR-0181) needs none.
4. The staff app records with its own camera view (`expo-camera`, no new package): with its sound (owner
   2026-12-04; the staff app alone gets the microphone right, asked at the first clip, and a
   refusal only makes the clips silent), 480p at 800 kbit/s (`CLIP`), stoppable after 5 seconds and stopped
   at 10. The phone's own encoder does the compression while it records, so there is no second
   pass on the phone and none on the server. The clip goes up when the number is saved, and its
   local file is deleted after; a retried save sends the same file id.
5. The count window shows «Бичлэг» on each entry of a product's history and plays it there.

## Consequences

- A clip weighs 0.5–1 MB: a count of 3,000 products is about 2.5 GB on the server's disk and the
  same through the phones' network, and about 7 more hours of counting time spread over the
  counters. The server does no video work: it stores and serves bytes.
- Clips are kept with the count. Nothing removes them yet; a retention rule (for example, delete
  the clips of counts approved more than N days ago) is a later decision when the disk asks for it.
- The public read path sends the whole file without byte ranges: enough for a ten-second clip in
  Chrome; seeking inside a clip before it has loaded is not supported.
