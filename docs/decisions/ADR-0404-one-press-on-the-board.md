# ADR-0404: the sales board works in one press

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-26 |
| Decider | Owner (2026-12-26: «самбар дээр гүнзгий анализ хийж энэ цонх дээр ажилдаг хүнийг хялбар ажилдаг болго»); the way is Claude's |
| Amends | ADR-0056 #3 and #7 (documents offered in a dialog and printed from a tab of their own), ADR-0057 #7 (the pipelines in a list on the left), ADR-0126 #2 (a keeper takes a part before confirming it) |

## Context

Measured on the live boards from 2026-12-21 to 12-26 (728 orders, 4,709 moves by hand, 930–1,290 a day):

- 94 % of the moves go to the very next stage, each a drag across the board or a menu of eleven stages. A sales order needs eight of them.
- Half of them (52 %) stand in 331 runs of three or more cards into one stage within a minute; the biggest is 66 cards. Every card was moved on its own.
- Three people make 92 % of the moves and spend some 20 minutes a day each on the repeated ones. They change boards about 50 times a day, a press at a time, to see whether something came in.
- A move answered after 1–1.5 seconds with nothing on the screen meanwhile. What a stage prints took a dialog, a new tab, the browser's print dialog, and closing the tab.
- 160 moves went back, 97 of them within two minutes by the same person.
- A card was about 265 px high: four on the owner's window, one and a half on a laptop.
- Keepers prepare from paper and press the start and the confirmation together; 590 of 654 lines were confirmed as ordered.

## Decision

1. **The next stage is a button.** A card, a batch and the open order carry a button named after the stage they go to next: the live stage after their own, past the CANCEL ones, as far as ADR-0129 and the MOVE right allow. A stage the user may not move into is never stepped over: there is no button then. Two VAT stages side by side (ADR-0302) are two buttons. Before a sale or a transfer the button waits, grey, until every warehouse is done, and says whom it waits for. The server's rules do not change.
2. **A one-press sale asks once.** Because one press is easily a wrong one, a stage that issues stock (SALE, TRANSFER) asks a yes with the customer, the number and the amount before the button's move; a dragged card goes as before. A CANCEL stage asks its reason and an ORGANIZATION stage its register number, as before.
3. **Many cards at once.** A card and a stage have a tick box; the ticked cards of one stage go on, print or change stage together from a bar at the foot of the board, or by dragging one of them. Each order is still its own request with its own `Idempotency-Key` and its own transaction: three on their way together, one at a time where stock is reserved or issued. The run shows how far it is and can be stopped; a refused order stays ticked and is named with its reason. One question and one printout serve all of them. Cancelling and the ORGANIZATION receipt stay one order at a time.
4. **«Буцаах» takes a move back** from its toast while the move has changed only the card's place: into a stage without an action, or the start of picking, when going back opens nothing a warehouse has confirmed. The take-back prints nothing. A stock step is never taken back this way.
5. **The answer shows at once.** The card fades while its move is on its way and stands in its new column with the server's answer, before the board is read again.
6. **Paper prints over the page.** A document is drawn unseen under the page and the browser's print dialog opens over it (`PrintHost` in the shell, one job after another); no tab opens. After the button's move the stage's documents go to the dialog at once; after a drag they are offered as before. The printable pages stay for their addresses. The report to the server (`pick-lists-printed`, ADR-0399) goes out as the dialog opens. A sales document still waits for its e-Barimt receipt up to 45 seconds (ADR-0352), now with a note in the corner; the receipt's data lives only while its job does.
7. **The pipelines are tabs** over the board, each with the number of its unfinished orders (`GET /sales-boards/counts`, everyone with `sales.orders.read`, read again every 30 seconds). A window without room for them has a select. The list on the left is folded unless the user opened it themselves; its button opens it again.
8. **The open order goes on.** «‹ 3 / 12 ›» steps to the orders before and after it in the column or the list it was opened from; the panel keeps its section, and the last section is remembered.
9. **A keeper confirms their own warehouse's part without starting it first.** A part nobody has taken, in a warehouse the user is a keeper of, shows its counts filled as ordered and «Батлах», which takes the part and confirms it in one press. Others, a lead included, still take it first. Enter goes from one count to the next and then to the button; the own warehouse stands first and its header stays in sight. Leaving with counts typed and not confirmed asks.
10. **Lower cards.** The same facts in fewer lines; the warehouses with their state are one folded line, the note keeps its colour.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| One request that moves many orders | A refusal of one would hold the others or need a partial answer; one order at a time keeps the locks, the numbers and the audit as they are |
| Printing in a hidden frame | The live server forbids framing (`X-Frame-Options: DENY`, `frame-ancestors 'none'`), and that stays |
| No question before a one-press sale | A sale is undone only by a return; one Enter is a cheap price |
| Moving a prepared card into the sale by itself | The owner keeps the sale and the receipts a person's press (ADR-0399) |
| A batch from the ticked cards | «Ачилтаар бэлдэх» already makes one; two meanings of a tick would confuse |

## Consequences

**Positive.** The usual step is one press where the card stands; a run of thirty cards is a tick and a press, with a yes before a sale. On a full board a window shows about 40% more cards at 1920×969 and a little under 30% more at 1536×730 and 1366×633 (the same 87 orders before and after, the list on the left folded).

**Negative.** The print dialog holds the board while it is open. Sales still go one after another, about a second each; the bar counts them.

**Follow-ups.** Measure the moves again after a week. «Нярав хяналт» is a pass-through (93–100 % leave it within a minute, by the same person): whether it is needed is the owner's question. A draft taken past it is reserved on the way since the same day (ADR-0129 amended 2026-12-26).

## Related

ADR-0056, ADR-0057, ADR-0059, ADR-0126, ADR-0129, ADR-0280, ADR-0302, ADR-0352, ADR-0399, docs/modules/sales.md, docs/ui.md.
