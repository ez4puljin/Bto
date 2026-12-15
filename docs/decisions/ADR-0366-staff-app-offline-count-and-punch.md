# ADR-0366: The staff app counts stock and punches attendance without a connection

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-15 |
| Decider | Owner (2026-12-15: «ажилтны апп тооллого хийхэд Offline байсан ч барааны баркод уншиж тоо оруулах боломжтой болго. Мөн цагийн ирц сервер холбогдож чадахгүй үедээ ажлын байршил дээр ирсэн дарахад Сервертэй дахин холбогдоход ирц бүртгэгддэг байхаар сайжруулалт хий.») |

Builds on ADR-0131 (attendance), ADR-0176 (the count by product), ADR-0225 (the rep's outbox) and ADR-0301 (the staff app in Safari).

## Context

A warehouse often has no signal, and the centre itself sometimes stops (`server-power-outages`). The count screen sent every number at once and lost it without an answer; «Ирсэн» refused without the server. The rep's outbox (ADR-0225) already keeps orders on the phone; counts and punches had nothing like it.

## Decision

1. **One queue kind for what waits on the phone** (`apps/mobile/src/later/`). Each entry is written to the phone's storage before a request leaves, sent oldest first one at a time, by itself at start, when the session is online again, back in the foreground and on the outbox's timer (30 s growing to 2 min). No answer, a 5xx (the tunnel's 502/530 while the centre is off), 401 or a key still running stops the run; any other answer is a refusal kept on the entry with its problem, shown, and removable by the person. Per server and user (`bto.punches.v1`, `bto.countQueue.v1`).
2. **Stocktake.** `GET /stock-counts/catalogue` gives every active product with its current units, whether the unit counts in fractions, and its barcode lookup keys; the phone keeps it as one file (`<documents>/bto-counts/`), downloaded when the count list or a count is opened online and it is missing or older than six hours. Without the server a scan is found in it by the server's own keys (`lookupCandidates`), a search by the words of the name or the code; a code the list does not know is still counted by its digits, «Уншсан баркодын нэгжээр», and placed by the server's barcode lookup when it goes (a box's code in boxes); one the server does not know either is refused `COUNT_OFFLINE_CODE_UNKNOWN`. A number that finds no server waits on the phone under the key the form already had, so a request that did arrive is counted once; numbers are entries that add up in the counter's own session (ADR-0176), so a late one never replaces another counter's. «Тоолж эхлэх» without the server marks the count begun on the phone; the session opens on the server with its first number (`COUNT_SESSION_REQUIRED` → open, send again). «Илгээх» sends the waiting numbers first and refuses to close the session while any wait. The count list and a count's session are kept from their last answer and stand in without the server.
3. **Attendance.** «Ирсэн» / «Явсан» without the server keeps the punch on the phone with the place and the fix of the press, after the same checks the phone makes online (the sites from the last `me` answer kept on the phone). It goes to the new `POST /hr/attendance/punch/offline` (`@Idempotent`), which checks the place like a live punch and dates the punch at the server's now less `elapsedMs`, the time the phone measured since the press: by its steady clock when the app ran throughout and the phone's clock agrees within two minutes (`STEADY`), otherwise by the phone's clock (`PHONE`). A phone clock set wrong at both ends therefore does not move the time; one changed between the press and the send is visible as `PHONE`. The punch must keep the day's turns (`ATTENDANCE_EVENT_ORDER`); one older than 72 hours is refused (`ATTENDANCE_OFFLINE_TOO_OLD`: a time request instead). The phone measures again at each send, so each send has its own key; the same punch arriving again within 15 minutes of an APP punch of the same kind is answered with the event already there.
4. **The office sees it.** `hr_attendance_events` gains `offline_arrived_at` (when the server got it) and `offline_clock` (migration 0214, additive, both NULL for every live punch). The day sheet of «Хүний нөөц → Ирц» writes «Сүлжээгүй үед дарсан · <when it arrived>-д ирсэн», adding «цагийг утасны цагаар тооцсон» for `PHONE`.
5. **The phone shows it.** The state, the button and the home follow the waiting punches; «Ирц» lists them («Утсанд хадгалсан, сүлжээ орохоор илгээгдэнэ») and says when the figures are the phone's copy; the count screen lists its waiting numbers («Илгээгдээгүй (N)») above the history, and the count list a «Илгээгдээгүй N» pill.
6. **Safari (`/m/`, ADR-0301).** The queues use the browser's storage and work while the page stays open; the product list is kept there when it fits (Safari keeps a few megabytes), otherwise a code read without the server waits by its digits. The page itself cannot be opened without a connection (no service worker).

## Consequences

A counter can scan and count in a warehouse without signal and the numbers arrive by themselves; a punch at the door counts at the moment it was pressed. The count's stock to compare (`expected_qty`) is still taken when a product's first number reaches the server: goods sold between the count and the send show as a difference, so the numbers should go as soon as there is signal. A clip recorded without the server is uploaded when its number goes; after the app restarts it is uploaded again. A punch dated by the phone's clock can be wrong when the phone's clock was moved; the office sees which ones.

## Related

ADR-0131, ADR-0176, ADR-0225, ADR-0281, ADR-0282, ADR-0301, `docs/modules/hr.md`, `docs/modules/inventory.md`, `docs/modules/mobile.md`.
