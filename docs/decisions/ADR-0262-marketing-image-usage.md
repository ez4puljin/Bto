# ADR-0262: «Маркетингийн зураг» usage — every picture recorded, shown with charts

|           |                                                                                    |
| --------- | ---------------------------------------------------------------------------------- |
| Status    | Accepted                                                                           |
| Date      | 2026-11-30                                                                         |
| Deciders  | Owner (2026-11-30: «Маркетингийн зураг ai хэрэглээг хянах … график болон тоон үзүүлэлтээр»), Claude |
| Relates   | ADR-0261 (amends #4: the daily limit is counted in the database), ADR-0162 (the AI's usage page) |

## Context

The owner wants to watch how the marketing pictures are used: by whom, how many, at what cost, as
figures and charts. ADR-0261 kept nothing on the server.

## Decision

1. **`marketing_images`** (migration 0134): one row per picture asked for — user, skill, model,
   quality, size, whether a product photo went with it, status PENDING → DONE | FAILED, the
   failure's reason and provider code, the tokens the service reports and the estimated cost in USD,
   started and finished. Never the prompt, the typed values or the picture. Written at the start and
   once at the end, outside any transaction; `app` cannot delete it.
2. **The cost is an estimate** (`image-cost.ts`): OpenAI's list prices of gpt-image-1 (text input
   $5, image input $10, output $40 per million tokens) on the reported tokens, or the list price of
   one picture by size and quality when none are reported. A failed picture costs nothing. The
   OpenAI account shows what was charged; the page says so.
3. **The daily limit** of ADR-0261 #4 counts the person's rows since the Ulaanbaatar day began, so it
   survives a restart.
4. **`GET /marketing/usage?days=7|30|90`** (`ai.settings.manage`, like the key): totals for today,
   this month and the period (pictures, done, failed, cost), the period by day, by person and by
   skill, and the latest 30 rows. The page «AI → Маркетингийн зураг» gets a tab «Хэрэглээ» for that
   right: three tiles, a chart by day (done and failed bars, the cost as a line), the two breakdowns
   and the latest pictures.
