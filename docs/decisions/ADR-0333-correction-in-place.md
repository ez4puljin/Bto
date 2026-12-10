# ADR-0333: A correction reads as the original transaction edited in place, with its history inside

| | |
|---|---|
| Status | Accepted (amends ADR-0323 and ADR-0326) |
| Date | 2026-12-11 |
| Deciders | Owner (2026-12-11 «Хуучин хоёрыг харахгүй бүр мөсөн устга… Хэзээ ч засвартай холбоотой хуучин хоёр гардаггүй байх ёстой. Үндсэн гүйлгээг шууд засдаг байна. Харин засварын түүх байдаг байх»), Claude |
| Related | ADR-0060 #7 (the journal is append-only), ADR-0323, ADR-0326 |

## Context

ADR-0326 hid a corrected entry and its same-day reversal from the ledger reports and «Гүйлгээ» unless a box was ticked, and the corrected entry kept a new number. The owner wants the old two never shown, the original transaction itself edited, and a correction history.

## Decision

1. The books stay append-only (ADR-0060 #7): a correction still reverses the original on its date and posts the new version (ADR-0323). What the person sees changes.
2. **Never shown.** An entry and its same-day reversal are left out of every list a person reads: the ledger reports (ADR-0326, the tick boxes removed), «Санхүү → Гүйлгээ» and «Журнал» (`hideCancelled` always) and a party's ledger and statement (`partyLinesSql`, only a typed entry's pair: a voided invoice or a cancelled voucher stays in sight there). The supplier report and the expense board read the `reporting` views: migration `0188_reporting_corrected_pair` adds `corrected_pair` (the same typed-entry pair) as the last column of `reporting.ap_entries` and `reporting.ledger_lines`, and both leave such rows out. Both halves share the date, so no balance moves.
3. **Same number.** An entry written by a correction carries, on screen and in the API, the number of the transaction's first version (`JournalService.correctionChains` over `journal_corrections`); corrected again, it still does.
4. **History inside.** The entry's panel has «Засварын түүх»: every earlier version, newest first, with the time, the person and the reason, each openable. An old version opened from there says it is an earlier version and links to the current one.
5. Nothing is deleted: the earlier versions are the history the owner asked for, and the core's ledger cannot lose rows.
