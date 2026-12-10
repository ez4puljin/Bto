# ADR-0301: The staff app in a browser under `/m/`, for the iPhones, signed in on the office's cookie routes

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-08 |
| Deciders | Owner (2026-12-08 «apple developer эрх хараахан авч амжаагүй боловч ios хэрэглэдэг ажилчдыг web -ээр цаг бүртгэл Яг андройд апп ашиглаж байгаа шиг ашиглуулмаар байна», «Андройд .apk шиг адилхан харагддаг бүх үйлдэл хийдэг байхаар сайжруул»), Claude (a project thread) |
| Amends | ADR-0061 #4 (the browser copy uses the cookie transport, not the native one), ADR-0188 / ADR-0189 (one more path on the outside name), ADR-0204 / ADR-0215 (the staff app's sources now rebuild the web image) |

## Context

Some staff carry iPhones. Without an Apple developer account the staff app cannot be put on an iPhone (no App Store, no TestFlight, and a free signing lasts seven days and needs a Mac). Expo Go was considered: it loads only Expo's own native modules (the app's Bluetooth Classic printer module is not one), it runs a development bundle from a server that must stay up, its App Store build follows Expo's newest SDK and stops loading an older one, and every person would open the project from a link: not a tool for ordinary staff. The app already runs in a browser (`pnpm mobile:web`, react-native-web, `*.web.ts` files for storage, uploads and fonts), so the same screens can be served to Safari and added to the home screen.

## Decision

1. **One more build of the same app.** `pnpm --filter @tugeel/mobile web:export` exports the staff variant for the browser (Expo's single-page web export, `experiments.baseUrl` `/m`, about half a minute) with `public/` (the page's HTML with `viewport-fit=cover` and Apple's home-screen tags, a web manifest, the icons) and ZXing's `.wasm` copied beside it. The web image builds it in its own stage when built with `STAFF_WEB=1` (the centre's compose) and serves it under `/srv/m`; the till server's kiosk and CI's images keep `STAFF_WEB=0` and an empty `/m`.
2. **Served under `/m/` by the centre's Caddy**, on the LAN and on the outside name (the country rule of ADR-0189 still applies): hashed files cached for a year, the page itself `no-cache`, so an update reaches every iPhone at its next opening. Unlike the office's pages, `/m/` allows the position, the camera and the microphone (`Permissions-Policy`) and `blob:` media (a count's clip).
3. **Sign-in on the office's routes** (amends ADR-0061 #4 for the browser only). A browser always sends `Origin`, so the native routes refuse it, and keeping a readable refresh token in a page is what #4 forbids. In a browser (`src/api/staff-auth.web.ts`) the staff session signs in with `POST /auth/login`, refreshes with `/auth/refresh` and signs out with `/auth/logout`: the refresh token stays in the httpOnly, same-origin cookie, and the stored session holds only the user and a marker, in `localStorage` so the home-screen app stays signed in after it is closed. The api is unchanged. The office's web on the same browser shares that cookie (one session, one sign-out).
4. **What a browser does not do**, and the app leaves out there: the Bluetooth label printer (no iPhone browser reaches Bluetooth; the screen says the printer is not available, as on any phone without it), the fingerprint sign-in (the password is asked), the rep's copy kept for working without the server (ADR-0225; it needs the phone's disk), and the APK's own updates (the page is always the newest). The position, the camera (scanning with ZXing, photos), the map, calls (`tel:`) and the notices (read while the app is open, as on Android) work as on a phone.
5. **Deploys.** A change under `apps/mobile` (not its tests or Android plugins) is a web-only update (`setup.sh --only-web`); its `package.json` and tsconfig files stay a whole update; the till server is not rebuilt for the app's sources.

## Consequences

- An iPhone user opens `https://app.puljika.site/m/` in Safari, «Share → Add to Home Screen», and signs in with the phone number and password; «Ирц» asks for the position the first time.
- The staff app's screens now reach the iPhones minutes after a push, without an APK; Android keeps the APK (its printer, its fingerprint, its offline copy).
- When an Apple account exists, an iOS build of the same Expo project can replace the browser copy; nothing here stands in its way.
