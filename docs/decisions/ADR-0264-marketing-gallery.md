# ADR-0264: Kept marketing pictures, and sending them to a chat

- Status: Accepted
- Date: 2026-11-30
- Amends: ADR-0261 (which kept no picture)

## Context

The owner asked for the pictures to be kept in Bto, downloaded and sent to a Messenger group chat.
ADR-0261 kept nothing: a picture lived 30 minutes in the api's memory.

Messenger offers no way for a system to post into a group chat. The Messenger Platform lets a
Facebook Page message one person who wrote to it first, and the share dialogs take only links.
The device's own share sheet (the Web Share API with a file) offers Messenger and lets the person
pick the group chat: on Android, iPad and Windows.

## Decision

1. A finished picture is stored once it is made: its PNG as the private file kind `marketing.image`
   and a 256 px JPEG as `marketing.thumb`. The server writes both; an uploaded one is never attached to anything.
   They are confirmed in the transaction that ends the `marketing_images` row (`file_id`,
   `thumb_file_id`, migration 0135). A picture that cannot be kept is still shown and downloaded,
   and the warning is logged.
2. `GET /marketing/gallery` (keyset by id, `mine`), `GET /marketing/gallery/:id/picture[?thumb]`
   and `DELETE /marketing/gallery/:id` all need `marketing.images.create`. The gallery is the
   company's: everyone who makes pictures sees them all. A removal is allowed to the picture's
   maker or to `ai.settings.manage`. It sets `removed_at`/`removed_by` and marks both files
   DELETED. The row stays for the usage page, since the app may never delete it.
3. The web gets the tab «Хадгалсан зургууд». Each picture there, and the window's fresh picture,
   offers «Илгээх», «Татах» and «Хуулах»:
   - «Илгээх» opens the share sheet with the PNG.
   - Without a share sheet, «Илгээх» copies the picture to the clipboard and says to paste it
     into the chat (Ctrl+V).
   - «Хуулах» copies the picture directly.

## Consequences

The pictures take disk space: about 2 MB each, at most 60 per person a day. They live under the
centre's private files and are backed up with the rest of them. Removing a picture frees its
space at the next purge.
