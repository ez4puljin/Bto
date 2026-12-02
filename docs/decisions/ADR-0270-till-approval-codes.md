# ADR-0270: A till's void is approved with a one-minute code; a camera operator checks each void

|           |                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                                          |
| Date      | 2026-12-02                                                                                        |
| Deciders  | Owner (2026-12-02: «Ахлах кассын цонх болон Заалны зохион байгуулагч систем дээрээс generate code гаргасан кодыг хийхэд баталгааждаг байхаар хий … Код 1 минут тутамд өөрчлөгддөг … Камерчин … баталгаажуулдаг»), Claude |
| Relates   | ADR-0104 (the till's tools and their supervisor PIN), ADR-0063 #4 (the edge's calls to the centre), ADR-0243 (positions carry roles) |

## Context

ADR-0104 approves taking goods off a till's cart (a removed line, a lowered quantity, a cancelled cart or parked basket) with a supervisor who picks their name and types their own, fixed six-digit PIN. A fixed PIN is learnt by the cashiers who watch it typed. The owner wants a code that changes every minute and is good once, shown to the head cashier and to the floor organizer, and a camera operator who checks every void against the cameras.

## Decision

1. Two rights: `pos.approval.codes` (show the code) and `pos.voids.review` (check voids). `POS_SUPERVISOR` gains the first; two new system roles carry them: `FLOOR_ORGANIZER` («Заалны зохион байгуулагч», with `expiry.items.manage`) and `CCTV_OPERATOR` («Камерчин»). An HR position gets them by linking the role (ADR-0243).
2. Codes are **per person**, kept on the centre in `pos_approval_codes` (migration 0139). `GET /pos/approval-codes/current` answers the person's open code, or issues a new random six-digit one valid 60 seconds (unique among the open codes, under an advisory lock). The web page «Супермаркет → Засварын код» and the staff app's «Засварын код» read it every two seconds, so the next code shows as soon as one is used.
3. The kiosk asks for the code for the three void reasons (`approval: { code }`); returns, e-Barimt steps and vouchers keep the PIN. The edge hands the code to the centre (`POST /pos/sync/approval-codes/consume`, 8 s), which takes it once (an `UPDATE … WHERE used_at IS NULL AND expires_at > now() − 15 s`) and answers whose it was; that person is the void's `approved_by`. Five wrong codes in a row lock a till's codes for a minute.
4. **Offline:** a code needs the centre. When the centre does not answer (`POS_APPROVAL_CODE_OFFLINE`), the kiosk shows the old supervisor PIN form for that void (ADR-0104 unchanged), so the till never stops.
5. The camera operator's check is a row of its own, `pos_void_reviews` (one per void, never changed), because `pos_voids` stays append-only. `GET /pos/void-reviews?reviewed=false|true` lists the voids with their lines; `POST /pos/void-reviews/:id` marks one checked (a second check keeps the first operator). The staff app's «Касс засвар» shows both lists; the web's «Хасалт» panel shows the operator.

## Consequences

- A void approved by code names the person whose code it was; one approved offline names the PIN's supervisor as before.
- The till's supervisor list (ADR-0124) does not limit codes: whoever holds `pos.approval.codes` may give one.
- `pos_approval_codes` grows by at most one row a minute per person whose screen is open; nothing deletes it yet.
