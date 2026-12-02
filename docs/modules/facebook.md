# Module `facebook` — contract (the company's Facebook Page, ADR-0276)

The Page `butenorgil` connected to Bto: the people who write to it on Messenger are answered in Bto («Facebook мессеж», `/facebook`), and a kept marketing picture is published to it («AI → Маркетингийн зураг → Хадгалсан зургууд → Facebook-т нийтлэх»). The connection is made on «Facebook холболт» (`/facebook/settings`).

Status: built 2026-12-02. Meta's side: the app «Bto» (use cases Messenger and Page management, no business portfolio) exists; the webhook address, the app secret and the Page token are entered after the deploy, then the app is published.

- **Code:** `apps/api/src/modules/facebook/`; web `apps/web/src/features/facebook/`; the privacy page `apps/web/public/privacy.html`.
- **Imports:** identity (audit, names, rights), marketing (`MarketingGalleryService.picture`, read only). Nobody imports facebook.
- **Tests:** `facebook-webhook.spec.ts` (the webhook's reading, the signature, the reply window).

## Owned tables (migration `0145_facebook`)

| Table | Holds |
|---|---|
| `facebook_settings` | One row: `verify_token`, the Page's id and name, `page_token_sealed`, `app_secret_sealed` (ERKHET_KEY_SECRET, contexts `facebook_settings.page_token` / `.app_secret`), `last_event_at`, `last_bad_signature_at` |
| `facebook_conversations` | A person by `psid` (unique): name, last message (time, preview), `last_incoming_at`, `unread` |
| `facebook_messages` | `mid` (unique), IN/OUT, text, `attachments` `[{type,url}]`, `sent_by` (a Bto user; null for the person and for Facebook's own inbox), `sent_at`. The app role cannot UPDATE |
| `facebook_posts` | A marketing picture's publication: PUBLISHED with Meta's post id, or FAILED with Meta's words. The app role cannot UPDATE or DELETE |

## Routes

| Route | Right |
|---|---|
| `GET /facebook/webhook` (Meta's verification), `POST /facebook/webhook` (events, signed) | `@Public()`, answered from abroad too (Caddy) |
| `GET`/`PATCH /facebook/settings` | `facebook.settings.manage` |
| `GET /facebook/conversations[?unread]`, `GET /facebook/conversations/:id`, `GET …/:id/messages[?before]`, `POST …/:id/read`, `POST …/:id/messages` (Idempotency-Key), `GET /facebook/unread` | `facebook.messages.answer` |
| `POST /facebook/posts` (Idempotency-Key), `GET /facebook/posts/image/:imageId`, `POST /facebook/posts/caption` (the model drafts a post's text from the picture) | `facebook.posts.publish` |
| `GET /facebook/page-posts[?after]` (the Page's posts with reactions, comments, shares and viewers), `GET /facebook/page-posts/:postId/comments`, `POST /facebook/page-posts/:postId/comments` (Idempotency-Key; `parentId` answers a comment) | `facebook.posts.publish` |

The company's public group (owner 2026-12-03) is one more setting, `facebook_settings.group_url` (migration 0146, `PATCH /facebook/settings { groupUrl }`, a `https://www.facebook.com/groups/…` address or null). `GET /facebook/page-posts` returns it as `groupUrl`; the posts page then offers «Групп руу» (copies the post's link and opens the group, since Meta has no API into groups since 2024).

Files and the model's answers (owner 2026-12-03, migration 0147): `POST /facebook/conversations/:id/files` (`facebook.messages.answer`, Idempotency-Key) sends an uploaded file of kind `facebook.attachment` (pictures, PDF, xlsx, docx, 25 MB) through the Send API's multipart upload and keeps it as a reply with `{ type, url: null, name }`; `POST /facebook/conversations/:id/draft` returns the model's draft (nothing sent; purpose `ASK`). `facebook_settings.ai_mode` is `DRAFT` (the web drafts when an unread conversation opens) or `AUTO`: after a person's message the api waits 20 s in process (a restart drops it; it answers only when the last message is still the person's and the 24-hour window is open) and sends the model's answer, kept with `facebook_messages.by_ai` (sent_by NULL), leaving the conversation unread. The instructions forbid inventing prices, stock, discounts or dates.

## Rules

- Meta is called only by `FacebookSettingsFlowService`, `FacebookInboxFlowService` and `FacebookPostFlowService`, never inside a transaction; the token travels in the Authorization header.
- The webhook checks `X-Hub-Signature-256` against the raw body before it reads it; a wrong one is 403 and `last_bad_signature_at`. It answers as soon as the messages are kept; the names are asked from Meta afterwards.
- Replies: RESPONSE ≤ 24 h after the person's last message, HUMAN_AGENT ≤ 7 days, refused later (`FACEBOOK_WINDOW_CLOSED`). Meta's refusals are `FACEBOOK_REFUSED` with Meta's words in `params.detail`.

- «Facebook постууд» (`/facebook/posts`, added 2026-12-02) asks Meta each time: nothing of a post or a comment is stored, only the audit row of a comment written as the Page. Viewers are Meta's `post_total_media_view_unique` (it replaced reach in 2026; «—» when Meta will not say). Sharing opens Facebook's own share window: Meta lets no app post into a group (Groups API removed 2024) or a Messenger chat.
- The drafted text is counted as an `ASK` of the model (the purposes are a CHECK; no migration). The instructions forbid inventing a price, a date or a phone that is not on the picture or in the note.
- Rights the Page token needs from Meta: `pages_messaging`, `pages_manage_metadata`, `pages_read_engagement`, `pages_manage_posts`, `pages_show_list`; for the posts page also `pages_read_user_content` (others' comments), `pages_manage_engagement` (answers) and `read_insights` (viewers). A right added on Meta's side reaches the token only after the admin consents again (Graph API Explorer with those rights, then «Generate» in Messenger API Settings).

## Connecting the Page (the owner, once)

1. Meta app → Messenger → Configure webhooks: Callback URL `https://app.puljika.site/api/v1/facebook/webhook` and the verify token from «Facebook холболт»; subscribe `messages` and `message_echoes`.
2. App settings → Basic → App secret → «Facebook холболт» step 2.
3. Messenger → Generate access tokens → connect `butenorgil` → Generate token → step 3. Saving checks the token and subscribes the Page.
4. App settings → Basic: Privacy Policy URL and User data deletion URL `https://app.puljika.site/privacy.html`, an app icon; then Publish.
