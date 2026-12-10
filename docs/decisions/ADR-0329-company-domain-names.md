# ADR-0329: The company's own names under bto.mn: app, orgil, staff

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-10 |
| Deciders | Owner (2026-12-10: «Байгууллага domain өөрчлөх хэрэгтэй байна. Үндсэн байгууллага bto.mn …»; on the card: bto.mn's DNS stays at Datacom), Claude |
| Amends | ADR-0188 #1 and #3, ADR-0189 (more than one outside name) |

## Context

Bto answers outside the store as `app.puljika.site`, a public hostname of the owner's Cloudflare tunnel. The company's own domain is `bto.mn`, registered and served by Datacom (datacom.mn), with office mail (mail.mn), the website, erkhet, erxes and pos on it. The owner keeps its DNS at Datacom.

## Decision

1. Three names: `app.bto.mn` (the office's web and the api, like `app.puljika.site`), `orgil.bto.mn` (the stores' app «Оргил»: every page that is not `/orgil/*` goes to `/orgil/`), `staff.bto.mn` (the staff app in a browser: every page that is not `/m/*` goes to `/m/`). `/api`, `/health` and the privacy page answer under every name.
2. They reach the PC through the same tunnel. Since `bto.mn` is not a Cloudflare zone, the names are Cloudflare for SaaS custom hostnames of the owner's Cloudflare zone; Datacom holds only a CNAME per name (and the validation records Cloudflare asks for). No existing `bto.mn` record changes.
3. Caddy takes each name from its own variable (`STORE_PUBLIC_HOST_WEB`, `_ORGIL`, `_STAFF`; `setup.sh` adds the bto.mn values); the country rule and the HTTPS redirect cover them as they cover `STORE_PUBLIC_HOST`.
4. `app.puljika.site` stays, unchanged: the installed APKs, QPay's callback and the Facebook webhook use it. A later APK may start on `app.bto.mn`.

## Consequences

The new names answer only once Cloudflare routes them; until then the change is inert. Cookies and storage belong to an origin, so a person moving from `app.puljika.site` to `app.bto.mn` signs in once more.
