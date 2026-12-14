# ADR-0352: A wholesale e-Barimt receipt prints on its order's sales document, never on its own

|            |                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------- |
| Status     | Accepted |
| Date       | 2026-12-14                                                                                        |
| Deciders   | Owner (2026-12-14: «Бэлэн борлуулалтын самбар дээр Бай/РД борлуулалт болон Бэлэн НӨАТ-тэй дээр захиалгын борлуулалт баримт дээр ebarimt QR баримт хэвлэгддэг байна. Тусдаа Ebarimt цэс дээр хэвлэгддэггүй байна»), Claude |
| Amends     | ADR-0185 (the move dialog offered «НӨАТ-ын баримт хэвлэх», a sheet of its own), ADR-0344 #3 (the list's print) |
| Keeps      | ADR-0340 (the lottery and QR kept sealed, on every print), ADR-0302 (the two VAT stages), ADR-0313 |

## Context

An order sold on «Бай/РД борлуулалт» or «Бэлэн НӨАТ-тэй» got two papers: the sales document (падаан)
and, from the move dialog or «Санхүү → e-Barimt баримт», a separate e-Barimt sheet. The owner wants
one paper: the receipt's QR (and a citizen's lottery) on the sales document itself, and no print
from the e-Barimt list.

## Decision

1. `POST /ebarimt/receipts/orders/print` `{ orderNumbers }` (1–100; `sales.orders.read`, or
   `finance.read` / `finance.ebarimt.read`): per order number its newest receipt with no
   cancellation, its `status`, and while CONFIRMED the same printable as `POST /:id/print`
   (lottery and QR while sealed, else a copy). `Cache-Control: no-store`.
2. Every sales document print (one order, a stage's batch, «Баримт нөхөж хэвлэх») asks it for its
   orders and draws «НӨАТ-ын баримт (e-Barimt) · Байгууллага / Хувь хүн» after the totals: ДДТД,
   date, a company's buyer and TIN, total, VAT, city tax, the lottery of a citizen's receipt and the
   QR. While a receipt is PENDING or SENDING the page asks every 2 s and waits up to 45 s before it
   opens the print dialog; past that it prints without the receipt and says so on the screen only.
3. The move dialog of a VAT stage always offers the sales document and shows the receipt's state
   only; «Санхүү → e-Barimt баримт» keeps its states and decisions and prints nothing. The page
   `/finance/ebarimt-receipts/:id/print` stays for an old link.

## Consequences

Whoever can read an order now prints its receipt's lottery and QR with the sales document, not only
holders of the finance rights. A receipt whose order number is missing (none today) cannot print.
