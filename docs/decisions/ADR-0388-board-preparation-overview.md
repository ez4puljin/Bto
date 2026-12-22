# ADR-0388: «Бэлтгэлийн хяналт», the preparation numbers of every board, on the boards' own page

|          |                                                                                              |
| -------- | -------------------------------------------------------------------------------------------- |
| Status   | Accepted                                                                                     |
| Date     | 2026-12-23                                                                                   |
| Deciders | Owner (2026-12-23: «Агуулах ахлах болон Нягтлан харах боломжтой dashboard … Нэмэлт цэс хийх шаардлагагүй»), Claude |
| Amends   | ADR-0057 #7 (the page opened on the last board for everybody)                                |

## Context

The warehouse lead decides what every warehouse prepares first, on seven boards of ten stages each,
and had to open them one by one. The owner asked for the counts of the orders not begun, being
prepared and prepared, the board with the most orders and the warehouse whose goods take long, on
`/sales/boards` itself, each figure opening its board.

## Decision

1. A new right `sales.boards.overview`. Only ADMIN holds it by default; an admin ticks it on a
   position. The keepers' position already holds `sales.boards.manage` and `sales.orders.pickLead`,
   so neither tells the lead from a keeper.
2. `GET /sales-boards/overview` counts by the **order's status**, not by the stage its card sits on:
   not begun = DRAFT, SUBMITTED, APPROVAL_PENDING, CONFIRMED; being prepared = PICKING; prepared =
   PACKED. Stages are named and used differently on every board, and cards stand on «Бэлдсэн» while
   a warehouse is still picking.
3. Late = the delivery day has passed and the order is not prepared. A wait runs from the order's
   confirmation (its entry while unconfirmed).
4. Per board and warehouse: the parts not taken and being picked, and the longest wait. Two lists of
   ten orders, by delivery day and then by wait: whom to prepare first, and what is being prepared
   with every warehouse's part and picker.
5. The caller's own rights over pipelines and stages narrow all of it (ADR-0057 #2).
6. The web shows it to its holder at `/sales/boards` without parameters, and at `?view=overview`.
   Everybody else lands on their last board as before.

## Consequences

No migration. Two short queries over the unfinished orders, asked every minute while the page is
open. The admin lands on the overview too.
