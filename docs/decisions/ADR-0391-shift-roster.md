# ADR-0391: The shift roster, swaps, and the salary of the hours missed

| | |
|---|---|
| Status | Accepted (migration `0242_shift_roster`, additive); amended by ADR-0396 (only the people marked on their card stand on the roster) |
| Date | 2026-12-23 |
| Decider | Owner, 2026-12-22, in the approved plan of the supermarket's KPI pay: the shifts are typed by hand by the hall organiser, two people swap by request, whoever really worked is counted, absence and lateness come off the pay («чи мэдэж хий») |
| Amends | ADR-0131 and ADR-0144 (a dated plan stands over the weekly schedule; a leader decides time requests), ADR-0235 (the salary before the insurance), ADR-0378 (a position says whether missed hours are cut) |

## Context

The supermarket's sellers and cashiers work two shifts, a morning and an evening, that change from day to day. Bto knew one weekly schedule per person and the company's general hours, so lateness and absence were judged against hours nobody had promised, and nothing about them reached the pay. Only HR could decide a time request, and dozens of the supermarket's stood undecided.

## Decision

1. **A typed day** (`hr_roster_days`: person, date, start and end, or a day off) stands over the person's weekly schedule on that date alone, wherever attendance is read: lateness, the dashboard, the report, the app, the payroll's workdays. Clearing it brings the weekly schedule back. The first day typed in a week turns the week's empty days, from today on, into days off for a person without a schedule of their own: nobody is expected on a day nobody gave them.
2. **The named shifts** («Өглөө» 09:00–16:00, «Орой» 16:00–22:00 to begin with) are brushes kept in `hr_settings.shifts`; changing one does not touch days already typed. Bto never generates a roster.
3. **Who leads whom** is the card's «Шууд дарга», as in ADR-0385. The new right `hr.team.manage` (role «Заалны зохион байгуулагч») opens the roster, the swaps and the time requests of the people one leads, never one's own; `hr.attendance.manage` opens everybody's.
4. **A swap** (`hr_shift_swaps`): an employee names a colleague of the same leader and a date, and optionally another date worked back; the colleague agrees, the leader approves, and the two plans change places as typed days. One open swap per person and date. The attendance, the daily ratings and the videos follow whoever worked.
5. **Missed hours** come off the salary only for positions that say so (`payroll_position_kpis.deduct_attendance`, off by default): salary × minutes missed ÷ minutes the month plans, each day in whole tögrög so the days shown add up to the total. A planned day nobody came is missed whole, a late one by its minutes past the grace; an approved request covers it when its type is paid (`hr_request_types.paid`, on by default), and an unpaid one is missed.
6. **A day without a shift costs nothing**: days that follow only the company's general hours are counted, shown as a warning on the run, and never cut. In the month's minutes they count as the person's usual shift, so an hour costs the same however late the roster was typed.
7. **From when**: days before «KPI тооцож эхлэх өдөр» (ADR-0385 #5) and today are not counted.
8. **Where it stands on the payslip**: the cut leaves the salary before НДШ and ХХОАТ, since it was not earned. The line keeps the amount and what it was made of (`attendance_cut`, `attendance_basis`: the days, the kind, the minutes); a run under way recounts them, an approved month never changes.

## Alternatives considered

| Alternative | Why not |
|---|---|
| Named weekly schedules per shift, reassigned every week | A schedule has no date: past days would change with it, and a swap has nowhere to live. |
| A deduction after the tax, like a shortage | The person would pay insurance and tax on hours that were not paid. |
| Cutting against the company's hours when no shift is typed | The person never agreed to those hours; a leader who forgot the roster would cost them their pay. |
| Leaders by position or division | The relation already exists on the card and the ratings use it. |

## Consequences

Every reader of a person's plan goes through `planFor(employee, date)`. Payroll recounts the month on every recompute, so a corrected punch, a request decided late or a roster typed later changes the draft. The staff app needs a new version for «Миний ээлж» and «Хүсэлт шийдэх»; until then the web serves the leader. Tests: `packages/shared/src/hr/roster.test.ts`, `packages/shared/src/payroll/attendance-cut.test.ts`, `hr-roster.int-spec.ts`, the web's `roster-page.test.tsx` and `payroll-pages.test.tsx`, the app's `src/attendance/roster.test.ts`.

## Related

ADR-0131, ADR-0144, ADR-0235, ADR-0359, ADR-0378, ADR-0385; `docs/modules/hr.md`, `docs/modules/payroll.md`.
