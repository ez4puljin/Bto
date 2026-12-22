# ADR-0381: Warehouse door locks open for a confirmed movement document

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-21 |
| Deciders | Owner («ESP32 хаалганы цоож хийж байна. Хүн хөдөлгөөний баримтын баркодыг хаалган дээр уншуулахад баримт хүчинтэй бол хаалга нээгдэнэ … door_devices хүснэгт … GET /api/door/verify?code=<баркод> — Authorization: Bearer <токен> … нэг удаа, хугацаа дуусаагүй … Оролдлого бүрийг лог-д хадгалж, харах хуудас … баркод нэмэх (Code128 эсвэл QR)»), Claude (Claude Code session) |

## Context

The owner is building a door lock on an ESP32 with a barcode reader. A person carrying goods scans
the movement document's barcode at a warehouse door; the door opens if the document is valid. Bto
must name the doors, answer the device and keep every attempt.

Bto has three papers that move goods between locations: a transfer (`TR-…`, ADR-0035/0116), a
«Хөдөлгөөн» (`MV-…`, ADR-0371) and a transfer order, a sales order on a TRANSFER pipeline whose
warehouse parts go into the hall as pushes noted with the order's number (ADR-0125, ADR-0376).

## Decision

1. **Doors.** `door_devices` (inventory): name, the warehouse, the sha-256 of a token
   (`door_` + 24 random bytes, base64url), the token's first characters, how many hours a document
   stays good (`valid_hours`, 1–720, default 24) and how many seconds the lock stays open
   (`open_seconds`, 1–60, default 5), active. The token is shown once, when made or renewed; a
   renewed token stops the old one at once. Managed on «Агуулах → Хаалганы цоож»
   (`/inventory/door-locks`) with `inventory.setup.manage` (the admin), no new right.
2. **The question.** `GET /api/door/verify?code=<barcode>` with `Authorization: Bearer <token>`,
   outside the `/api/v1` prefix (the path the owner gave the firmware), `@Public()` for the global
   guard: the token names the door. Answers `{"ok":true,"doc":"<number>","sec":<open_seconds>}`
   or `{"ok":false,"reason":"<Mongolian>"}`; a token that names no door answers 401 with the same
   shape. A GET that writes (the attempt): the device cannot send an Idempotency-Key, and the
   one-use rule makes a repeat harmless.
3. **What opens.** The code, trimmed and upper-cased, names a transfer by number, else a
   «Хөдөлгөөн» by number, else a transfer order by its number through its pushes. It opens when
   the document is confirmed (a transfer SHIPPED, COUNTED or RECEIVED; a «Хөдөлгөөн» POSTED; a
   transfer order with a pushed part), one of its movements has the door's warehouse as source or
   destination, the goods left (`shipped_at`, `posted_at`) no more than `valid_hours` ago, and
   this document has not opened this door before.
4. **The log.** `door_access_log`, append-only (no UPDATE or DELETE for `app`): every attempt with
   the door (null for a wrong token), the code as read (≤ 100 characters), the document found, let
   in or refused with a reason code, and the caller's address. A partial unique index on
   (door, document) where let in makes «once» hold under two scans at once. The page lists the
   attempts newest first by door and outcome.
5. **The barcode.** A transfer's printed sheet carries its number as Code 128 (set B added beside
   set C, `lib/barcode/code128.ts`); a sales order's pick list carries the order's number (Code 128,
   or QR for a number with other letters). The delivery note and other papers are unchanged.
   Owner 2026-12-22 («Хаалга онгойлгох баркод нь зөвхөн Хөдөлгөөний самбарын Хөдөлгөөн хийгддэг
   шат дээр л хэвлэгддэг байна. Бусад баримт дээр хэвлэгдэхгүй»): the barcode prints only on an
   order's document printed while the order stands on a stage with the TRANSFER action of a
   TRANSFER pipeline; the transfer sheet and every other paper carry none. The lock still accepts
   TR and MV numbers typed or scanned from elsewhere.

## Consequences

- Migration `0234_door_locks`, additive.
- The device can call the LAN address `http://192.168.1.250/api/door/verify` (works without the
  internet) or the outside name through Cloudflare, which answers only callers in Mongolia.
- A transfer order's number opens only once one of its parts has gone into the hall; before that
  it answers «not found or not confirmed».
