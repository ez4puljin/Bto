# ADR-0362: a deleted document leaves every ledger for «Архив», nothing reversed

| | |
|---|---|
| Status | Accepted (owner 2026-12-15 chose on a card to land it with ADR-0367) |
| Date | 2026-12-15 |
| Decider | Owner (2026-12-15: «Батлагдсан падаан устгах, засах боломжтой болго»; «цуцлахад устгахад эсрэг бичилт биш зүгээр байхгүй алга болдог байх нь зөв»; asked whether hidden or really deleted: «2», really deleted; then on a call: the deleted documents are listed in an archive, and deleting one there removes it for good) |
| Amends | ADR-0007 («Posted documents are immutable; corrections are reversing documents»), ADR-0072 #6 and #11, ADR-0089 (the journal is append-only), ADR-0336 (a posted receipt kept at least one line) |

## Context

One delivery was entered several times. ADR-0336 lets a posted receipt be edited in place, but it had to keep one line and only a draft could be cancelled, so the wrong receipts were cut down to one box each and still hold a little stock and payable. A first version of this decision cancelled a receipt by reversal. The owner refused it: a deleted document must leave no reversal entries, it is simply gone. He named three kinds of document for it: goods receipts, receivables and money transactions. This ADR decides the rule and builds the goods receipt and the money transaction (#10); receivables follow under the same rule.

## Decision

1. **Step one: a deleted document leaves every ledger.** Its own row, its lines and history, every stock ledger row, cost layer and costing row it wrote, and every document, entry, line, open item and allocation it made in the books are removed from their tables. Nothing is reversed and nothing new is booked. The stock, the payables and receivables and the reports of any date show nothing for it.
2. **«Архив» keeps a whole copy.** In the same transaction every removed row is written, as it was, into one `archived_documents` row (`payload`), with the document's kind, number, date, other side, amount, the reason and who deleted it. `GET /archive` lists them («Архив» in the stock menu).
3. **Step two: deleting it in «Архив» removes the copy for good** (`DELETE /archive/:id`). Nothing brings it back. There is no «restore»: the owner did not ask for one, and putting rows back into the ledgers at their old ids and dates would be a posting of its own.
4. **The audit log keeps a line of each step** (`audit_log`, action `DELETE`, on `goods_receipts` and on `archived_documents`): who, when, why, the number, the supplier, the dates and the lines. After step two it is the only trace.
5. **The guards stay, with one door.** The app's code reaches that door only through the Finance Core's `FinPurge` (`finance-core/posting/purge.ts`), so no module names a `fin` table in SQL. The append-only triggers of `stock_ledger`, `stock_valuation_adjustments`, `fin.journal_entries`, `fin.journal_lines`, `fin.documents`, `fin.allocations`, `fin.intake_attempts` and `fin.open_items` let a DELETE through only while the transaction-local setting `bto.purge` is on. Two `SECURITY DEFINER` functions turn it on: `purge_goods_receipt(id)` and `fin.purge_documents(company, ids, release)`. The app role still has no DELETE on those tables, so the setting alone deletes nothing, and no path can UPDATE a row. `audit_log` and `fin.audit_log` are not opened.
6. **Goods receipt** (`POST /receipts/:id/delete`, `inventory.receipts.manage`, a `reason` is required). In «Засах», taking every line out turns the button into «Падааныг устгах». The balances lose the receipt's remaining pieces and exactly what their cost layers are worth, so the average of what stays is what it would be without the receipt.
7. **Refused at step one** (409) unless all of these hold. Step two has no condition: by then nothing depends on the document. The first two cannot be decided otherwise without leaving other documents pointing at nothing; the rest are defaults put to the owner.
   - `RECEIPT_GOODS_USED`: the receipt's cost layers hold exactly what its ledger rows net to, and each bin still has the pieces (nothing was sold, issued or moved on from it). Since ADR-0434 such a receipt is deleted too, once the person has seen what it does to the stock and allowed it.
   - `RECEIPT_PAID`: none of its open items is settled against a document outside the receipt (a payment).
   - `RECEIPT_PERIOD_CLOSED`: every document it made lies in an open month.
   - `RECEIPT_LINE_EXPIRY`: no expiry record names a line.
   - `RECEIPT_FROM_ORDER`: only a receipt typed by hand; one from a purchase order or a store receiving is not deleted here.
8. **Prices stay.** A base price the receipt set is not taken back. `base_price_events.receipt_id` and `base_price_states.last_receipt_id` become plain ids (the event keeps the receipt's number as text).
9. **The number is not reused.** The receipt's number and the books' document numbers leave a gap.
10. **Money transactions** (`POST /payments/:id/delete`, `finance.payments.record`, a `reason` of 1–500 characters is required; «Устгах» beside «Хүчингүй болгох» on the voucher's panel). Voiding by reversal stays as it was; deleting is the second way out.
    - **What goes.** The voucher's document, entry, lines, open item, allocations and intake rows, through `fin.purge_documents(company, ids, release => true)`. The copy in «Архив» is of kind `MONEY_TRANSACTION` (number, date, the customer or the counterparty, the amount, the reason, `payload.books`); `audit_log` keeps one `DELETE` line on `payments`.
    - **A payment that settled invoices gives the debt back.** Unlike a receipt, a voucher's allocations pair its item with invoices that stay. With `release` each allocation of the deleted documents is deleted and what it had lowered on an item that stays is raised again by its amount (a posting lowers both items' `open_amount` by the allocated amount; this is the same step backwards). A pairing that was already taken back gives nothing twice: the row that undid it counts against it, and both go. `fin.party_balances` is rewritten from the items that stay, and `invoices.open_amount` follows each item that got its amount back (`FinPosting.syncInvoiceItems`, the mirror every posting keeps).
    - **A later pairing of the voucher's money goes with it.** An «Тулгалт» (ALLOCATION) made afterwards between the voucher's item and an invoice, and the document that reversed such a pairing, are nothing but pairings of the voucher's item: they are deleted in the same step and are in the copy. A document that would have to go but has entries or items of its own, or also pairs items that are not the voucher's, is not taken: the delete is refused (`PAYMENT_ALLOCATED`) until that pairing is reversed by hand.
    - **Without `release` nothing changed:** a settled receipt is still refused (`RECEIPT_PAID`).
    - **Refused** (409):
      - `PAYMENT_STATE_INVALID`: already voided. The reversal pair stays as history.
      - `PAYMENT_BANK_MATCHED`: a bank statement line is matched to it (`bank_statement_lines.payment_id`). The match is taken apart first.
      - `PAYMENT_TILL_HANDIN`: it is a till's cash hand-in or a shift's handover (`pos_cash_handins.payment_id`, `pos_shifts.handover_payment_id`). It is undone from the cash desk.
      - `PAYMENT_OWNED_ELSEWHERE`: another document wrote it: an office return's refund (`pos_office_returns.payment_id`), a rep's collection (`rep_collections.payment_id`), a VAT waiver (`vat_waivers.document_id`), or a source other than the core's own screens. (The Erkhet ledger copy posts its own document types, which are not vouchers: `GET /payments/:id` and this route answer 404 for them.)
      - `PAYMENT_PERIOD_CLOSED`: the voucher, or a pairing that goes with it, lies in a month that is not open.
      - `PAYMENT_ALLOCATED`: see above.
    - **The customer app's notice stays.** The `PAYMENT_RECORDED` notification that named the voucher (`customer_notifications.payment_id`) is left as it is, as after a void: it carries the number and the amount by value, it opens the store's «Төлбөр» list (which no longer has the voucher) and never the voucher by id, and the table is append-only for the app role by design (migration 0031, an integrity test holds it). The store's own list of payments and its balance are right at once.

## Consequences

- A report printed before a delete and the same report run after it differ, and only the audit line says why. That is the owner's choice.
- An earlier edit of the receipt may have moved a little value between the stock and the cost of goods (the gap of ADR-0336 #4) while shifting the average of what was on hand. Deleting the receipt removes that entry too but cannot undo the shift, so the books and the stock value may differ by that amount afterwards.
- The Erkhet ledger copy runs from Erkhet into Bto only; nothing of a receipt was sent there, so there is nothing to follow.
- Migration `0219_receipt_cancel_posted` rewrites no row. `archived_documents` is written once: the app role may insert and delete, never update.
- The archive is one table for every kind. `GET /archive` and `DELETE /archive/:id` are open to a holder of `inventory.receipts.manage` or `finance.payments.record`; each sees and deletes only the kinds the right covers (goods receipts, money transactions), and a copy of another kind is answered 404. The page and the menu item accept either right. Each further kind adds its own right to the list.
- A deleted voucher changes the cash box's or the bank account's balance of its day and every day after, and the customer's statement, with no entry that says so. A day's cash that was counted against the book before the delete no longer agrees with it; only the audit line and «Архив» explain the difference.
- An Erkhet export or a VAT report that already carried the voucher is not corrected: nothing is sent anywhere when it is deleted.
- Receivables and the other stock documents are not built yet. They need their own guards (an e-barimt already sent, a sale's goods) before they use `fin.purge_documents`.
