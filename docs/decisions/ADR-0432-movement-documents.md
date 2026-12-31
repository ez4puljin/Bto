# ADR-0432: The hall movements' documents by day, printed again and edited in place

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-31 |
| Deciders | Owner (2026-12-31 «Хөдөлгөөний өмнөх баримтуудыг өдрөөр нь шүүж харах, нөхөж хэвлэх боломжтой болго. Мөн хөдөлгөөн хийгдсэн баримт дээр засвар хийх боломжтой болго.»; the rule of 2026-12-11 for warehouse documents «Шууд засдаг байна. Нэмэлт засварын гүйлгээ бусад зүйлс хийхгүй, харин тухайн баримт доторхи түүх дотроо хэн яаж зассан нь харагддаг байна»), Claude (a project thread) |
| Related | Amends ADR-0314 #3, #4, #8 (corrections as pushes of their own) and ADR-0413 (two windows); ADR-0336 (receipts edited in place), ADR-0341 (negative stock), ADR-0375 (hall checks), ADR-0376 (a warehouse's part moves on its own), ADR-0309 (conversions) |

## Context

The table of hall movements shows what is on its way and what ended today. A document of an earlier day could only be reached through its order, a batch's not at all, and a wrong count was put right on a page of its own that posted one or two more transfers per document.

## Decision

1. **«Өмнөх баримтууд»**, a third window of the transfer board (`?window=documents`), lists the movement documents of a day (`docFrom`, today by default) or of up to 31 days (`docTo`). A document is a warehouse's part of an order, or of a batch, whose goods moved; it stands on the day they moved (`transferred_at`, for older ones the order's `delivered_at`). Narrowed by hall, warehouse, who ordered, and a number or a name. `GET /sales-boards/transfers/documents`, with the board's own visibility and warehouse goods rule.
2. **Printed again**: ticked documents, or an open one, print the paper of ADR-0411 / ADR-0413 with the counts the document holds now, a line «Нөхөж хэвлэсэн» and when the goods moved. No right beyond seeing the board, as the cell's own reprint.
3. **Edited in place.** Opened, a document shows ordered and moved per person, and its history. «Засах» (`sales.transfers.correct`, unchanged) changes the counts with a required reason; all its orders are saved in one transaction or none (`POST /sales-transfer-corrections/document`). «Агуулах → Хөдөлгөөний засвар» saves the same way.
4. **What is posted.** `TransfersService.revisePushInTx` posts the difference under the SAME `TR-` number, on the next pair of ledger legs (`TRANSFER_EDIT_LEGS` 7 … 206, odd out, even in: a hundred edits a line), dated the day of the edit; `received_qty_base` holds the new count. The ledger stays append-only. No second transfer is made; the correction rows carry neither a return nor an extra transfer. Corrections made before this keep theirs and read as before.
5. **A product the order asked for that was not sent** is on the document with 0 and can be raised. A product never on the order cannot be added.
6. What still holds from ADR-0314: a posted conversion blocks lowering, a stale count is refused, `qty_delivered` follows. A lack makes the stock negative (ADR-0341). An open hall check follows the new count (`sent_qty`).
7. Migration `0268_transfer_edits`: the ledger's leg CHECK widened (`NOT VALID`), the CHECK that a correction has a transfer dropped. Additive.

## Consequences

- The stock books show an edit as rows of the same document; «Нийлүүлэгчийн борлуулалт» nets what an edit brought back from the hall.
- Movement papers, the batch's and the cell dialog's count read `movedQty` (delivered, else prepared), so an edited document prints as it now stands wherever it is printed.
