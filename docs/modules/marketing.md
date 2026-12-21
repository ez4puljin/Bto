# Module: marketing («Маркетингийн зураг»)

ADR-0261. Advertising pictures made by an image model from skill files.

## 1. Owned tables

| Table | What |
| --- | --- |
| `marketing_image_settings` | one row (id 1): OpenAI's key sealed under `AI_KEY_SECRET` (context `marketing_image_settings.api_key`), its last four characters, the model (`gpt-image-1`) and the quality (`low`/`medium`/`high`); `app` cannot delete it (0133) |

| `marketing_images` | one row per picture asked for (ADR-0262, 0134): user, skill, model, quality, size, `with_photo`, status PENDING/DONE/FAILED, failure reason and provider code, tokens, estimated `cost_usd`, `created_at`, `finished_at`; never the prompt, values or picture; `app` cannot delete it |

The pictures themselves are never stored: they live in the primary api's memory for 30 minutes.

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
| `POST /marketing/images` | `marketing.images.create` | `{ skillId, values }` → 202 `{ id }`; 2 at once and 60 a Ulaanbaatar day per person (counted in `marketing_images`) |
| `GET /marketing/images/:id` | `marketing.images.create` | `{ status: PENDING/DONE/FAILED, image (PNG base64), failure }`, the caller's own only |
| `GET /marketing/usage?days=7\|30\|90` | `ai.settings.manage` | totals today / month / period, by day, by person, by skill, the latest 30 (ADR-0262) |
| `GET/PATCH /marketing/settings`, `POST /marketing/settings/test` | `ai.settings.manage` | the key (never returned), model, quality; a free check (`GET /models/<model>`) |

## 4. Invariants

- The key goes only to `api.openai.com`; never into a response, an audit row or a log.
- Prompts, typed values and pictures are never logged.
- The image call runs outside any transaction (`*-flow.service.ts`).
- The same key serves «AI ашиглах» on the registration form (owner 2026-12-03): `ImageSettingsFlowService` attaches itself at start to `PictureGateway` (the image model cuts the product out, `background: transparent`; it goes before a saved remove.bg key) and to `LlmGateway` as the fallback reader (`gpt-5-mini`, used only by `PRODUCT_READ` while no AI model is connected).

## 5. Status

Built 2026-11-30: five starter skills, the page «AI → Маркетингийн зураг», the settings card; the same day the usage record and the tab «Хэрэглээ» (ADR-0262).; the same evening the window's own photos (ADR-0263): up to three private `marketing.photo` uploads go to the model beside the product's photo and may stand in for the product.; then the gallery (ADR-0264): every finished picture is kept as a private PNG with a thumbnail (`marketing_images.file_id`, `thumb_file_id`, migration 0135), shown in the tab «Хадгалсан зургууд» with send, download and copy.; then (ADR-0265) the company name and logo on every picture, a random look from `skills/_styles.md`, «Нэмэлт заавар» on every skill and product facts (prices, discount) filled into a skill's fields. 2026-12-21 (owner): a picture takes up to 8 products (`products` on `POST /marketing/images`, each with the price written beside it, in place of the skill's product field); the window's price choice fills each product's price from `GET products/:id/facts` — `retail` is the supermarket till's price with its bulk price (printing's `PriceLabelsService.storeItems`, the first active till, the same resolver as the labels), `wholesale` the wholesale list — or leaves it to be typed; one product fills the skill's `price` field, several drop the price fields and are listed in the prompt; a prompt line left with an empty quote is dropped.
