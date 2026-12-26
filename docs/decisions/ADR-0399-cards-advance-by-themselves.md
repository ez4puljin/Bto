# ADR-0399: a card moves forward by itself while its order is prepared

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-25 |
| Decider | Owner (2026-12-25, a decision card on the study of the warehouse lead's work: «Эхлээд карт өөрөө урагшилна»); the mechanism is Claude's |
| Amends | ADR-0126 (its rejected alternative «Moving the card automatically when the last warehouse finishes», the owner's choice of 2026-10-31), ADR-0129 (one stage at a time, for a person's move) |

## Context

Between 2026-12-07 and 2026-12-24 the warehouse lead moved about 400 cards a day by hand, some 220 of them forward through the preparation stages, after the keepers had already told Bto what they did. 530 of 1,653 cards stood on «Бэлдсэн» before their warehouses were done, so the board did not say what was ready.

## Decision

1. A pipeline names up to three stages: `printed_stage_id` (its pick list was printed), `picking_stage_id` (a warehouse's part was taken, handed out or confirmed), `prepared_stage_id` (every part is done, also when an edit takes the last unfinished warehouse off). Null: that step moves nothing. Each is a live stage of the pipeline with the action NONE or PICK; one that is archived or changes its action is cleared by the save. «Самбарын тохиргоо» edits them; a save without the fields keeps them.
2. The card only moves forward, and only when every stage from where it stands to the target is NONE, CONFIRM or PICK. A sale, a transfer into the hall, a cancel and every move back stay a person's press. A target with the action PICK turns a confirmed order to PICKING, as a move by hand does. An order that is a draft, sold, cancelled or archived does not move.
3. The move is written in the transaction of the print report, the start or the count (`SalesCardAdvanceService`), in `sales_stage_moves` with `auto = true` and the actor who did it. It asks neither the MOVE right of the target nor that the stage is visible to the actor: the pipeline's setting decided it.
4. `POST /sales-orders/pick-lists-printed` is sent by the web's print pages when they print a pick list or a batch's sheet. It moves cards for holders of `sales.orders.pick`, `sales.orders.pickLead` or `sales.orders.moveAny`; anyone else's print is only a print. The print never waits for it.
5. A batch (ADR-0280) moves together: when all its orders were printed, when one of them is begun, when all are packed. An order of a batch picked alone moves no card; the batch's next step does. An order taken out of its batch, or freed when the batch is dissolved, goes where its own picking has brought it, and the rest goes on when the one taken out was all it waited for (added 2026-12-26: a packed order taken out stood on the print stage).
6. A board can show a card where it no longer is. A move names the stage it was seen on (`fromStageId`); a move back from a stage the card reached meanwhile answers 409 `STAGE_CHANGED`, because a move back into a picking stage takes the confirmed counts back. An app that sends no `fromStageId` is refused the same way for two minutes after the card moved by itself. A CANCEL stage is never refused.
7. The migration names the stages of the pipelines in use: the first that prints the pick list, «Бэлдэж буй…» and «Бэлдсэн…».

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Finding the stages by their names or actions at each step | The boards differ: «Бэлдсэн» runs PICK on four of them, «Бэлдэж буй» on one; a renamed stage would silently stop it |
| Issuing the sale too when the last warehouse is done | The owner keeps the sale and the receipts a person's press |

## Consequences

**Positive.** The lead moves cards only at the check, the sale and the exceptions; a card on «Бэлдсэн» that got there by itself is prepared.

**Negative.** Keepers who press the start and the confirmation together at the end move the card through «Бэлдэж буй» in one go. A card can still be put on «Бэлдсэн» by hand too early.

## Related

ADR-0126, ADR-0129, ADR-0179, ADR-0280, ADR-0387, docs/modules/sales.md.
