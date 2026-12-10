# ADR-0324: erxes deals are copied only by hand

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-10 |
| Decider | Owner (2026-12-10: «sales/erxes татаж байгааг бүрэн зогсоож арилга»; the same day after the page went: ««Хугацаагаар татах»- боломжтой байна», «Erxes ирсэн цэс алга болчихсон. яаралтай зас») |
| Amends | ADR-0218 #8 (the pull every minute) |

## Context

Since 2026-12-07 orders are entered in Bto. The owner asked for the pull from erxes to stop; the first build (PR 246) took out the whole page with it, and the same day the owner asked for the page and «Хугацаагаар татах» back: what was to stop is the copy that runs by itself.

## Decision

1. **The job `erxes.pull` is gone**, with its queue and its schedule (`RETIRED_SCHEDULES` in `common/jobs/job-registry.ts`: the worker takes a retired job's schedule off pg-boss at each start). Nothing copies a deal unless a person presses a button.
2. **The page «Борлуулалт → Erxes-ээс ирсэн» stays**, with «Хугацаагаар татах» (ADR-0220), «Одоо татах», the waiting list and the settings. The settings' switch no longer starts anything.
3. On the owner's word the 424 deals waiting on 2026-12-10 were deleted on the real system (none had an order; a copy was kept on the server).

## Consequences

A deal reaches Bto only through a person's range copy, «Одоо татах» or a waiting deal's «Bto руу хуулах».

## Related

ADR-0218, ADR-0220, `docs/modules/erxes.md`.
