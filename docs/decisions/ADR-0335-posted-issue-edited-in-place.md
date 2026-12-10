# ADR-0335: a posted goods issue is edited in place, with its history inside it

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-11 |
| Decider | Owner (2026-12-11: «Эрх бүхий хүмүүс засах боломжтой байх»; «Шууд засдаг байна. Нэмэлт засварын гүйлгээ бусад зүйлс хийхгүй, харин тухайн баримт доторхи түүх дотроо хэн яаж зассан нь харагддаг байна») |
| Amends | ADR-0117 #5 (corrections by a child document) for every issue but «Хүнд тооцох»; ADR-0328 (an approved supplier return is no longer final) |

## Context

A posted issue could only be changed by a correction: a child document with its own number that reverses the parent and posts the new content. The owner wants the person with the right to open the posted document, change it, and see in that document who changed what; no second document. The stock ledger stays append-only and the books keep their source keys (ADR-0071).

## Decision

1. **«Засах» on a posted issue** (`POST /issues/:id/revise`, `inventory.issues.manage`, every changed warehouse in the caller's write scope) and on an approved supplier return (`POST /supplier-returns/:id/revise`, `inventory.supplier_returns.approve`, any location). The body is the whole new content (each line: the live line it keeps or none, unit, warehouse, quantity, a return's price) and an optional reason; `Idempotency-Key`. Same content: nothing happens.
2. **Per changed warehouse, one posting under the issue's own number**: its live lines are marked `superseded_at` / `superseded_by` (kept as history, never shown, migration `0185_issue_revisions`, additive) and come back as `GOODS_ISSUE_REVERSAL` at the cost they left at; the new lines are inserted and leave as `GOODS_ISSUE` at today's average, the document staying POSTED (`partial: true`, `expectedStatus = nextStatus = POSTED`). Unchanged warehouses are not touched. The stock value books follow the ledger rows as for a correction (F4).
3. **A supplier's credit** of a changed part (ADR-0305) is reversed on the part's own date (its month open, else today), so the pair hides itself in the ledgers (ADR-0326), and booked again as the next revision of the same source key `BTO/SUPPLIER_RETURN/<issue>:<warehouse>`; `goods_issue_confirmations.book_revision` holds the live revision (a later correction reverses that one).
4. **History**: one `goods_issue_revisions` row per save (append-only): who, when, the reason, and each line added, removed or changed with its quantity, warehouse and return price before and after, names as they were. The issue and the supplier return show it as «Засварын түүх»; return prices only to cost holders on the issue's screens.
5. Not edited in place: a «Хүнд тооцох» issue (its receivable keeps the correction of ADR-0117 #5) and an issue that already has a correction (edit the correction). Drafts and sent issues keep their own editors.

## Consequences

Stock and the supplier's payable change the moment the edit is saved; the document number never changes. The stock value of an edit is booked on the day of the edit (the ledger is never back-dated). Receipts are not covered yet.

## Related

ADR-0071, ADR-0117, ADR-0305, ADR-0326, ADR-0327, ADR-0328, `docs/modules/inventory.md`.
