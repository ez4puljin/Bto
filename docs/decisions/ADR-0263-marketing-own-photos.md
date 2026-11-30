# ADR-0263: Own photos in the marketing image window

- Status: Accepted
- Date: 2026-11-30
- Extends: ADR-0261

## Context

The owner tried «Хямдралын постер» and could not put an image of their own into the window: only a
chosen product's main photo reached the model, and a product without a photo, or a picture taken on
the phone, could not be used. A failed picture said only «Зураг үүссэнгүй», which hid the cause.

## Decision

1. A new file kind `marketing.photo` (images, 5 MiB, private, right `marketing.images.create`). The
   window uploads up to three photos, each scaled to 1280 px JPEG in the browser, through the
   ordinary upload route.
2. `POST /marketing/images` takes `photoFileIds` (at most 3). The flow reads each file, refuses one
   uploaded by another user, normalises it like the product photo and sends it as a reference
   after the product's own photo. The files stay pending and expire with the other unconfirmed
   uploads; nothing is stored with the picture.
3. With a photo, a required product field may be empty; the prompt then names «the product shown
   in the attached photo».
4. A required select starts on its first option; a missing field is focused and named under the
   fields.
5. A failure shows the provider's HTTP status and code («Алдааны код»). OpenAI's 403 (the
   organisation is not verified for `gpt-image-1`) gets its own text.

## Consequences

The usage record's `with_photo` is true for any reference, own or product. No migration.
