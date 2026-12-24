# ADR-0397: «Оргил» opens and takes an order while the server is off

| | |
|---|---|
| Status | Accepted (no migration, no api change) |
| Date | 2026-12-25 |
| Decider | Owner, 2026-12-18: «https://orgil.bto.mn/orgil апп server унтарсан үед ч ажилдаг байх хэрэгтэй байна»; 2026-12-25, asked to choose between an offline app, a cloud standby and a move to the cloud: «өөрөө мэдээд сонго. Server дээр ups тавьсан» |
| Amends | ADR-0303 (the browser copy needed the server to open), ADR-0225 (the kept copy was the staff app's alone) |

## Context

The town's power is rationed: the store's server goes off for about ten minutes, some days several times. Meanwhile orgil.bto.mn answered Cloudflare's 530 and the APK its offline page; a store could not look at a product nor finish an order it had begun. The server now has a UPS, which covers the short cuts and not a long one or a broken line.

## Decision

1. **The browser keeps the app.** `public-bto300/sw.js`, a service worker of the scope `/orgil/`, keeps the build's own files (`scripts/web-export.mjs` writes the list and a hash of the content into it) and the product pictures shown. A page is asked of the server first and opens from the browser when no answer comes in 5 seconds or a 5xx does. No api call is ever answered by it.
2. **The session opens from the stored store** (`identityStore`, as the staff app does). For the customer app the statuses 502–504 and 520–530 also mean «no connection»: they come from what stands before the server. The server's own 500 does not.
3. **The last answers are kept on the phone** (`src/customer/kept-queries.ts`, `bto.kept.v1`): the store, the checkout's choices, the categories, the home, the products looked at, the orders; at most 800,000 characters. Never the balance, invoices, payments, the statement, a quote or the chat. Another build's copy is left out; «Гарах» and an ended session remove it.
4. **The shop, the scanner and the cart work over the products the phone has seen** (`kept-shop.ts`). The cart is estimated by the staff app's `estimateQuote` and shown with «≈».
5. **An order waits and goes by itself.** It is the pending send that was there already, with its own Idempotency-Key: once the server answers, or the app is opened with one waiting, it is sent once, if it is younger than the key's life. The server prices and checks it on arrival; a refusal stays on the screen with its reason, and the cart is kept.
6. **It goes only while the app is open.** The line under every screen says so.

## Alternatives considered

| Alternative | Why not |
|---|---|
| A standby copy of the server in the cloud | Two places that take orders and stock have to be reconciled; monthly cost; the owner's stock and money would leave the store. |
| Moving Bto to the cloud | ADR-0026: once, after the last delivery; the tills need the LAN. |
| Background Sync, so an order goes with the app closed | Safari has none, and an order sent unseen could be refused unseen. |
| Downloading every product, as the rep's copy does | Megabytes over the store's line for each customer; most stores order what they have looked at. |

## Consequences

The first visit after this must be online. What a store has never opened is not found without the server. An order written before midnight for «today» and sent after it is refused, and the store chooses a day again. The browser copy takes about 13 MB on the phone; a release with a changed app downloads the changed files once more. Tests: `kept-shop.test.ts`, `kept-queries.test.ts`, `customer-session.test.ts`.

## Related

ADR-0079, ADR-0186, ADR-0225, ADR-0303, ADR-0377; `docs/modules/mobile.md` §1p.
