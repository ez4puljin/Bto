# ADR-0382: a till's sale on credit is deleted with its invoice and the customer's debt

| | |
|---|---|
| Status | Proposed (on a branch; the owner lands it) |
| Date | 2026-12-16 |
| Decider | Owner (2026-12-16: deleting a sale in «Посын борлуулалт» takes it away as if it had never happened; the history and the reason stay in «Архив»); the conditions below are Claude's defaults |
| Amends | ADR-0367 #8 (a credit sale was refused, `POS_SALE_DELETE_CREDIT`) |

## Context

ADR-0367 deletes a till's sale with nothing reversed but refused one sold on credit, because the sale also made an invoice (ADR-0109 #6): the customer's receivable, the revenue and the VAT stand on it, not on the shift's close.

## Decision

1. **The invoice goes with the sale**, wholly or partly on credit, in the same transaction. The books' document (`SALES_INVOICE/<invoice>`: entry, lines, open items) leaves through `FinPurge` without `release`; `purge_pos_sale` (migration `0236_credit_sale_delete`) then deletes the invoice and its lines. Nothing is reversed. The balance, the credit limit, the statement and the tills' customer feed are read from what stays, so they need no step of their own.
2. **What refers to an invoice:**

   | Reference | On delete |
   |---|---|
   | `pos_sales.invoice_id` | the sale itself goes |
   | `invoice_lines.invoice_id` | goes |
   | `customer_notifications.invoice_id` (due soon, overdue) | goes: it is about this invoice only. One of an order refuses |
   | `fin.documents` / `intake_requests` / `journal_entries` by source `SALES_INVOICE/<id>` | go, through `fin.purge_documents` |
   | `fin.allocations` on its item | refuses, also where taken back |
   | `credit_notes.invoice_id`, `credit_note_lines.invoice_line_id` | refuses |
   | `customer_returns.invoice_id`, `customer_return_lines.invoice_line_id` | refuses |
   | `vat_waivers.invoice_id` | refuses, also a reversed one |
   | `pos_sale_vouchers.invoice_id` | refuses (a voucher partner's invoice) |
   | `ebarimt_receipts` by source `SALES_INVOICE/<id>` | refuses unless cancelled; a cancelled row stays as the tax record |
   | `audit_log` | stays: the history |

3. **Refused** (409) when the debt was already touched. Nothing is detached silently.
   - `POS_SALE_DELETE_CREDIT_PAID`: a payment or another settlement stands on the invoice. The message names the documents; once the payment is deleted (ADR-0362 #10) the sale can be.
   - `POS_SALE_DELETE_RETURNED`: goods came back, at the till or at the office.
   - `POS_SALE_DELETE_CREDIT`: the invoice was voided, its VAT waived, or a payment of it voided. Those leave entries that stay, so no step frees the sale.
   - `POS_SALE_DELETE_INVOICE_RECEIPT`: the invoice has an e-Barimt of its own that is not cancelled. A credit sale gets none today (ADR-0109 #4).
4. **The function refuses by itself too** (`POS_SALE_LINKED`): an invoice that is not this sale's own (an order's, another number, customer or total), not ISSUED, whose open amount is below the sale's credit, with any reference above, or whose document the books still hold.
5. **The dialog** names the customer and the amount the debt falls by. «Архив» shows the customer as the other side; the copy holds the invoice, its lines, the reminders and the books.

## Consequences

- A closed shift is booked again as ADR-0367 #3. The credit part never was in its close; a partly-credit sale's cash leaves the expected cash, so the count reads over by it.
- The invoice's number leaves a gap. A customer who already saw the invoice or a reminder in the app no longer finds it.
- A payment's notice in the customer app names by value the invoices it settled; it stays after both are deleted (ADR-0362 #10).
