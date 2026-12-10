# ADR-0326: A corrected entry reads as one line; its reversal pair is shown only on request

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-10 |
| Deciders | Owner (2026-12-10 «Хаах, Үүсгэх андуурсан байсныг сольж засахад ийм 3 гүйлгээ болохгүйгээр анхны гүйлгээгээ засдаг болгомоор байна», then «B гэхдээ түүх дээр үлддэг байх»), Claude |
| Related | ADR-0323 (correction), ADR-0060 #7 (the journal is append-only), ADR-0072 #11 (REVERSE) |

## Context

After a correction (ADR-0323) «Авлага өглөгийн тайлан» and «Санхүү → Гүйлгээ» listed three rows: the wrong entry, its reversal and the corrected entry. The owner wants the original to read as corrected, the old version kept in history. Rewriting the posted entry in place would break the append-only journal, closed months, open items and the reconciliation against Erkhet, so the rows are hidden, not rewritten.

## Decision

1. An entry and its reversal dated **the same day** (`reverses_id`, same `entry_date`, same company) are a pair that moves nothing. The ledger reports (`ReportReaderService` `lineConditions`, both the summary and the lines) leave such a pair out unless `withCancelled` is asked; the journal list (`GET /journal-entries`) leaves it out when `hideCancelled` is asked, which «Гүйлгээ» does by default.
2. Both halves share the date, so openings, closings and running balances are unchanged by the exclusion; only the turnover rows go.
3. A correction reverses on the original's date (ADR-0323 #2), so after it only the corrected entry is listed, on the date the form held. A reversal on a later date is not a pair and stays visible: the month it lands in really moved.
4. History: the toggle «Зассан, буцаасан гүйлгээг харуулах» on the report's prompt (`v=1`) and «Зассан, буцаасныг харуулах» on «Гүйлгээ» (`v=1`) show the pair; the entry panel keeps the links «Засаж бичсэн гүйлгээ» / «Зассан шинэ гүйлгээ» with the reason.
5. The corrected entry keeps its own number; the number of a posted entry is never reused.

## Consequences

- No migration; the core's ledger tables are untouched.
- The general ledger and trial balance totals of turnover shrink by the hidden pairs; they were zero-sum pairs.
