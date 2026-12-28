# ADR-0425: a posted «Хөдөлгөөн» is cancelled with a reason, and its goods go back

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-28 |
| Decider | Owner (2026-12-28, over a posted move: «хөдөлгөөнийг цуцлах боломжтой байх. Цуцалсан шалтгаан бичигддэг байх»); #2, #4 and #5 are Claude's defaults, told to the owner |
| Migration | none |
| Amends | ADR-0371 #2 (only a DRAFT or SENT move could be cancelled, the reason was optional) |

## Context

A «Хөдөлгөөн» (ADR-0371) moves the stock the moment both sides have confirmed. One confirmed by
mistake could only be put right with a second move the other way, which both sides had to confirm
again, and nothing on the first said that it was wrong.

## Decision

1. A POSTED move may be cancelled too. The reason is required for every cancelled move, in the API
   and on the screen (1 to 300 letters). The move keeps its number, lines and confirmations and shows
   on top who cancelled it, when and why; the list shows the reason under the status.
2. Cancelling a posted move undoes what both sides confirmed, so it takes `inventory.transfers.manage`
   and the write scope of **every** location of the move: an admin, an unscoped person, or somebody
   who could have confirmed both sides. A keeper or a seller of one side alone cannot
   (`canCancel` in the API). A DRAFT or SENT move is cancelled by any holder of the right, as before.
3. The goods go back in the same transaction: each push the move made gets one in the other direction
   (`TransfersService.reversePushInTx`), noted with the move's number and the reason. The ledger is
   append-only, so the movement history keeps both. The goods return to the shelf they left (RECEIVING
   when that is archived); they leave the shelf they arrived on, else the one holding the most.
4. The home rule does not stand in the way: a warehouse takes back what it sent although the product
   lives elsewhere.
5. What the destination has sold since is not asked for: its stock may go below zero (ADR-0341).
6. `posted_at` is emptied (the table's check gives it to POSTED moves alone); the audit's CANCEL row
   keeps it with the pushes and their returns. A door lock (ADR-0381) no longer opens for the move.

## Consequences

- A cancelled move is final: it is not reopened; the right one is written as a new move.
- Two presses at once cancel once: the header is locked, and a cancelled move answers itself.
- Transfer orders (ADR-0035, ADR-0116) and hall movements on the boards are not touched: those are
  corrected in «Хөдөлгөөний засвар» (ADR-0314).
