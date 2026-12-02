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
| `POST /facebook/posts` (Idempotency-Key), `GET /facebook/posts/image/:imageId` | `facebook.posts.publish` |

## Rules

- Meta is called only by `FacebookSettingsFlowService`, `FacebookInboxFlowService` and `FacebookPostFlowService`, never inside a transaction; the token travels in the Authorization header.
- The webhook checks `X-Hub-Signature-256` against the raw body before it reads it; a wrong one is 403 and `last_bad_signature_at`. It answers as soon as the messages are kept; the names are asked from Meta afterwards.
- Replies: RESPONSE ≤ 24 h after the person's last message, HUMAN_AGENT ≤ 7 days, refused later (`FACEBOOK_WINDOW_CLOSED`). Meta's refusals are `FACEBOOK_REFUSED` with Meta's words in `params.detail`.

## Connecting the Page (the owner, once)

1. Meta app → Messenger → Configure webhooks: Callback URL `https://app.puljika.site/api/v1/facebook/webhook` and the verify token from «Facebook холболт»; subscribe `messages` and `message_echoes`.
2. App settings → Basic → App secret → «Facebook холболт» step 2.
3. Messenger → Generate access tokens → connect `butenorgil` → Generate token → step 3. Saving checks the token and subscribes the Page.
4. App settings → Basic: Privacy Policy URL and User data deletion URL `https://app.puljika.site/privacy.html`, an app icon; then Publish.
