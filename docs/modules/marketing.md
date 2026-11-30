# Module: marketing («Маркетингийн зураг»)

ADR-0261. Advertising pictures made by an image model from skill files.

## 1. Owned tables

| Table | What |
| --- | --- |
| `marketing_image_settings` | one row (id 1): OpenAI's key sealed under `AI_KEY_SECRET` (context `marketing_image_settings.api_key`), its last four characters, the model (`gpt-image-1`) and the quality (`low`/`medium`/`high`); `app` cannot delete it (0133) |

Pictures are never stored: they live in the primary api's memory for 30 minutes.

## 2. Skills

`apps/api/src/modules/marketing/skills/<id>.md`, read once at start (`skills/skill-file.ts`):

```
---
title: Хямдралын постер
description: …
size: portrait          # square | portrait | landscape
order: 10
---
| key | type | label | required | hint |
| --- | --- | --- | --- | --- |
| product | product | Бараа | тийм | |
| newPrice | text | Шинэ үнэ | тийм | 12 900₮ |
| style | select | Өнгө төрх | тийм | Цагаан / Тод |
## Prompt
… "{{product}}" … {{#newPrice}}"{{newPrice}}"{{/newPrice}} …
```

`required` is yes for `тийм`, `yes`, `true`, `заавал`, `+`, `x`. A `product` field (one at most)
fills `{{key}}` with the product's name and sends its main photo to the model. `_common.md` (below
its `## Prompt`) is added to every prompt. A broken file is logged and left out;
`skill-file.spec.ts` loads every shipped file.

## 3. API

| Route | Right | What |
| --- | --- | --- |
| `GET /marketing/skills` | `marketing.images.create` | the skills with their fields |
| `GET /marketing/status` | `marketing.images.create` | `{ configured }` |
| `POST /marketing/images` | `marketing.images.create` | `{ skillId, values }` → 202 `{ id }`; 2 at once and 60 a day per person |
| `GET /marketing/images/:id` | `marketing.images.create` | `{ status: PENDING/DONE/FAILED, image (PNG base64), failure }`, the caller's own only |
| `GET/PATCH /marketing/settings`, `POST /marketing/settings/test` | `ai.settings.manage` | the key (never returned), model, quality; a free check (`GET /models/<model>`) |

## 4. Invariants

- The key goes only to `api.openai.com`; never into a response, an audit row or a log.
- Prompts, typed values and pictures are never logged.
- The image call runs outside any transaction (`*-flow.service.ts`).

## 5. Status

Built 2026-11-30: five starter skills, the page «AI → Маркетингийн зураг», the settings card.
