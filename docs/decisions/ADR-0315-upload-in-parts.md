# ADR-0315: A large upload goes up in parts and goes on from where it was cut

|           |                                                                                       |
| --------- | ------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                              |
| Date      | 2026-12-10                                                                            |
| Deciders  | Owner (2026-12-10, after the first evening of counter videos: «… илгээж байна гээд уншаад таг болж байна») |
| Relates   | ADR-0312 (the counter video), ADR-0030 (the local file driver's signed upload), ADR-0188 (the Cloudflare tunnel), PR 220 (the store's LAN address for the app update) |

## Context

The first evening of counter videos (2026-12-09) 25 of 41 videos never arrived. The server's log
and the `files` table show why: a video went up as one `PUT`, the phones' line carried 56 to 310
kB/s (the store has one line of about 9 Mbit/s, and a phone on the store's Wi-Fi sends its bytes out
to Cloudflare and back in over that same line), and every request still open at about 125 seconds
was cut on its way (`aborted`, `ECONNRESET`). Videos up to about 3 MB arrived; nothing over 7 MB
did, however often the app tried again, since every try began at byte 0. The screen kept saying
«Илгээж байна» through all of it. Photos (0.1 MB) were not affected: 70 of 71 arrived.

## Decision

1. **Parts.** `POST /files/presign` also answers `partUrl` (the same signed address under
   `/part`). `PUT <partUrl>&offset=N` carries the bytes from byte N on, with any length; the answer
   is `{ received, done }`. A part is taken only where the server's copy ends; any other part is
   not taken and the answer says where the copy ends. A part cut on its way keeps the bytes that
   came. The last byte finishes the upload exactly like a whole `PUT` (size, signature bytes,
   SHA-256, once). The whole-file `PUT` stays for small files and old apps.
2. **The signature's expiry** (15 minutes) is extended by six hours for parts only: a slow upload
   outlives the URL. The signature still binds name, type and size.
3. **The staff app** sends a counter video in parts of 512 KiB, one minute a part at most, shows
   «Илгээж байна… 3.1 / 9.7 MB», waits 2, 5, 10, 20, 30 seconds for a part without an answer and
   then says «Илгээж чадсангүй»; «Дахин илгээх» goes on from the bytes the server has.
4. **The store's own network.** The presign answer carries `lanOrigin` (`APP_RELEASE_LAN_ORIGIN`,
   already set for the app update). The Android app asks `<lanOrigin>/health` once (2.5 s) and,
   answered, sends the parts straight to the server on the Wi-Fi; a part that fails there moves
   the rest to the public address. A browser page (https) cannot call the plain address and always
   uses the public one.
5. Parts of an upload nobody finished are removed with its row by the housekeeping that already
   removes abandoned upload slots.

## Consequences

- No request of a video is longer than a part, so no proxy limit on a request's time or size
  applies to a video any more.
- The parts of one upload append to one file under `<storage>/.tmp/<name>.part`; one part at a
  time per process. A sender that sent two parts at once from two replicas could interleave; the
  app sends one at a time, and the server answers its true size after every part.
- The queue still lives in the app's memory: a video is lost when the app is closed mid-send.
