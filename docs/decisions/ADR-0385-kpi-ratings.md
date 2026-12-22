# ADR-0385: «KPI-ийн үнэлгээ» — the evaluator rates by day and week, the month's average is the score

| | |
|---|---|
| Status | Accepted (migration `0238_kpi_ratings`, additive) |
| Date | 2026-12-23 |
| Decider | Owner, 2026-12-22: plan of the supermarket's KPI pay approved 23:27 UB («баталсан»); «12 сараас эхлэх тул 12/22 хүртэл бүх kpi сайн гэж дүгнэлттэй байхаар хийе» |
| Amends | ADR-0378 (who scores an item, the library of automatic sources, daily and weekly items), ADR-0235 #4 (a daily or weekly item's score is no longer typed once a month) |

## Context

ADR-0378 gave a position its KPI items with an evaluator and a frequency, but a daily or weekly item still took one typed score a month, and every holder of the scoring right scored everything. The owner's KPI plan for the supermarket pays a part of the month by ratings given on the floor: the hall organiser rates display and cleanliness at the hand-over every day and the directives every Saturday, the general manager rates the organiser weekly. A rating is «Сайн» 100, «Дунд» 50 or «Муу» 0; it may carry photos and a comment, the employee reads it on the phone, and the month cannot be paid while one is missing. The system starts with December 2026's pay, whose first 22 days count as good for everybody.

## Decision

1. **A rating** (`payroll_kpi_ratings`) belongs to a person, a KPI item (`item_key` of the position) and a period: `outcome` GOOD / FAIR / POOR / NOT_WORKED, `comment` (required on FAIR and POOR), up to eight photos (`payroll_kpi_rating_photos`, file kind `payroll.rating_photo`, stamped like the other photos), who and when. Changing one keeps the earlier answers in `history`; a rating is never deleted.
2. **Periods** (`kpiRatingPeriods` in `@tugeel/shared/payroll`): DAILY = the day; WEEKLY = Sunday to Saturday, kept under its Saturday («хагас сайн өдөр»); BIWEEKLY = the month's second and fourth Saturday. A period belongs to the month its Saturday falls in. A late rating is allowed until the month's payroll is approved.
3. **Who rates**: the evaluator the item names (`MANAGER` = the employee's «Шууд дарга», `USER` = a named employee) with **no right asked**; `hr.payroll.manage` may rate in their place. Nobody rates themselves. The rights `view` / `score` / `manage` read everyone's.
4. **What must be rated**: a period is due when its day has come, the person punched in during it (or is not tracked by «Ирц») and it has no rating. Days off ask nothing; NOT_WORKED takes a day out of the average.
5. **The day KPI counting starts** (`payroll_settings.kpi_from`): the days before it count as earned in full. An item's month score = (full days × 100 + counted days × the ratings' average) ÷ the month's days, two decimals, over the days the person was employed. A person with no punch and no rating in the counted days has **no** score, so somebody must say why; everyone NOT_WORKED is 0.
6. **On the payslip** the item keeps what its score was made of (`payroll_line_items.basis`: counts, average, missing, full days). Every saved rating recomputes the open run at once: a month in REVIEW returns to DRAFT, an APPROVED one refuses ratings. Payroll may still type a score over the ratings, with a note (422 without one).
7. **A library of automatic measures**: `KPI_SOURCES` gains the sales plan, the sales race, shelf reviews, stock ordering, stock counts, receiving accuracy, till voids, receipt edits, camera checks and equipment checks. A position may name one now; until its measure is built (`BUILT_KPI_SOURCES`) its score is typed by hand on the run, and a run cannot be approved without it.
8. **Positions' definitions travel as a file** (`bto-position-kpis`, version 1): exported from and imported on «Албан тушаалын KPI», so a second branch or installation takes a ready set and changes what it wants. Names and amounts stay data: none is in the code or in this repository.

## Alternatives considered

| Alternative | Why not |
|---|---|
| A right «may rate» on the evaluator's position | The item already names the evaluator; a right would have to be kept in step with it by hand. |
| The score in force until the next rating | A forgotten week would pay by an old answer. The owner wants every rating given, late if need be. |
| December paid without KPI, starting in January | The owner's choice: December starts with 22 days counted as good. |
| Ratings as rows of `payroll_line_items` | They are given before a run exists and outlive a reopened one. |

## Consequences

`payroll_line_items.source` and the frequencies widen; nothing existing changes meaning: with `kpi_from` empty and no daily or weekly item the runs are computed as before. The sales plan, the roster, the race and the other measures follow in their own decisions and fill `basis` the same way. Tests: `packages/shared/src/payroll/ratings.test.ts`, `payroll-kpi-ratings.int-spec.ts`, `payroll-position-kpis.int-spec.ts`, the web's `ratings-page.test.tsx` and `position-kpi-file.test.ts`, the staff app's `ratings-logic.test.ts`.

## Related

ADR-0235, ADR-0359, ADR-0378; `docs/modules/payroll.md`, `docs/modules/mobile.md`.
