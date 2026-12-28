# Module `ai` — contract

Status: **built** 2026-10-13 within delivery 2 (ADR-0045); on Claude since 2026-11-06; the connection, data groups, limits and meter since ADR-0162 the same day. The owner asked for an assistant that answers questions in Mongolian from the company's own data, makes reports and keeps them.

ai depends on `identity` (access decorators, audit, idempotency) in code and on `integrations/llm` for the model. It reads catalog, inventory, partners and pricing data only through its own views in schema `ai`, connected as the read-only role `ai_reader`. Nobody imports it.

## 1. Owner's answers behind the design (interview of 2026-10-13)

- **Provider.** OpenAI first; Anthropic and a local Ollama are supported and chosen by configuration.
- **Method.** The model writes SQL; the system checks it with the PostgreSQL parser and runs it read-only, with limits.
- **Data sent to the provider.** The question, the dataset descriptions, earlier steps of the conversation, and up to 50 result rows so the model writes a summary.
- **Data the assistant reads.** Catalog; stock, movements and costs; customers, suppliers and credit; prices and discounts. Sales and finance come with their modules.
- **Personal data.** Phones, registration numbers and TINs, addresses and GPS points are shown and may be sent to the provider. This is the owner's decision; the legal question is SPEC §11 #24.
- **Who.** A new permission «AI асуулт», ADMIN only at first; since ADR-0162 it reads only the data groups the person's roles open.
- **Limits.** None at first; since ADR-0162 a month limit and a person's day limit, both optional, stop new work.
- **Keeping results.** History, Excel download, and saved reports that run again without the model.
- **Conversation.** Follow-up questions use the earlier steps.
- **SQL on screen.** Shown, folded under «Яаж тооцсон».
- **Saved reports.** Every holder of the permission sees and runs them. The author and an admin rename or delete them.

## 2. Owned tables and views (migration `0017_ai`)

| Table | What | Guards |
|---|---|---|
| `ai_conversations` | a person's conversation: owner, title (the first question, cut), created / updated | owner only (404 otherwise) |
| `ai_questions` | one asked question: conversation, asker, question, kind (`QUERY` / `CLARIFY` / `UNSUPPORTED`), SQL, explanation, summary, status, row count, truncated, duration, provider, model, input / output tokens, error code, created_at | append-only like `audit_log` (`REVOKE UPDATE, DELETE, TRUNCATE` + the `forbid_update_delete` trigger); never result rows |
| `ai_reports` | a saved report: name, SQL copied on the server from an answered question, source question, creator, deleted_at | soft delete; audited |

Since ADR-0162 (migration `0079_ai_settings`):

| Table | What | Guards |
|---|---|---|
| `ai_settings` | one row: the switch, provider, model, Ollama's address, the sealed key and its last characters, prices, the month and day limits | never deleted; only the api writes it; `ai_reader` has no access |
| `ai_usage` | one model call the provider answered: purpose (`ASK`, `INVOICE_CHECK`, `PRODUCT_READ` since ADR-0198, `RECEIPT_READ` since ADR-0210), person, provider, model, tokens, cost at that day's price (NULL when no price is known) | append-only like `ai_questions`; never a prompt or an answer |

Since ADR-0198 (migration `0103_product_ai`):

| Table | What | Guards |
|---|---|---|
| `ai_picture_settings` | one row: the background service's key, sealed, with its last characters, and the file of the company's logo | never deleted (`REVOKE DELETE, TRUNCATE … FROM app`); the key and its hint are both set or both null; `ai_reader` has no access |

Schema `ai` holds views owned by `migrator`; `ai_reader` has `USAGE` on the schema and `SELECT` on the views, `app` has neither. Every view lists its columns explicitly, calls built-in functions only and has no `security_invoker`; "today" is `(now() AT TIME ZONE 'Asia/Ulaanbaatar')::date`.

| View | One row per |
|---|---|
| `ai.categories` | category, with its full path and code range |
| `ai.products` | product, with its category path, status and readiness |
| `ai.product_units` | current unit of a product, with its factor and barcodes |
| `ai.warehouses` | warehouse, with its branch |
| `ai.stock` | warehouse × product: on hand, sellable, average cost, value, min / max, home shelf |
| `ai.low_stock` | product below its minimum in its home warehouse |
| `ai.stock_movements` | ledger line, with the document number, warehouse, shelf and cost |
| `ai.stock_documents` | stock document header (receipts, bin moves, adjustments, stocktakes, transfers); a receipt's warehouses are those of its standing lines (0255) |
| `ai.receipt_lines` | goods-receipt line, with the supplier and the unit cost; only the lines that stand, not the ones an edit replaced (0255, ADR-0336) |
| `ai.expiry_items` | a record of the expiry register: product, date, days left, the two counted quantities and their total, status, note, who recorded it (0090, ADR-0172); no liability; data group `stock` |
| `ai.customers` | customer, with contact, tax and credit fields |
| `ai.customer_addresses` | customer address, with GPS |
| `ai.suppliers` | supplier, with contact and bank fields |
| `ai.product_suppliers` | product × supplier link |
| `ai.price_profiles` | price profile version: the markups, the supermarket bulk threshold and the rounding, with the period (0019, ADR-0048) |
| `ai.product_prices_today` | product with prices today: the warehouse price per base unit, the whole pack and its price, the loose, supermarket and supermarket bulk prices, computed as the price service does (0019) |
| `ai.product_price_history` | a product's warehouse-price period with its profile (0019) |
| `ai.discount_programs` | discount program, with its status today and its steps as text |
| `ai.sales_orders` | customer order: number, status, customer, pickup or delivery, date, payment method, frozen totals, line count (0023, ADR-0055); its board, pipeline and stage by name, picked, delivered and archived times (0024, 0025, ADR-0056, ADR-0057). No row rights: `ai.ask` holders see every order, also on own-orders-only pipelines |
| `ai.sales_order_lines` | order line: product, unit and quantity, base quantity, home warehouse, reserved and backordered quantities, picked and delivered quantities, totals (0023, 0024) |
| `ai.invoices` | invoice: number, status, customer, order, branch, dates, payment method, totals and taxes, paid and open amounts, settlement, overdue and days overdue, line count (0026, ADR-0060) |
| `ai.invoice_lines` | invoice line: product, unit, quantities, prices, discount, total, tax type, rates and amounts, returned base quantity (0026) |
| `ai.payments` | voucher of the cash and bank books: kind, direction, money account and its branch, customer or journal account, amount, date, reference, who collected and recorded it, void fields (0026; since 0033 over the Finance Core's `fin.money_accounts` and `fin.accounts`, same columns, ADR-0089) |
| `ai.customer_balances` | customer: balance (negative = advance), open invoices, overdue amount, oldest due date, credit limit and hold (0026) |

The views never read `auth_sessions`, `password_resets`, `idempotency_keys`, `files`, `audit_log` or `import_rows`, and from `users` only `id` and `full_name`. `AI_DATASETS` (`semantic/datasets.ts`) describes every view and column in English. The prompt, the guard and the tests all use it. Mongolian names, the glossary and example questions live in `mn.json` (`ai.datasets`, `ai.glossary`, `ai.examples`).

## 3. Public API

None: nothing imports `modules/ai`. Inside the module:

| Piece | Use |
|---|---|
| `AskFlowService` (`ask-flow.service.ts`) | `status(actor)`, `ask(actor, { conversationId?, question })`: limits → prompt of the person's views → model → guard → reader → one repair → summary → log; it runs between transactions |
| `guardSql(sql, access)` (`sql/sql-guard.ts`) | parses with `libpg-query` and returns `{ ok: true, sql }` or `{ ok: false, reason }`; a view outside `access` is `DATA_ACCESS` |
| `AiReaderService` (`sql/ai-reader.service.ts`) | `run(sql, access, { maxRows, timeoutMs })` → columns, rows (strings), truncated; `access` is required; the pool over `AI_DATABASE_URL` is created on first use |
| `accessOf(permissions)`, `AI_GROUP_VIEWS` (`semantic/data-groups.ts`) | the views a person's `ai.data.*` permissions open |
| `AiSettingsFlowService` (`ai-settings-flow.service.ts`) | the connection, its check and the usage page; attaches to `LlmGateway` at start |
| `AiLimitsService` (`ai-limits.service.ts`) | the limits, the meter and their totals |
| `LlmGateway` (`integrations/llm`, ADR-0162) | what flows inject in place of `LLM_CLIENT`: `current()` for the state, `forWork({ purpose, userId })` for a metered client after the month's limit; the invoice check uses it too |
| `ConversationsService`, `ReportsService` | history and saved reports |
| `AI_DATASETS`, `buildInstructions()` (`semantic/`) | the semantic catalog and the prompt |

## 4. REST surface (`/api/v1/ai`)

| Route | Access | Notes |
|---|---|---|
| `GET /ai/status` | `ai.ask` | `{ configured, database, provider, model, budget, datasets }` (never the key; `budget` is a state without amounts, `datasets` the person's views) |
| `GET /ai/settings`, `PATCH /ai/settings` | `ai.settings.manage` | the connection and limits; `apiKey` is write-only; `provider: null` removes the saved connection (ADR-0162) |
| `POST /ai/settings/test` | `ai.settings.manage` | a free request to the provider with typed values, or the connection in force; saves nothing |
| `GET /ai/usage` | `ai.settings.manage` | the connection's state (`?check=true` asks again, otherwise kept 5 minutes), today's and the month's totals, the limit, the people |
| `GET /ai/picture-settings`, `PATCH /ai/picture-settings` | `ai.settings.manage` | product pictures (ADR-0198): `{ keyHint, keyUnreadable, secretReady, stampUrl, updatedAt, updatedBy }`; `apiKey` is write-only and `null` removes it; `stampFileId` is an uploaded `ai.picture_stamp` and `null` takes the logo away (the old file is marked DELETED) |
| `POST /ai/picture-settings/test` | `ai.settings.manage` | remove.bg's free account request with a typed key, or the saved one; `{ ok, reason, status, providerCode, credits, freeCalls }`; saves nothing |
| `POST /ai/questions` | `ai.ask`, Idempotency-Key | `{ conversationId?, question }` → the answer: conversation, question id, status, kind, explanation, summary, SQL, columns, rows (≤ 500), truncated. A replay returns the stored answer without rows; the web then calls `run` |
| `GET /ai/conversations` | `ai.ask` | own conversations, newest first, keyset |
| `GET /ai/conversations/:id` | `ai.ask` | own conversation with its questions (no rows) |
| `POST /ai/questions/:id/run` | `ai.ask` | the asker only: the SQL again (guard + reader) → columns, rows |
| `GET /ai/questions/:id/export` | `ai.ask` | the asker only: `.xlsx`, up to 20,000 rows |
| `GET /ai/reports`, `POST /ai/reports` | `ai.ask` | list; save `{ questionId, name }` from one's own answered question |
| `PATCH /ai/reports/:id`, `DELETE /ai/reports/:id` | `ai.ask` (creator) or `ai.reports.manage` | rename; soft delete |
| `POST /ai/reports/:id/run`, `GET /ai/reports/:id/export` | `ai.ask` | run again; `.xlsx` |

## 5. Rules worth knowing

- **Five barriers.** The curated views, the parser guard, the read-only role, the read-only transaction with timeouts and caps, and the log. Each would stop most mistakes on its own.
- **The guard.**
  - Exactly one `SELECT`; CTEs are `SELECT`s and never recursive.
  - Every node of the parse tree is of an allowed type; relations are `AI_DATASETS` views or CTEs in lexical scope (a schema-qualified name never matches a CTE).
  - Functions, casts and operators come from allow-lists.
  - No `INTO`, locking clause or parameter. The depth, node count, `||` count and length (8,000 characters) are limited.
- **The reader.**
  1. `BEGIN READ ONLY`, then separate `SET LOCAL`s: statement 15 s, lock 2 s, time zone, search path, `work_mem`, `jit = off`, no parallel workers.
  2. `DECLARE ai_c NO SCROLL CURSOR FOR <sql>`; the final text is parsed again and must be exactly one `DeclareCursorStmt`.
  3. `FETCH 501`: array rows, raw strings.
  4. `ROLLBACK`; the connection is destroyed.

  A timeout (57014) or a resource error (53xxx, 54xxx) is never sent back to the model for a repair.
- **The role** `ai_reader` (provisioned): `default_transaction_read_only`, `search_path = ai`, `timezone = Asia/Ulaanbaatar`, `statement_timeout` 30 s, `transaction_timeout` 60 s, `idle_in_transaction_session_timeout` 10 s, `client_connection_check_interval` 2 s (not on a Windows server, which refuses it: the owner's development PC since 2026-11-09), `CONNECTION LIMIT 4`; `temp_file_limit` only where the provisioning user is a superuser.
- **The prompt.**
  - The rules and the datasets, the glossary and examples from `mn.json`.
  - `current_date` instead of literal dates, so a saved report stays relative.
  - The last five steps (question, SQL, summary) go in the user turn as a delimited JSON block, marked as data.
- **The summary.** Written from at most 50 rows (cells cut at 200 characters, 20 KB in all) and shown as plain text. Without rows the web says so from `mn.json`.
- **Statuses.** `ANSWERED`, `CLARIFY` (the model asks back), `UNSUPPORTED` (the data is not there), `REFUSED` (the guard refused twice), `FAILED` (the database failed). Each is a normal 200 answer.
- **Others' data.** A conversation or question of someone else is 404. A report's SQL is always copied on the server; SQL from the client is never accepted. Every run and export passes the guard again.

**Images in a request (ADR-0122 #7).** A user turn of `LlmRequest.messages` may be parts — text and images as base64 with their media type — and every client maps them to its provider (Anthropic content blocks, OpenAI Responses `input_image` data URLs, Ollama `images`). The assistant keeps sending text; procurement's invoice check (`invoice-check-flow.service.ts`, `docs/modules/procurement.md`) is the first caller with a photo. The same rules hold: the call runs between transactions, nothing of the prompt or the answer is stored or logged.

## 6. Error codes introduced

`AI_NOT_CONFIGURED` (503: no provider, or no `AI_DATABASE_URL`), `AI_PROVIDER_FAILED` (502: timeout, network, HTTP error, refusal, unreadable answer; `params.reason`, `status`, `providerCode`), `AI_QUERY_FAILED` (422: a question or report run again, or exported, no longer runs; `params.code`), `AI_DATA_FORBIDDEN` (403: no data group, or a stored query outside the person's groups), `AI_BUDGET_REACHED` (429: the month's limit), `AI_USER_LIMIT_REACHED` (429: the person's day limit), `AI_KEY_SECRET_MISSING` (503: a key cannot be saved without `AI_KEY_SECRET`), `AI_PRICE_REQUIRED` (422: a month's limit for a model of unknown price). Also used: `NOT_FOUND`, `FORBIDDEN`, `VALIDATION_FAILED`, `IDEMPOTENCY_KEY_IN_PROGRESS`.

## 7. Audit

`ai_reports` CREATE (name, source question), UPDATE (the name, before and after), DELETE (soft). `ai_settings` CREATE and UPDATE (every fact before and after, whether a key exists and whether it changed; never the key, its sealed text or its last characters). Questions are their own log (`ai_questions`).

## 8. Screens (`apps/web`)

- **«AI туслах»** (`/ai`, menu «AI», `ai.ask`):
  - the conversations on the left, with «Шинэ яриа»;
  - the steps of the open conversation, each answer as a card: the summary as plain text, the table (numbers right-aligned, a note when cut at 500), «Яаж тооцсон» with the SQL folded, «Excel татах», «Тайлан болгох»;
  - the question box at the bottom: Enter sends; «Бодож байна…» while waiting; no double sending.

  An empty conversation shows example questions. When the assistant is not configured, a notice says what to set.
- **«Тайлангууд»** (`/ai/reports`): the saved reports with «Ажиллуулах», «Excel татах», rename and delete.
- Home: the quick action «AI-аас асуух».
- **«Тохиргоо → AI»** (`/settings?tab=ai`, `ai.settings.manage`, ADR-0162): the connection (switch, provider, model, key, prices, a free check, removal), the limits, and a table of ADMIN and the custom roles against «Асуух» and the seven data groups, saving at once through `PATCH /roles/:id`.
- **«Системийн төлөв»** (`/system/status`, `ai.settings.manage`): a card with the connection, today's and the month's questions, invoice checks, tokens and cost, the limit as a meter, the people, the last failure in plain words (a provider's code «credit» included) and a link to the provider's billing page, because no API gives the credit left.

Verified in the browser on 2026-10-13 at phone width (the dev database, no provider configured): the notice, the examples and the 16 datasets; a labelled test conversation inserted by hand showed its rows through `ai_reader` («42», «29,278.79»), was saved as a report, run and deleted on «Тайлангууд»; `nyarav` sees no AI menu and `/ai` answers «Энэ үйлдлийг хийх эрх танд алга». The test rows were removed afterwards.

## 9. Tests

- **Unit (Jest).**
  - `integrations/llm/llm-clients.spec.ts`: request shapes of the three providers (`store: false`, `output_config.format`, `stream: false`), parsing, refusals, cut answers, HTTP errors with the provider code but never the body, timeouts, unreachable hosts.
  - `sql/sql-guard.spec.ts`: report-shaped queries pass; about 60 refusals (DML and DDL, data-modifying and recursive CTEs, INTO, locking, `$1`, catalogs and business tables, CTE names behind a schema, dangerous and value-building functions, functions in FROM, JSON, XML and arrays, casts, regular expressions, `^`, qualified operators, ORDER BY USING, size limits).
  - `semantic/prompt.spec.ts`: mn.json covers the glossary, examples and datasets; the instructions describe every column; every worked example passes the guard; answer parsing; history as data; the summary limits.
  - `services/ask-flow.service.spec.ts`: no repair after a timeout, the first failure kept when the repair call fails, an answer without its summary, no summary for no rows, an answer outside the schema.
  - `common/config/env.schema.spec.ts`: the assistant's variables.
- **Shared (Vitest).** `ai/ai.test.ts` (`failureReasonOf`), `i18n.test.ts` (statuses and reasons).
- **Integration.** `ai-views.int-spec.ts` (the views equal `AI_DATASETS` column by column, only `ai_reader` reads them, no credential tables or user columns but the name; prices, stock values, low stock and discount status equal their services), `ai-reader.int-spec.ts` (typed columns and database text, the cut, batches, the Ulaanbaatar date, refusals before the database, repairable mistakes, the 300 ms timeout, no connection left; every worked example runs), `ai.int-spec.ts` (status and rights, an answer with rows and summary logged without rows, follow-ups with the earlier steps as data, repairs and refusals, clarify and unsupported, the idempotent replay without rows, owners only, Excel with numbers as numbers, reports and their rights and audit, a provider failure as 502 logging nothing; the assistant off answers 503).
- **Integrity.** `ai-reader-role.spec.ts`: what `ai_reader` cannot do even in a read-write transaction, no SECURITY DEFINER function it may run, PUBLIC without database or schema-public privileges, app without the views, the role's stored defaults, `ai_questions` append-only for app (42501) and migrator (23001).
- **Web (Vitest).** `features/ai/ai-pages.test.tsx`: the menu and the shortcut for `ai.ask` only, the not-configured notice, asking with an example and Enter (summary, formatted table, folded SQL, the key), «still working» on `IDEMPOTENCY_KEY_IN_PROGRESS`, rows fetched again for an older step and a timeout explained, saving a report, the reports list (run, author-only rename and delete, empty state).

## 10. Configuration

`LLM_PROVIDER` (`openai` | `anthropic` | `ollama`; empty = off), `LLM_MODEL`, `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_TIMEOUT_MS`, `AI_DATABASE_URL` (role `ai_reader`), `AI_POOL_MAX`, `AI_KEY_SECRET`. All are api only, and empty means unset. Tests never see a real key: the harness deletes `LLM_*` and scripts the fetch.

Since ADR-0162 a connection saved on «Тохиргоо → AI» overrides `LLM_*`, and removing it returns to them. Its key is sealed in `ai_settings` under `AI_KEY_SECRET`. A database backup alone does not reveal it; losing the secret only means typing the key again. A key goes only to its provider's own address.

## 11. Opening a module's data to the assistant

When another module is built (sales did in 0023–0025, finance in 0026):

1. Add views in schema `ai` in that module's migration.
2. Add their `AI_DATASETS` entries and the Mongolian names in `mn.json`.
3. Extend the view contract test.

A migration that changes a column an `ai.*` view uses recreates the view in the same migration.

## 12. Open items

- The owner's first real questions with their own key: collect wrong answers and improve the glossary, the examples or the views.
- SPEC §11 #24 (legal advice on sending personal data abroad) and #25 (provider retention terms; the monthly budget now has a field, ADR-0162).
- `temp_file_limit` on the managed database at go-live (architecture A6).
- Later, if asked: charts, scheduled reports.

## 13. Product readings and pictures (ADR-0198)

The registration form's «AI ашиглах» uses this module's connection and settings but lives in inventory (`ProductAiFlowService`, `docs/modules/inventory.md` §4), because it needs catalog and partners and nobody imports `ai`.

- **Reading.** A model call through `LlmGateway.forWork({ purpose: 'PRODUCT_READ' })`: the month's limit applies, the person's day limit (questions) does not; the call is on the meter and shows as «Барааны зураг уншуулсан» on «Системийн төлөв». The assistant being switched off switches the reading off too.
- **Pictures.** `PictureSettingsFlowService` answers `PictureGateway` (`integrations/picture`) as `AiSettingsFlowService` answers `LlmGateway`: the remove.bg key, opened at every call, and the logo's file. The key is sealed with `sealSecret(key, AI_KEY_SECRET, 'ai_picture_settings.api_key')`: a value sealed for the model does not open as this one, or the other way round. A cut-out is not on the meter: remove.bg's own account counts credits, and the settings card's «Түлхүүр шалгах» shows what is left.
- **Screen.** «Тохиргоо → AI → Барааны зураг» (`features/ai/picture-settings-card.tsx`): the key field (a password box; only «Хадгалсан (…WXYZ)» afterwards), «Хадгалах», «Түлхүүр шалгах» with the credit left or the reason in words, «Түлхүүр устгах»; the logo with «Лого сонгох / солих» (scaled to 512 px as a PNG, transparency kept) and «Логог авах».
- **Audit.** `ai_picture_settings` CREATE and UPDATE: whether a key exists, whether it changed, the logo's file id; never the key, its sealed text or its last characters.
- **Errors.** `PICTURE_NOT_CONFIGURED` (503), `PICTURE_PROVIDER_FAILED` (502: `params.reason`, `status`, `providerCode`); the key cannot be saved without `AI_KEY_SECRET` (`AI_KEY_SECRET_MISSING`).
- **Tests.** `integrations/picture/remove-bg.client.spec.ts` (the request, a non-PNG answer, refusals by code without their words or the key, timeouts, the account), `services/secret-box.spec.ts` (the two bindings), `product-ai.int-spec.ts`, `features/ai/ai-settings.test.tsx` (a typed key checked and saved once, a wrong key explained). No test reaches remove.bg: `PICTURE_FETCH` is scripted.
- **The staff app (ADR-0199).** «Бараа нэмэх» on the phone uses the same connection, key and logo; its picture is drawn by the api (`POST /product-registrations/ai/image`), which answers with the photo as taken when no key is saved or the service refuses.
- **Owner's steps on a new installation.** Type the model's key and the remove.bg key on «Тохиргоо → AI», upload the logo. `ai_picture_settings` is not copied by `store:seed` (the key is sealed with that PC's `AI_KEY_SECRET`).

## 14. Delivery notes read by the model (ADR-0210)

- **Where it lives.** inventory's `ReceiptNoteFlowService` (`docs/modules/inventory.md`); this module only meters it: `LlmGateway.forWork({ purpose: 'RECEIPT_READ' })`, under the month's limit, counted as «Падаан уншуулсан» on `/system/status` (`receiptReads`).
- **What the clients gained.** A user turn may carry a PDF file (`LlmContentPart` `{ type: 'document', mediaType: 'application/pdf', data }`): a `document` content block for Anthropic, an `input_file` with a data URL for OpenAI's Responses API; the Ollama client refuses it before any call. `LlmRequest.timeoutMs` asks for a longer limit for one call (a many-page note: 280 s); `LLM_TIMEOUT_MS` stays the floor.
- **What is kept.** No prompt, page or raw answer is logged or stored; the checked proposal built from the answer is (`receipt_note_readings.result`), with the model's name and, for a failure, the provider's reason, status and code.
- **What returns to the model.** Its own notes on a supplier's form (`receipt_note_templates.notes`, at most 2000 characters) go back with that supplier's next note as a hint. They were written from a supplier's document, so they are treated as data: bounded, labelled a hint in the instructions, and able only to shape a proposal a person checks. The person's own instructions for the reading (ADR-0420) go beside them, labelled as such, and win over the notes; they too only shape the proposal.

## In-app guide (local preview)

The web header loads the existing Markdown manual on demand. Search, navigation hints and
suggested questions stay on the device and work with the model disabled. The assistant routes
how-to questions here first, with an explicit choice to submit the original as a report instead.
An explicit explanation request uses POST /ai/guide (ai.ask, idempotent). It sends the
typed question and up to 1,800 characters of manual text, no page, account or business rows.
The response is plain text, never executed or used to form links. No SQL reader is required.

The optional explanation uses the active Anthropic connection and claude-haiku-5-5 only.
Normal reports keep their configured model. Tagged ASK usage (claude-haiku-5-5:guide)
is charged at the Haiku catalog rate and counts against both existing limits. The guide alone
has a monthly 10,000 MNT ceiling on recorded usage (fixed 3,621.67 MNT/USD, UB month).
A PostgreSQL session lock serializes admission through metering without an open transaction.
Contention, an unavailable provider or insufficient budget leave the free guide available.

The guide dialog keeps its own conversation in memory until reset or close. Local decisions
clarify responsibility for missing stock, the return channel and receipt actions, including
short follow-up answers. The separate manual search preserves the conversation when switching tabs.

With AI chat selected, POST /ai/guide/search (ai.ask, idempotent) sends a question, up to four
recent guide exchanges, the menu label, manual titles and an optional 1,800-character excerpt.
This history includes messages typed in free mode. No financial report thread is attached.
A validated article index selects local instructions. A reply without a match uses index -1.
Model replies render as plain text. Direct choices and known sensitive branches remain local.
Provider errors leave manual guidance available. The same Haiku and usage limits apply.
