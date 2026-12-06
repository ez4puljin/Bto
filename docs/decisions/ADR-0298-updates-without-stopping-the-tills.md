# ADR-0298: An update never stops the tills: held requests, a quiet swap, doors left alone, and a way back by itself

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-07 |
| Deciders | Owner (2026-12-07 03:47 UB: «Маргааш систем бүхэлдээ ажилд орно. Ажилж байхад claude code ашиглан хөгжүүлэлт хиймээр байна. Гэхдээ систем ажилласан хэвээр, Касс систем дээр огт зогсолт хийгдэхгүй байхаар.»), Claude (a project thread) |
| Amends | ADR-0196 #4 (the single processes), ADR-0204 (auto-deploy), ADR-0067 (the edge's update) |

## Context

Bto goes into real use on 2026-12-07 and development goes on during opening hours: every push to `main` is put on the real system within minutes (ADR-0204), often ten times in a few hours. The deploy logs of 2026-12-07 (run `765b02fd`) show what a deploy did to the people using it:

- **The tills**: `deploy/edge/setup.sh` ran `up -d --build --wait`, which replaced the till server (`edge`) and, with it, the kiosk's Caddy (`kiosk`, which depends on it). From the old edge's removal to the new one listening: **about 6 s**, during which every till request failed and the kiosk showed «Пос сервер холбогдохгүй байна — Борлуулалт бүртгэгдэхгүй». Most deploys touch the api, so most deploys did this.
- **The centre's primary api** (one process, ADR-0196 #4): **8-12 s** with nothing listening; Caddy retried for 10 s, so the slow end failed.
- **The door** (`web`, the centre's Caddy, which is also the way the Cloudflare tunnel and the edge's sync come in): replaced at every deploy, **1-2 s** closed, although an api-only change leaves its pages identical. The kiosk likewise.
- **A failed deploy** that had already replaced the primary api left the centre down until someone noticed (2026-11-27: an hour). The edge had no way back at all.
- What the logs call 30 s of «Healthy» waiting for `web` and `kiosk` is Docker's 30 s health interval, not downtime.

## Decision

1. **Requests wait instead of failing.** The kiosk's Caddy (`Caddyfile.edge`) and the centre's (`Caddyfile.store`, the primary api's routes) retry a request no process received for up to 30 s (`lb_try_duration 30s`, every 250 ms). A swap of 4-12 s becomes a click answered a few seconds late. Only a request that never reached a process is sent again, so nothing is recorded twice (a till sale carries its client id besides).
2. **The till server is swapped alone, at a quiet moment.** `deploy/edge/setup.sh` builds both images while the old ones serve, keeps the running ones as `:edge-previous`, then replaces the kiosk only when its pages, its Caddyfile or its settings changed (`door_unchanged`, `deploy/swap-lib.sh`), and the edge with `--no-deps` (the kiosk stays up and holds the requests). Before each swap it waits for no card payment waiting for the terminal and no sale in the last 15 s, at most 120 s (`EDGE_QUIET_SECONDS`, `EDGE_QUIET_MAX_SECONDS`); then it goes ahead anyway, as #1 covers it. The kiosk is replaced before the edge, so a changed Caddyfile is in place before the swap it protects. A first install still starts everything with one `up`.
3. **A door whose pages did not change is left running** (`open_door` in `deploy-lib.sh`): the running container's `/srv` digest, Caddyfile and compose config hash are compared with the new image and files; equal = not replaced. Anything that cannot be read = replaced, as before; `rollback.sh` (`--force-recreate`) always replaces it.
4. **A broken new version is taken back by itself.** A new edge or kiosk that does not become healthy is put back from `:edge-previous` at once and the deploy is reported failed (Telegram, the red `bto-deploy` status, the board). When `setup.sh` fails and the centre does not answer `/health` «ok» within a minute, `auto-deploy.sh` runs `rollback.sh`; it refuses past a migration (ADR-0196 #3), and then the alarm says the centre is down.
5. **Migrations stay additive while the company works.** The old api runs on the new schema for the minutes between `migrate` and the swap, and a rollback needs the old code to fit it: a migration adds (tables, nullable columns or columns with a default, indexes with `CONCURRENTLY` where a big table is written during the day); renaming or dropping a column or table, or changing its type, is done in two pushes (stop using it, then drop it in a later push). `lock_timeout=10s` (migrate.ts) already keeps a migration from queueing the whole store behind a lock.

## What is still not zero

- A till request made during a swap waits 4-7 s (the edge) or about 1 s (the kiosk's Caddy restart, only when its pages changed; a request in that second fails once and the till's own retries or the cashier's second press go through).
- The primary api keeps 8-12 s of waiting for the office's web pages; the apps go to the rolled replicas and do not wait.
- The edge's sync to the centre and QPay at the till go through the centre, so they wait with it; sales do not (the edge works offline, ADR-0063).
- A migration that is not additive can still break the old code for the minutes of a deploy (#5 is a rule, not a check).

## Alternatives considered

- **Updating the tills only at night.** Simple, but a till fix would wait for the evening and the centre and the edge would run different versions all day; #1 and #2 make a daytime swap a few seconds of waiting, which the owner's rule allows.
- **Two till servers behind the kiosk.** The edge keeps per-till state (the outbox, the card terminal attempts, the e-Barimt queue) in one process and one database; running two would need that work split first. Not worth it for a 4-7 s swap that #1 already hides.
- **A second primary api during the swap.** The primary keeps state in its memory (sign-in limits, the e-Barimt print's secrets, the server panel, ADR-0192); two at once would split it. #1 hides the gap instead.

## Related

ADR-0196, ADR-0204, ADR-0205, ADR-0206, ADR-0067, ADR-0063, `deploy/edge/setup.sh`, `deploy/swap-lib.sh`, `deploy/store/deploy-lib.sh`, `deploy/store/auto-deploy.sh`.
