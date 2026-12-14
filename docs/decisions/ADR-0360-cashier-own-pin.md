# ADR-0360: A cashier changes their own PIN at the till

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-14 |
| Decider | Owner (2026-12-14, «Кас өөрийнхөө ихээр нэвтэрсэн үедээ касын пин кодоо нэвтрэх пингээ өөрчлөх боломжтой бол хуучин пингээ хийгээд шинэ пингээ хийгээд өөрчлөх боломжтой бол касын дэлгэцнээсээ өөрчлөх боломжтой бол») |
| Builds on | ADR-0063 (centre and edge), ADR-0064 (PINs), ADR-0104 (approvals with the same PIN) |

## Context

A cashier's six-digit PIN was set only by an admin (Супермаркет → Кассчид → «Засах»,
`PUT /pos/cashiers/:userId/pin`). The cashier could not change it themselves, so a PIN another
person had seen stayed in use until someone asked the admin. The same PIN also approves voids and
returns as a supervisor, so it is worth keeping private.

## Decision

1. The till's menu has «ПИН солих» for the signed-in cashier: the current PIN, the new PIN and the
   new PIN again. Nobody else's PIN can be changed there.
2. A new PIN is six digits and is refused (`POS_PIN_WEAK` 422, `reason`) when it equals the old
   one, is one digit repeated (111111) or is a run of digits up or down, wrapping past 9
   (123456, 890123, 654321). `pinWeakness` in `@tugeel/shared/pos` holds the rule; the kiosk, the
   edge and the centre all apply it.
3. The edge checks the old PIN against its snapshot first (the same five-tries lock as a sign-in),
   then sends `POST /api/v1/pos/sync/cashier-pin` `{ userId, oldPin, newPin, tillCode }` with its
   edge token. The centre checks the old PIN again in one transaction (row locked, the same lock:
   five wrong tries lock for a minute), stores the new argon2id hash, sets `pin_set_at` and
   `pin_set_by` = the cashier, clears the lock and writes the audit row `PIN_CHANGED_BY_SELF`
   (who, the edge, the till; never a PIN or a hash).
4. With the centre out of reach the PIN is not changed (`POS_PIN_CHANGE_OFFLINE` 503); the edge
   never keeps a PIN the centre has not. After a change the edge pulls the snapshot at once, so the
   new PIN works on that edge's tills right away; other edges take it at their next pull (60 s).
   The kiosk says so when that pull failed (`live: false`).
5. The cashier's open session goes on; the next sign-in and approval use the new PIN.
6. A forgotten PIN is still set by the admin's «Засах»; nothing there changes.

## Consequences

- No migration. One centre route, one edge route (`POST /edge/v1/auth/pin-change`), two error
  codes, one menu item.
- Until another edge pulls, the old PIN still opens that store's tills for up to a minute.
