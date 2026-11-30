# ADR-0261: «Маркетингийн зураг» — advertising pictures from skill files through an image model

|           |                                                                              |
| --------- | ---------------------------------------------------------------------------- |
| Status    | Accepted                                                                     |
| Date      | 2026-11-30                                                                   |
| Deciders  | Owner (2026-11-30: «skill.md сонгоод мэдээллээ оруулаад зураг үүсгэх»), Claude |
| Relates   | ADR-0045, ADR-0162 (the AI's key sealed on the settings screen), ADR-0198 (product pictures), ADR-0192 (in-memory routes stay on the primary api) |

## Context

The owner asked for advertising pictures of products made by an AI: the system holds several
`skill.md` files, each a recipe for one kind of picture; the person picks one, a window asks what
that skill needs, and «Зураг үүсгэх» shows a new picture at once. The AI connection of ADR-0162
is a text model (Anthropic on the store's system) and makes no pictures.

## Decision

1. **A module of its own, `marketing`.** It reads product names and photos (catalog, identity's
   storage) and writes only its settings row; nobody imports it. Right `marketing.images.create`
   (ADMIN by default; the owner gives it to a role on «Эрхийн багцууд»). The page is
   «AI → Маркетингийн зураг» (`/ai/marketing`).
2. **Skills are Markdown files** in `apps/api/src/modules/marketing/skills/<id>.md`, copied into
   the build (`nest-cli.json` assets) and read once at start: a header (`title`, `description`,
   `size` square | portrait | landscape, `order`), a table of fields (`key | type | label |
   required | hint`; types `product`, `text`, `textarea`, `select` with the choices split by `/`)
   and a `## Prompt` section with `{{key}}` and `{{#key}}…{{/key}}` (kept only when filled).
   `_common.md` is added to every prompt. A broken file is logged and left out; a unit test loads
   every shipped file. Skill files are content, like the guide's articles, so their labels are
   Mongolian. Adding a skill is adding a file. Starter set: «Хямдралын постер», «Шинэ бараа»,
   «Бөөний санал», «Сошиал пост», «Баярын мэндчилгээ».
3. **OpenAI's Images API** (`integrations/image-gen`, plain `fetch`, no SDK), model
   `gpt-image-1` by default, quality low | medium | high (medium by default). A product field sends
   the product's main photo as a reference (`/images/edits`), so the real package appears on the
   picture; without one, `/images/generations`. Its key is typed on «Тохиргоо → AI → Маркетингийн
   зураг» by a holder of `ai.settings.manage`, sealed under `AI_KEY_SECRET` (context
   `marketing_image_settings.api_key`) in the one-row table `marketing_image_settings`
   (migration 0133), never returned, logged or audited (the audit keeps only that a key is set).
4. **Asynchronous in memory.** A picture takes 20 s to 2 min, longer than the tunnel holds a
   request: `POST /marketing/images` answers 202 with an id at once and the page asks
   `GET /marketing/images/:id` every 3 s. The work and its PNG live only in the primary api's
   memory (its routes are not on the replicas, ADR-0192) for 30 minutes; nothing is stored, the
   person downloads what they keep. A person makes at most 2 at once and 60 a day.
5. Prompts, typed values and pictures are never logged; a failure logs only the reason, the HTTP
   status and the provider's code.

## Consequences

- Each picture is paid from the OpenAI account whose key is saved; Bto does not meter it.
- A restart of the api loses pictures being made; the person presses again.
- A history of pictures (a gallery kept on the server) would need a table and a file kind: a later
  decision.
