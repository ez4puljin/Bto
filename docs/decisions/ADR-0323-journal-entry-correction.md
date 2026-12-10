# ADR-0323: «Гүйлгээ засах» — a posted manual entry is corrected by its reversal and a new entry

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-10 |
| Deciders | Owner (2026-12-10 «хийсэн гүйлгээг засах боломжтой болго. Эрх нь Нягтлан, админ, Энхтуяа дээр оруул», on «Санхүү → Гүйлгээ», the «Авлага өглөг» tab), Claude |
| Related | ADR-0060 #7 (the journal is append-only), ADR-0072 #11 (the core's REVERSE), ADR-0150 (transactions by journal), ADR-0252 (a bank statement line's «Гүйлгээ засах»), ADR-0102 (month close), ADR-0298 (additive migrations) |

## Context

A transaction typed on «Гүйлгээ» (a customer's or supplier's payment, an offset, any manual entry) with a wrong amount, party, date, account or note could only be taken back with «Эсрэг бичилт» and typed again from nothing. The owner asked that a made transaction can be corrected, by the accountant, the admin and the general manager.

The journal is append-only (ADR-0060 #7; the database revokes UPDATE and DELETE on `fin.journal_*`), open items and allocations hang on an entry's lines, and a month may be closed over it: an entry is never rewritten.

## Decision

1. **What the person does.** The entry's panel has «Гүйлгээ засах». It opens the manual entry form filled with the entry's date, description and lines (account, cash box or bank account, customer or supplier, debit, credit, note), asks «Засварын шалтгаан», and «Засаж хадгалах» saves. Every field of a manual entry may change, lines may be added and removed.
2. **What the books do** (`POST /journal-entries/:id/correct`, idempotent, one transaction, `JournalCorrectionsService`): the original is reversed by the core's REVERSE **on the original's own date**, with the reason as its description, and the form's content is posted as a new manual entry (a JOURNAL document of source FIN) on the date the form holds. The original day's books therefore hold nothing of the wrong entry, and all three entries stay in the journal.
3. **The link.** `journal_corrections` (migration `0181_journal_corrections`): the original, the reversal and the new entry with their numbers, the reason, who and when; written once (UPDATE, DELETE, TRUNCATE revoked from `app`). The entry panel shows «Засаж бичсэн гүйлгээ» / «Зассан шинэ гүйлгээ» as links with the reason, the person and the time. An audit row `CORRECT` on `journal_entries` is written with it.
4. **Which entries.** Only a manual entry of the core's own screens that still stands (`correctable` on the entry's detail, `correctableOf`):
   - `SOURCE`: an entry a document made (a sale, a credit note, a payment voucher, a till shift, a receipt's bill, a VAT waiver, the opening balance, Erkhet's copy) is corrected at that document, which owns stock, e-Barimt and settlement beside the entry;
   - `BANK_STATEMENT`: an entry a bank statement's line wrote is corrected on the statement (ADR-0252), or the line would point at a reversed entry;
   - `REVERSED` / `REVERSAL`: an entry already taken back, and a reversing entry itself. An entry is corrected once; the corrected entry is corrected next.
   A refusal is 409 `JOURNAL_NOT_CORRECTABLE` with the state; the panel says where such an entry is corrected instead of offering the button.
5. **What the core refuses, in its own words, with nothing written:** a closed month on the original's or the new date (`FIN_PERIOD_CLOSED`: the accountant reopens the month first), an open item of the entry that another document settled (`FIN_REVERSAL_BLOCKED`: that allocation is taken back first), a future date, an unbalanced entry, a party or money account a line lacks.
6. **The right** `finance.journal.correct`, its own: the ACCOUNTANT role by default, the admin always, any position by a tick. It does not need `finance.journal.manage`: for this call alone the bridge lends the core's `finance.journal.manage` (`FinBooks.corrector`), since the core knows a manual entry and its reversal by that right. A holder without `finance.journal.manage` still cannot post or reverse an entry otherwise. Reading the entry needs `finance.read`.
7. **An offset between 120101 and 310101** and any entry with several parties is corrected the same way: each line keeps its own party in the form.

## Consequences

- The journal lists three entries for one corrected transaction. Reports by date show only the corrected one's effect once the reversal stands on the original's date.
- A payment recorded as a voucher («Төлбөр») is still corrected by voiding the voucher and recording it again; giving vouchers the same one-step correction is a later piece of work.
- The migration only adds a table (ADR-0298).
