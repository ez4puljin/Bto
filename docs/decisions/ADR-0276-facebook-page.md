# ADR-0276: The company's Facebook Page in Bto: Messenger answered in Bto, marketing pictures published to the Page

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-02 |
| Decider | Owner («https://www.facebook.com/butenorgil энэ бол манай байгууллага fb үндсэн page хэрхэн холбох вэ?», then «Хоёуланг зэрэг»: the Messenger inbox and publishing, together) |

## Context

The company answers its customers on the Facebook Page `butenorgil` in Facebook's own inbox, outside Bto, and sends the marketing pictures Bto makes (ADR-0261, ADR-0264) by hand. Meta's Messenger Platform (read 2026-12-02 on developers.facebook.com, the overview updated 2026-03-23) needs a Meta app, a Page access token and a webhook on a public HTTPS address. App Review and Business Verification are "not required if you only send and receive messages for your own Facebook Page"; while the app is in Development mode only people with a role on the app reach the webhook, so the app is published (a privacy policy and a data deletion address, no review). The owner created the app «Bto» on 2026-12-02 with the use cases «Engage with customers on Messenger from Meta» and «Manage everything on your Page», without a business portfolio; Meta listed no requirements for them.

## Decision

1. A module `facebook` (imports identity and marketing's gallery, read only; nobody imports it) owns `facebook_settings`, `facebook_conversations`, `facebook_messages` and `facebook_posts` (migration `0145_facebook`). Meta is called only from its flow services, between transactions, through the module's own `FACEBOOK_FETCH`, Graph API v26.0 (released 2026-07-29).
2. The connection is one row: the Page token and the app secret, each sealed under ERKHET_KEY_SECRET with its own context, never returned, logged or audited; the Page's id and name; a verify token Bto makes for Meta's dashboard. Saving a token asks Meta which Page it is (`/me`) and subscribes the app to its `messages` and `message_echoes` (`/{page}/subscribed_apps`); a refusal saves nothing. `facebook.settings.manage` holds the screen «Facebook холболт» (`/facebook/settings`).
3. A message is written once and kept by Meta's `mid` (unique): a webhook delivered twice, or the echo of a reply sent from Bto, is kept once; an echo of a reply typed in Facebook's own inbox is kept as OUT without a Bto author, so Bto shows the whole conversation. A conversation is a person's page-scoped id with their name (asked from Meta after the webhook answers), the unread count and `last_incoming_at`. A reply is a RESPONSE within 24 hours of the person's last message, carries the HUMAN_AGENT tag up to 7 days, and is refused (`FACEBOOK_WINDOW_CLOSED`) later, as Meta refuses it. Bto sends no message nobody typed: no bot, no broadcast. `facebook.messages.answer` (OFFICE by default) holds «Facebook мессеж» (`/facebook`), which reads new messages every 10 seconds.
4. The webhook `GET|POST /api/v1/facebook/webhook` is `@Public()`, out of the published contract, and is the only api address the store's Caddy answers outside `STORE_PUBLIC_COUNTRIES` (with the static `/privacy.html`), because Meta calls it from abroad: it trusts nothing but the X-Hub-Signature-256 HMAC of the body as it arrived (kept raw by `http-app.ts` for that path only) under the app secret. A wrong signature is answered 403, keeps nothing and is shown on the settings screen.
5. A kept marketing picture is published on the Page with a text (`/{page}/photos`) by «Facebook-т нийтлэх» in the gallery, for `facebook.posts.publish`; each attempt, a refusal too, is a `facebook_posts` row and an audit row.
6. `/privacy.html` (web's public folder) is the privacy policy and data deletion address Meta's app settings link to. A person's request to delete their messages is done by hand: the app role may delete a message row but never change one.

## Consequences

Customers' Messenger conversations live in Bto beside its other records, and staff answer them without Facebook's inbox. Comments on posts, a draft order from a conversation, Instagram and lead forms are later steps on the same connection. Meta's attachment addresses expire after a while, so an old picture in a conversation may stop showing. If Meta later asks for Advanced Access, the owner adds themself to the «Blo Bla» business portfolio, verifies the business and submits App Review; nothing in Bto changes.

## Related

ADR-0188, ADR-0189 (the public name and its countries), ADR-0162 (sealed secrets), ADR-0224 (the customer app's chat), ADR-0261, ADR-0264 (marketing pictures).
