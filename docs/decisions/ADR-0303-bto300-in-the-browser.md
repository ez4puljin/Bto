# ADR-0303: «Bto300» in a browser under `/bto300/`, signed in on its own httpOnly-cookie routes

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-08 |
| Deciders | Owner (2026-12-08 «Bto300 аппыг web-ээр саяны ажилтны апп шиг нэвтэрдэг байлгаж болох уу? Хамгаалалт дээр онцгой анхаарах хэрэгтэй»), Claude (a project thread) |
| Amends | ADR-0079 #3 (a store may also sign in from a browser), ADR-0061 #4 (a browser transport for customer sessions), ADR-0301 (the web image also serves «Bto300») |

## Context

Stores with an iPhone (or only a computer) cannot install the «Bto300» APK. ADR-0301 put the staff app in the browser the same day; «Bto300» is the same Expo project and already runs there. Its sign-in routes (`/auth/customer/*`) refuse any request with an `Origin`, so that a page never holds a readable refresh token; a browser always sends `Origin`.

What the web changes for security, looked at before building:
- **Who:** only stores the office linked to a phone (ADR-0079 #2); each sets its own password with the office's one-time code. The staff's shared password plays no part.
- **Reach:** the sign-in api is already on the outside name (ADR-0189) for the APK; a page on it adds no new door. The country rule (MN only) holds for `/bto300/` too.
- **Guessing:** the same limiter (5 failures per address and phone, 30 per address in 15 minutes), the 20-failure lock of the account and the code's 5 attempts apply; the browser routes call the same service.
- **Tokens in a browser:** the refresh token must stay unreadable to scripts; the access token (15 minutes) stays in memory, as in the staff copy.
- **What the APK had:** no fingerprint and no device binding for customers; nothing is lost.
- **What a session can do:** the store's own catalogue, account and orders; an app order waits for the office's confirmation (ADR-0079 #5), so a stolen session moves no stock or money by itself.

## Decision

1. **Browser routes** `POST /api/v1/auth/customer/web/{login,refresh,logout,password/setup}` (`CustomerWebAuthController`) over the same `CustomerAuthService`: the refresh token is set as the httpOnly, `SameSite=Strict` cookie `tugeel_crt` with path `/api/v1/auth/customer/web` (`Secure` in production and over HTTPS), never in a body; every one of the four answers only a same-origin call (Origin's host equal to Host), so no other site can sign a store in, refresh or end its session. The answers carry `Cache-Control: no-store`. The native routes keep refusing browsers; neither transport's token works on the other's routes, and the staff cookie `tugeel_rt` never refreshes a customer session nor the other way round. Session length (90 days without use), rotation, reuse detection and sign-out are unchanged.
2. **The copy.** `node scripts/web-export.mjs --variant customer` exports «Bto300» under base `/bto300` with its own name, icons and manifest (`public-bto300/`); the centre's web image builds it beside the staff copy (`STAFF_WEB=1`) and serves it at `/srv/bto300`. Caddy serves `/bto300/` with a strict CSP (`connect-src 'self'`, no other origin), allows only the camera (barcodes; no position, no microphone), `no-cache` for the page and a year for hashed files.
3. **In the app** `src/api/customer-auth.web.ts` routes `CustomerSession` to the browser routes; the stored session holds only a marker. In a browser «Bto300» keeps its storage keys under the prefix `bto300:` (`src/device/namespace.web.ts`), so it never shares a session, cart or saved phone with the staff copy on the same origin; the staff copy's keys are unchanged.

## Consequences

- A store opens `https://app.puljika.site/bto300/` (Safari: «Add to Home Screen»), signs in with its phone and password, or sets the password with the office's code.
- On a shared computer the session lasts until «Гарах» (as on a phone); the guide tells stores to sign out there.
- Any change under `apps/mobile` rebuilds both browser copies (a web-only deploy, ADR-0301 #5); the export adds about half a minute.
