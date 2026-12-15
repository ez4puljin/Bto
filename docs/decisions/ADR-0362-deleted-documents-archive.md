# ADR-0362: a deleted document leaves every ledger for «Архив», nothing reversed

| | |
|---|---|
| Status | Proposed (on a branch; the owner lands it) |
| Date | 2026-12-15 |
| Decider | Owner (2026-12-15: «Батлагдсан падаан устгах, засах боломжтой болго»; «цуцлахад устгахад эсрэг бичилт биш зүгээр байхгүй алга болдог байх нь зөв»; asked whether hidden or really deleted: «2», really deleted; then on a call: the deleted documents are listed in an archive, and deleting one there removes it for good) |
| Amends | ADR-0007 («Posted documents are immutable; corrections are reversing documents»), ADR-0072 #6 and #11, ADR-0089 (the journal is append-only), ADR-0336 (a posted receipt kept at least one line) |

## Context

One delivery was entered several times. ADR-0336 lets a posted receipt be edited in place, but it had to keep one line and only a draft could be cancelled, so the wrong receipts were cut down to one box each and still hold a little stock and payable. A first version of this decision cancelled a receipt by reversal. The owner refused it: a deleted document must leave no reversal entries, it is simply gone. He named three kinds of document for it: goods receipts, receivables and money transactions. This ADR decides the rule and builds the goods receipt; the other two follow under the same rule.

## Decision

1. **Step one: a deleted document leaves every ledger.** Its own row, its lines and history, every stock ledger row, cost layer and costing row it wrote, and every document, entry, line, open item and allocation it made in the books are removed from their tables. Nothing is reversed and nothing new is booked. The stock, the payables and receivables and the reports of any date show nothing for it.
2. **«Архив» keeps a whole copy.** In the same transaction every removed row is written, as it was, into one `archived_documents` row (`payload`), with the document's kind, number, date, other side, amount, the reason and who deleted it. `GET /archive` lists them («Архив» in the stock menu).
3. **Step two: deleting it in «Архив» removes the copy for good** (`DELETE /archive/:id`). Nothing brings it back. There is no «restore»: the owner did not ask for one, and putting rows back into the ledgers at their old ids and dates would be a posting of its own.
4. **The audit log keeps a line of each step** (`audit_log`, action `DELETE`, on `goods_receipts` and on `archived_documents`): who, when, why, the number, the supplier, the dates and the lines. After step two it is the only trace.
5. **The guards stay, with one door.** The append-only triggers of `stock_ledger`, `stock_valuation_adjustments`, `fin.journal_entries`, `fin.journal_lines`, `fin.documents`, `fin.allocations`, `fin.intake_attempts` and `fin.open_items` let a DELETE through only while the transaction-local setting `bto.purge` is on. Two `SECURITY DEFINER` functions turn it on: `purge_goods_receipt(id)` and `fin.purge_documents(company, ids)`. The app role still has no DELETE on those tables, so the setting alone deletes nothing, and no path can UPDATE a row. `audit_log` and `fin.audit_log` are not opened.
6. **Goods receipt** (`POST /receipts/:id/delete`, `inventory.receipts.manage`, a `reason` is required). In «Засах», taking every line out turns the button into «Падааныг устгах». The balances lose the receipt's remaining pieces and exactly what their cost layers are worth, so the average of what stays is what it would be without the receipt.
7. **Refused at step one** (409) unless all of these hold. Step two has no condition: by then nothing depends on the document. The first two cannot be decided otherwise without leaving other documents pointing at nothing; the rest are defaults put to the owner.
   - `RECEIPT_GOODS_USED`: the receipt's cost layers hold exactly what its ledger rows net to, and each bin still has the pieces (nothing was sold, issued or moved on from it).
   - `RECEIPT_PAID`: none of its open items is settled against a document outside the receipt (a payment).
   - `RECEIPT_PERIOD_CLOSED`: every document it made lies in an open month.
   - `RECEIPT_LINE_EXPIRY`: no expiry record names a line.
   - `RECEIPT_FROM_ORDER`: only a receipt typed by hand; one from a purchase order or a store receiving is not deleted here.
8. **Prices stay.** A base price the receipt set is not taken back. `base_price_events.receipt_id` and `base_price_states.last_receipt_id` become plain ids (the event keeps the receipt's number as text).
9. **The number is not reused.** The receipt's number and the books' document numbers leave a gap.

## Consequences

- A report printed before a delete and the same report run after it differ, and only the audit line says why. That is the owner's choice.
- An earlier edit of the receipt may have moved a little value between the stock and the cost of goods (the gap of ADR-0336 #4) while shifting the average of what was on hand. Deleting the receipt removes that entry too but cannot undo the shift, so the books and the stock value may differ by that amount afterwards.
- The Erkhet ledger copy runs from Erkhet into Bto only; nothing of a receipt was sent there, so there is nothing to follow.
- Migration `0214_receipt_cancel_posted` rewrites no row. `archived_documents` is written once: the app role may insert and delete, never update.
- The archive is one table for every kind; both routes ask for `inventory.receipts.manage` while goods receipts are the only kind. Each further kind adds its own right to the list.
- Receivables, money transactions and the other stock documents are not built yet. They need their own guards (a bank statement line matched to the payment, a till hand-in, an e-barimt already sent) before they use `fin.purge_documents`.
