# payroll — «Цалин» with KPI evaluation (ADR-0235)

> **Being rebuilt as one window (ADR-0359, branch `feat/payroll-one-window`).** Salary moves from positions and overrides to `payroll_salaries` on the employee (base + KPI amount, this month or next), KPI becomes one amount × a monthly percent, bonuses and grouped deductions are added, net never goes below zero (the rest carries over), the accountant approves with `hr.payroll.approve`, and the insurance, PIT and bank lists come from the approved month. Sections below describe main until each phase lands and are updated with it.

### A position's pay definition (ADR-0378, migration `0232_payroll_position_kpis`)

- `payroll_position_kpis`: `position_id` (PK, `hr_positions`), `base_salary` ≥ 0, `items` jsonb = `{ key, name, source, amount, sort, thresholdPercent, evaluatorKind: MANAGER | USER | AUTO, evaluatorUserId, frequency: DAILY | WEEKLY | BIWEEKLY | MONTHLY | QUARTERLY | HALF_YEARLY | YEARLY (daily, weekly and two-weekly items are paid on every month's run like a monthly one, `kpiPaidMonthly`; migration 0235), rule: SCORE }[]`, `updated_by` / `updated_at`. `REVOKE DELETE, TRUNCATE`. Any number of items (`PAYROLL_LIMITS.maxItems` is gone); at most one ATTENDANCE item; an automatic source goes with `AUTO` and a `MANUAL` item with a person; `USER` names an employee of the staff list; the key `kpi` is reserved. `position-kpis.ts` holds the checks (`checkedPositionItems`) and the sheet rule (`positionSheet`).
- `PayrollPositionKpisService`: `list(includeArchived)`, `one(positionId)`, `save(ctx, positionId, { baseSalary, items })` (manage; audit `payroll_position_kpi` names the items, never an amount), `itemsByPosition(executor)`. `PayrollSalariesService.applyPosition(ctx, positionId, effective)` saves, for every current holder, base = the position's and KPI amount = the sum of the monthly items through `save` (409 `DOC_STATE_INVALID` `EMPTY_POSITION_PAY` for a position with neither).
- Routes: `GET /positions?includeArchived=` and `GET /positions/:positionId` (view) → `PositionPay` = `{ positionId, name, archivedAt, employeeCount, baseSalary, items[] (+ evaluatorName), kpiMonthlyTotal, monthlyTotal, updatedAt, updatedByName }`; `PUT /positions/:positionId` (manage) `{ baseSalary, items: PositionKpiItemRequest[] }`; `PUT /positions/:positionId/salaries` (manage) `{ effective: THIS_MONTH | NEXT_MONTH }` → `{ applied, position }`.
- On a run (`upsertLineInTx`): the card's current position's items decide the sheet. With monthly items the person's KPI amount is split over them (`splitKpiAmount`: by the defined amounts, the last takes the rest) and the single `kpi` item is gone; an item of a longer period joins in the month that closes it (`kpiDueInMonth`) at its defined amount; without monthly items the `kpi` item stays beside the periodic ones. A position item that a person scores starts unscored.
- `payroll_line_items` adds `threshold_percent` (NULL = none), `evaluator_kind`, `evaluator_user_id` (the manager or the named employee when the line was built), `frequency`, `rule`. `kpiEarned(amount, score, threshold)` pays nothing below the threshold, else amount × score held to 100 %. `PayslipItem` and the scoring item add `thresholdPercent`, `evaluatorKind`, `evaluatorName`, `frequency` (`rule` on the payslip item).
- Every holder of `hr.payroll.score` still scores every manual item once a month; a daily or weekly one is rated by its evaluator (ADR-0385, below).
- Web: «Цалин → Албан тушаалын KPI» (`apps/web/src/features/payroll/position-kpis-page.tsx`); the run's line window and «KPI оноо оруулах» show the threshold. Tests: `payroll-position-kpis.int-spec.ts`, `position-kpis-page.test.tsx`, the shared unit tests.

### Positions paid outside the month (ADR-0400, migration `0249_off_monthly_run`)

- `payroll_position_kpis.monthly_run` (default true; `monthlyRun` on `PositionPay`, optional on its `PUT` and in the position file): false = the holders are on no run. `syncTermsInTx` and `salaryChangedInTx` ask `PayrollPositionKpisService.offRunPositions`.
- A save that changes it calls the hook `useMonthlyRunChanged` that `PayrollRunsService` registers: the holders' lines leave or join every run that is not APPROVED (REVIEW → DRAFT), audited as RECOMPUTE with who came and went.
- `Terms.onMonthlyRun` says it on «Ажилтнуудын цалин». Plans, scores, ratings, «Миний KPI» and pending source deductions are untouched. Their pay is a turn's, below.

### The pay of a turn (ADR-0402, migration `0250_payroll_turns`)

- `payroll_runs`: `kind` MONTH / TURN, `turn_user_id`, `turn_from`, `turn_to` (all three with TURN only; `month` = the last day's). One MONTH run a month (`payroll_runs_month_once`), a person's turns never overlap (`payroll_runs_turn_overlap`), only a turn never approved is deleted (trigger `payroll_run_keep`). `payroll_advances.settled_run_id`: the approved turn that took it; such an advance is not voided.
- A turn holds one line: the whole salary and KPI amount, no split by days, no attendance cut. Its scores are read for its own days (`kpiTurnSpan`, `KpiMeasures.measureTurn`); the monthly items are on every turn, an item of a longer period on one that ends in the month closing it.
- It takes every open source and advance due by `lastMonthTaken(run)`: its month, or the current one when it is paid later. A source of somebody paid by the turn reads `WAITING_TURN`.
- `submit` and `approve` answer 409 `DOC_STATE_INVALID` with `params.openCounts` while a handover count is unfinished (`RunDetail.handoverCounts`).
- `laterPayslipTotals`: a second payslip of the month is charged what the month owes less what the approved ones took. `taxLines(id)` gives the month's НДШ and ХХОАТ lists its approved turns too, one line a person.
- `PayrollTurnsService.people()`: who is paid by the turn, and the unpaid stretches of their punches (`workedStretches`, 4 days' gap, 60 days back). Shared rules: `packages/shared/src/payroll/turns.ts`.

| Route | Right | Body → answer |
|---|---|---|
| `GET /turns` | view | → `Run[]` of kind TURN, newest first |
| `GET /turns/people` | view | → `{ userId, fullName, position, hasTerms, paidTo, unpaid: { from, to, workedDays, running }[] }[]` |
| `POST /turns` (Idem) | manage | `{ userId, from, to, note? }` → 201 `RunDetail`; 422 on `userId` (`paidByTurn`, `hasTerms`) and `to` (`afterFrom`, `notFuture`, `range`), 409 `DUPLICATE_VALUE` for days another turn holds |
| `PUT /turns/:id` | manage | `{ from, to }` → `RunDetail`, computed again; typed scores stay |
| `DELETE /turns/:id` | manage | 204; 409 once it was approved |

Everything else of a turn goes through `/runs/:id/…`. `GET /runs` and the scoring lists hold months only; `GET /me/payslips` holds both (`kind`, `turnFrom`, `turnTo`). Screens: web `turns-page.tsx` and `run-page.tsx` (`/hr/payroll/turns/:id`); staff app `/payroll/turn-<runId>`. Tests: `payroll-turns.int-spec.ts`, `turns.test.ts`, `payroll-pages.test.tsx`.

### KPI ratings (ADR-0385, migration `0238_kpi_ratings`)

- `payroll_kpi_ratings`: one row per (user, `item_key`, `period_date`): `outcome` GOOD / FAIR / POOR / NOT_WORKED, `comment`, `rated_by` / `rated_at`, `history` jsonb (the earlier answers), the item's name, position and frequency as rated. `payroll_kpi_rating_photos`: `rating_id` (NULL until a rating takes it), `file_id`, `taken_by`. `REVOKE DELETE, TRUNCATE` on the ratings. `payroll_settings.kpi_from` (date, NULL = every day counts), `payroll_line_items.basis` jsonb.
- Rules in `@tugeel/shared/payroll` (`ratings.ts`): `kpiRatingPeriods(frequency, month, span)`, `kpiCountedSpan(month, kpiFrom, employment)`, `kpiRatingsScore`, `kpiMonthScore` = (full days × 100 + counted days × average) ÷ month days. Weekly periods run Sunday to Saturday, two-weekly ones close on the second and fourth Saturday.
- `PayrollKpiRatingsService`: `status`, `mine(ctx, month)`, `all(ctx, month)`, `received(ctx, month)` (the employee’s own), `save(ctx, ratings)`, `addPhoto(ctx, fileId)`, `scoresOf(month)` (what a run takes). `useRatingsChanged` lets `PayrollRunsService` recompute the open run after every save (REVIEW → DRAFT; an APPROVED month answers 409).
- Routes: `GET /ratings/status` → `{ evaluator, pending }`, `GET /ratings/mine?month=`, `PUT /ratings` `{ ratings: { userId, itemKey, date, outcome, comment?, photoIds? }[] }`, `POST /ratings/photos` (Idem; a `payroll.rating_upload` file), `GET /me/ratings?month=` (signed in; the service checks that the caller is the item's evaluator); `GET /ratings?month=` (view, score or manage), `GET /kpi-settings` (view), `PUT /kpi-settings` `{ kpiFrom }` (manage).
- A rated item is `MANUAL` with a daily, weekly or two-weekly frequency. Its score follows the ratings until payroll types one with a note. A person who never punched and has no rating in the counted days has no score (nobody is paid 0 in silence).
- `KPI_SOURCES` is the library of measures; those outside `BUILT_KPI_SOURCES` are typed by hand on the run (none since ADR-0395).
- Screens: web «Хүний нөөц → Цалин → KPI-ийн үнэлгээ» (`ratings-page.tsx`, open to every employee, the list holds only one's own to rate; «Бүх үнэлгээ» for payroll), the home page's «Анхаарах» row, «KPI тооцож эхлэх өдөр» on «Цалингийн тохиргоо», «Файл татах / Файлаас оруулах» on «Албан тушаалын KPI» (`position-kpi-file.ts`); staff app `/ratings`, `/ratings/rate`, `/payroll/ratings`.
- «KPI үнэлгээ» (the monthly percent) is called «KPI оноо оруулах» now.

### Measures Bto scores by itself (ADR-0386, migration `0240_store_sales_plans`)

- Port `KPI_MEASURES` (`kpi-measures.ts`): `measure(month, requests)` → a score and its `basis` per person and item; bound by module `store-kpi` (`docs/modules/store-kpi.md`). `PayrollKpiScoresService.scoresOf(month)` puts the ratings' and the measures' scores together for a run; without a binding those items are scored by hand.
- A `SALES_PLAN` item passes or fails by itself, so `kpiEarned` gets no threshold for it (its threshold lowers the plan's bar). A `SALES_RACE` item keeps `prizes` (by place, the first not smaller than the next, up to 20) and may score up to 999.99; the CHECK `payroll_line_items_score` allows that for this source only.
- `basis.kind` is RATINGS, SALES_PLAN or SALES_RACE, with `plan` / `race` / `share`. A score typed over a measure needs a note, like one over the ratings. `PayrollRunsService.scoresChanged(ctx, month, userIds?)` recomputes the open run (REVIEW → DRAFT); `isApproved(month)` is what the plans ask before a change.

### Scores read from the records (ADR-0392, ADR-0393, ADR-0395)

- Eight more sources are built (`BUILT_KPI_SOURCES`): TILL_VOIDS, RECEIPT_EDITS, RECEIVING_ACCURACY, SHELF_REVIEW, CAMERA_CHECKS, EQUIPMENT_CHECKS, STOCK_COUNTS, STOCK_ORDERING; what each reads is in `docs/modules/store-kpi.md`. Until its position names it with `AUTO`, an item stays as it was.
- `unitCut` on a position's item (jsonb): what one void or edited product takes off, required (above 0, at most the item's amount) for the two sources of `hasKpiUnitCut` and dropped elsewhere. A run reads it from the position, and the line keeps the amount used in `basis.cuts.each`. `unitCuts` (`@tugeel/shared/payroll`) stops at what the counted days are worth.
- The payslip, the run's line window (`basis-note.tsx`) and the staff app say what a score was made of. `basis.missing` > 0 (unrated counter videos, an undecided equipment check, an unmarked participant) blocks the approval like a missing rating.

### The salary of missed hours (ADR-0391, migration `0242_shift_roster`)

- `payroll_position_kpis.deduct_attendance` (default false; `deductAttendance` on `PositionPay`, optional on its `PUT` and in the position file): only those positions' people lose the pay of planned hours they missed.
- `payroll_lines.attendance_cut` ≥ 0 and ≤ the salary paid; `attendance_basis` jsonb = `{ from, to, monthMinutes, missedMinutes, days: { date, kind: ABSENT | LATE | UNPAID, minutes }[], unplannedDays }`. The line's `baseSalary` in the API is what is paid of the salary **after** the cut; `monthlySalary` is the month's own.
- `attendanceCut` = the missed days' `missedPay` (salary × minutes ÷ planned minutes of the month, whole MNT per day) added up, never more than the salary paid; it leaves before НДШ and ХХОАТ. Counted from `kpi_from` to yesterday, from hr's report rows (`missedMinutes`). Days that follow only the company's hours are never cut: `unplannedDays` counts them and the run names those people. `monthPlanMinutes` gives such days the average of the typed ones. Shared rules: `packages/shared/src/payroll/attendance-cut.ts`.
- The month's workdays (`salaryDays`) read the plan by date too, so a typed roster decides the share of someone who joined or left inside the month.
- Screens: the run's line window shows «Ирцийн суутгал» day by day with the hour's pay, the list the amount under the salary; the payslip in the staff app the same; the Excel a column.

### Phase 1 on the branch: salaries on the employee (ADR-0359 #1–#3)

- `payroll_salaries` (migration `0209_payroll_salaries_bank`): user + `effective_month`, `base_salary`, `kpi_amount` ≥ 0. The salary in force for a month is the latest row at or before it; total = base + KPI. Only added to: the `app` role may not DELETE or TRUNCATE, and the trigger `payroll_salary_history_guard` refuses a key change and any write into a month whose run left DRAFT (23514). `PayrollSalariesService.save` decides which month a change names: «Энэ сараас» = the salary month (`PayrollTermsService.salaryMonth`: the calendar UB month, or the month before while its run is still DRAFT), and recomputes that draft's line at once; «Дараа сараас» = the month after it. A second save for the same month replaces the scheduled row. The audit (`payroll_salary`) never holds amounts.
- The migration copied, for this month, next month and every DRAFT run month, the salary the old rules gave (personal override > position rate via the assignment in force > the terms' own amount, the legacy flag as before) and KPI = the sum of the old KPI items; a month repeating the one before is not copied. `test/integration/payroll-salaries.int-spec.ts` runs that SELECT (between `-- copy:select:begin` / `end`). Before merge, compare the copy with the old resolution on the real data (the verification SQL in the PR).
- A run takes a person whose terms are not inactive and who has a salary in force for the month. The KPI becomes one line item `kpi` (MANUAL) = the KPI amount, scored 100 % until a scorer sets the month's percent; the attendance stays on the line beside it.
- `payroll_terms` adds `bank_name`, `bank_account` (8–20 digits or `MN` + 18 digits, spaces and dashes dropped), `bank_holder` (defaults to the name); the bank comes from `payroll_settings.banks` (`GET/PUT /payroll/banks`, default `PAYROLL_DEFAULT_BANKS`). The full account is shown only with `hr.payroll.view` and to the employee in `/me/terms`; the list and the audit keep the last 4 digits.
- `PUT /terms/:userId` = `{ paysSocialInsurance, active, bankName?, bankAccount?, bankHolder? }`; `PUT /terms/:userId/salary` = `{ baseSalary, kpiAmount, effective: THIS_MONTH | NEXT_MONTH }`. `Terms` adds `kpiAmount`, `monthlyTotal`, `salaryMonth`, `nextKpiAmount`, `history`, the bank fields.
- Positions carry no salary: `hr_position_salaries` and `payroll_salary_overrides` are history only (`REVOKE INSERT, UPDATE` on the position rates); the position screens lost their salary fields.

### Phase 2 on the branch: KPI percent and bonuses (ADR-0359 #4, #5)

- The run's sheet shows per person: «Тогтмол цалин», KPI (earned, with the month's percent under it), «Урамшуулал» (the taxable additions), «Нийт», НДШ, ХХОАТ, «Урьдчилгаа», «Суутгал» (free deductions + source deductions), «Гарт олгох», the employer's НДШ.
- The KPI percent is the `kpi` item's score, set in the line window or by a scorer (`hr.payroll.score`, no amounts) with a note; empty = not scored, which blocks approval. The scoring view adds `attendanceMeasured`, `workdays`, `attendedDays`, `lateDays` so the month's attendance stands beside the percent.
- A bonus («Урамшуулал») is an `ADDITION` adjustment with `taxable = true` and its description as the name; the line window offers «Урамшуулал нэмэх» and «Суутгал нэмэх» only. Old untaxed additions still show as «Нэмэгдэл».

### Phase 3 on the branch: deduction groups, the cap and the carry-over (ADR-0359 #6, #8, #9)

- A line keeps its deductions by group (migration `0211_payroll_carry_over`): `deductions_expiry` (EXPIRY_SALE), `deductions_count` (STOCK_COUNT, phase 4), `deductions_other` (free DEDUCTION adjustments + carried «Бусад»), and `carried`. `deductions` = their sum. Returns stay untaxed refunds in `other_additions`.
- The cap: the room is the net with no deduction (gross − НДШ − ХХОАТ − advance + untaxed additions). `capDeductions` (`@tugeel/shared/payroll`) takes what fits; the excess is carried «Бусад» first, then the count shortage, then the expiry loss. Net = room − taken, so it is below zero only when the advance alone is larger than the pay (the web shows it red).
- Every source change (record, month move, carry, reversal) recomputes the person's DRAFT line through the hook `useLineRecompute` that `PayrollRunsService` registers; the raw delta update is gone.
- Approval recomputes the whole run first (attendance, rates, sources), then settles every open source in full and writes, per group, a `CARRY_OVER` source of the next month for what was not taken: the newest piece first, linked by `carried_from_id` to its source (null for this month's free deductions), `carried_group`, `carried_by_run_id`. It is assigned to the next month, or left without a month when that month is already approved. The next month's DRAFT line takes it at once.
- Reopen reverses each carry of that run with a negative `CARRY_OVER` (`reverses_id`), unless a later approved month already settled one; then reopen is refused (409). The guard trigger now treats the carry columns as immutable and checks a carry reversal like a return.
- `PayrollLine` adds `deductionsExpiry`, `deductionsCount`, `deductionsOther`, `carried`; run totals add `carried`; `PayrollRunDetail.newDeductions` counts open sources of a DRAFT assigned after `computedAt` (the banner «N шинэ суутгал»). A payslip source entry adds `carriedGroup` and a name per kind.

### Phase 4 on the branch: a count's shortage charged to an employee comes off pay (ADR-0359 #7)

- `POST /stock-counts/{id}/approve` takes an optional `payrollMonth` (`YYYY-MM`). With it, each charged shortage whose party is a USER is recorded as a `STOCK_COUNT` source (key `count:{countId}:user:{userId}`, reference = the count number, requested month = `payrollMonth`) through the inventory port `COUNT_PAYROLL_DEDUCTIONS`, bound by `CountPayrollModule` (`apps/api/src/count-payroll.module.ts`) over `PayrollSourceDeductionsService`. Its `DAMAGE_CHARGE` receivable is not made; customers, suppliers and typed names stay receivables. Absent or null keeps the old receivable for everyone. Never both; receivables made before stay as they are. The stock still leaves as cost of sales; the amount is the line's `chargeAmount` at the selling price.
- The web approval dialog has «Цалингаас суутгах» on by default with this month; off keeps receivables. The audit of the approval names the month when any amount went to pay.
- `normalizeSource` accepts `STOCK_COUNT` (≥ 0, no reversal). The draft run line shows it under `deductionsCount`.

### Phase 5 on the branch: HR sends the month for review, the accountant approves (ADR-0359 #10)

- New right `hr.payroll.approve` («Хянуулсан цалинг батлах, буцааж нээх»): ADMIN and, with `hr.payroll.view`, ACCOUNTANT by default. HR keeps `manage` and no longer approves.
- Run states `DRAFT → REVIEW → APPROVED` (migration `0212_payroll_review`: `payroll_runs.status` adds REVIEW, `submitted_by`/`submitted_at` with check `payroll_runs_submitted`; the settlement guard of 0129 now also accepts a REVIEW run).
- `POST /payroll/runs/{id}/submit` (manage): a DRAFT with lines and every MANUAL item scored goes to REVIEW, audit SUBMIT. `approve` (approve right) only from REVIEW, 409 from DRAFT; it recomputes first as before. `reopen` needs the approve right and a reason.
- Any edit of a month under REVIEW returns it to DRAFT first (audit `RETURN_TO_DRAFT`, submitter cleared): recompute, a score, a free line added or removed, an advance recorded or voided, a salary saved «Энэ сараас». New source deductions do not: the banner shows them and approval recomputes.
- Web: «Хянуулахаар илгээх» for HR, «Батлах» and «Буцааж нээх» for the approver, a REVIEW badge «Хянуулж буй» and banner. Scoring stays open under REVIEW.

### Phase 6 on the branch: the reports of an approved month (ADR-0359 #11)

- `payroll_terms.register_no` (migration `0213_payroll_register_no`, check `payroll_terms_register_no`: two Cyrillic letters and eight digits). Optional, saved with the account (`registerNo` on `PUT /payroll/terms/{userId}`; absent keeps it, null clears it); spaces dropped and upper-cased (`normalizeRegisterNo`, `isRegisterNo` in `@tugeel/shared/payroll`). The audit keeps the two letters and the last two digits.
- `GET /payroll/runs/{id}/social-insurance.xlsx`, `/pit.xlsx`, `/bank-transfer.xlsx` (`hr.payroll.view`), 409 `DOC_STATE_INVALID` unless the run is APPROVED.
  - НДШ: every insured line with an insurance base above zero: №, name, register number, position, insured salary, employee share, employer share, total; a total row.
  - ХХОАТ: every insured line (the payroll taxes the insured only): gross, employee insurance, taxable income, tax before the credit, the credit, the tax; a total row.
  - Bank transfer: every line paid more than zero with an account, then a total row; under it «Данс бүртгэлгүй ажилтан» lists the rest with their own total, paid by hand. The description is «YYYY-MM сарын цалин».
- The bank list's columns are one definition, `BANK_TRANSFER_TEMPLATE` in `modules/payroll/bank-transfer-template.ts`, with its labels in `mn.payroll.excel.bank`. When Khan Bank's sample file comes, that file is the one place to reshape.
- Web: a «Тайлан» menu on an approved month's page with the three files; «Регистрийн дугаар» in the person's window.

### Phase 7 on the branch: the staff app's «Миний цалин» (ADR-0359 #12)

- `GET /payroll/me/pending-deductions` (any signed-in person): the caller's own source deductions that no approved payslip holds yet (unsettled, or settled to a run still DRAFT or REVIEW), each with its kind, group of a carry, reference, amount and the month it is set for. No user id, nothing of anyone else.
- Payslip screen: bonuses (taxed additions) under «Урамшуулал» with their descriptions, the other free lines as before, the deductions by group (expiry loss, count shortage, other), untaxed additions, and the part carried to next month with a note.
- «Миний цалин»: «Удахгүй суутгагдах» above the months lists the pending deductions; a return credit shows as a plus.
- «Миний KPI»: the person's own salary account (bank, number, holder), read only, with «Данс бүртгэгдээгүй байна» when none. Since 2026-12-23 it opens with the month's KPIs as they stand: `GET /payroll/me/kpi?month=` (any signed-in person, `PayrollMyKpiService`) builds the caller's sheet from their position and takes the scores the run would (`PayrollKpiScoresService.scoresOf(month, userId)`), each with its basis; `earned` is null while nobody can say. An approved month answers with the payslip's own items; a score HR typed on an open run is not shown before the approval.

Status: the api built 2026-11-20 (branch `task/payroll-core`, migration `0119_payroll`). The web pages and the staff app's screens are separate tasks and build from this document. Nothing is posted to the books yet (finance-core D21).

## 1. Purpose

For one month HR computes every employee's pay from a KPI sheet — fixed salary + an attendance KPI scored by the attendance system + any number of work-evaluation KPIs scored by a person, each worth a fixed amount — minus the advances and the taxes; approves the month; and each employee reads their own payslip. The fixed salary of someone who joined or left inside the month is split by their planned workdays (owner 2026-11-21, ADR-0235 «Amendment 2026-11-21»). The arithmetic lives in `@tugeel/shared/payroll` (`kpiEarned`, `attendanceCounts`, `attendanceScore`, `salaryDays`, `proratedSalary`, `employedSpan`, `plannedWorkdays`, `isSalaryProrated`, `payslipTotals`, `pitCreditFor`, `checkPayrollSettings`, `DEFAULT_PAYROLL_SETTINGS`, the patterns and limits) and is never re-implemented.

Money in every request and response is **text** with at most two decimals (`"300000"`, `"173800.00"`); a percent is text 0–100 with at most two decimals (`"86.9"`); a month is `YYYY-MM`.

Since ADR-0243, an assigned employee's fixed salary comes from HR's effective-month salary assignments and position rates. The initial position rate starts in its creation month; a later rate change starts next month. A newly registered employee's salary assignment starts this month; binding an existing employee or moving them to another position starts next month, while the position's permissions change immediately. Personal terms still own the KPI sheet, insurance flag and active flag. An employee with an applicable position salary and no `payroll_terms` row participates automatically with insurance enabled and no KPI items. An explicitly inactive row excludes them. Legacy employees without a position continue using their stored personal salary. Before the first salary assignment/rate, only a personal row marked as holding a genuine legacy salary supplies a fallback; otherwise the employee is excluded, rather than assigning a current rate retroactively. Saving or applying KPI items for assigned staff never creates a legacy fallback.

Since ADR-0244, an assigned employee can have an explicit PERSONAL salary override, effective next month. `payroll_salary_overrides` holds dated amounts; null resumes position inheritance. The override survives position rate changes and reassignment until reset. A salary omitted from a terms save does not create or reset an override; KPI-only saves preserve inheritance. The effective override is resolved by payroll run month before the position default and never rewrites approved history. The public identity access gate serializes terms writes with HR assignments. A holder of `hr.payroll.manage` may change their own employee-only override as well as another employee's; this does not grant position assignment or self-position moves. Each revision/reset is audited, with historical audit amounts masked unless `hr.payroll.view` or actual ADMIN authorizes them.

## 2. Owned tables

| Table | What |
|---|---|
| `payroll_settings` | one row (`id = 1`): `late_penalty_percent`, `employee_si_percent`, `employer_si_percent`, `minimum_wage`, `si_cap_multiplier`, `pit_percent`, `pit_credits` jsonb (`{ upTo, credit }[]`, lowest first, the last may be open). No row = `DEFAULT_PAYROLL_SETTINGS`. `REVOKE DELETE, TRUNCATE` |
| `payroll_kpi_templates` | name (unique among live ones, case-insensitive), `items` jsonb (`{ key, name, source, amount, sort }[]`), `archived_at`. `REVOKE DELETE, TRUNCATE` |
| `payroll_terms` | per user: `base_salary` (legacy salary, preserved when a position is assigned), `position_legacy_salary` (true only for a genuine personal salary; migration preserves existing rows, newly assigned rows default false), `pays_social_insurance`, `template_id` (origin only), `items` jsonb (the person's own sheet), `active`. Salary assignments and position rates belong to HR. `REVOKE DELETE, TRUNCATE` |
| `payroll_salary_overrides` | user + effective month, nullable base_salary (null = resume position default), updated_by/at. Only next-month revisions, immutable once effective; REVOKE DELETE, TRUNCATE |
| `payroll_advances` | user, `month`, `amount` > 0, `paid_on`, `note`, `created_by`, `voided_at` / `voided_by` / `void_reason`. `REVOKE DELETE, TRUNCATE` |
| `payroll_runs` | `month` (unique), `status` DRAFT / APPROVED, `note`, `settings` jsonb (the rates last computed with), `attendance_to`, `computed_at`, `created_by`, `approved_by` / `approved_at`, `reopened_by` / `reopened_at` / `reopen_reason`. `REVOKE DELETE, TRUNCATE` |
| `payroll_lines` | (run, user) unique: the snapshot (`full_name`, `position`, `division_name`, `base_salary` = the terms' monthly salary, `pays_social_insurance`), the fixed salary's split (`salary_days`, `salary_month_days`, `salary_paid`; NULL on a line computed before 2026-11-21 = `base_salary` paid whole, migration `0121_payroll_prorate`), attendance (`attendance_measured`, `workdays`, `attended_days`, `late_days`) and the totals (`kpi_total`, `taxable_additions`, `gross`, `si_base`, `employee_si`, `employer_si`, `pit_credit`, `pit`, `advance`, `other_additions`, `deductions`, `net`) |
| `payroll_line_items` | a KPI item on a payslip: `key`, `name`, `source`, `amount`, `sort`, `score_percent` (NULL = not scored), `base_percent` / `penalty_percent` (attendance), `earned`, `note`, `scored_by` / `scored_at` |
| `payroll_line_adjustments` | a free line: `kind` ADDITION / DEDUCTION, `name`, `amount` > 0, `taxable` (ADDITION only), `created_by` |

The last three are a draft's working paper (`REVOKE TRUNCATE` only); the triggers `payroll_lines_keep_approved`, `payroll_line_items_keep_approved` and `payroll_line_adjustments_keep_approved` refuse every insert, update and delete once the run is APPROVED (SQLSTATE 23514).

## 3. Services (`modules/payroll`)

- `PayrollSettingsService.get() / update(ctx, settings)`.
- `PayrollTermsService`: `templates(includeArchived)`, `saveTemplate(ctx, id | null, input)`, `archiveTemplate`, `applyTemplate(ctx, id, userIds)`; `list()`, `one(userId)`, `save(ctx, userId, input)`, `mine(userId)`, `activeByUser(tx, month)`.
- `PayrollAdvancesService.list(filter) / create(ctx, input) / void(ctx, id, reason)`.
- `PayrollRunsService`: `list()`, `get(id)`, `line(runId, lineId)`, `create(ctx, { month, note })`, `recompute(ctx, id, refreshTerms)`, `score(ctx, id, scores)`, `addAdjustment` / `removeAdjustment`, `approve(ctx, id)`, `reopen(ctx, id, reason)`, `scoringRuns(ctx)`, `scoring(ctx, id)`, `myPayslips(ctx)`, `myPayslip(ctx, month)`, `advanceChangedInTx(tx, month, userId)`.
- `PayrollExportsService.runWorkbook(id)` (api only). `PayrollPeopleService` reads hr's staff list and each person's week plan (`HrSettingsService.employees`).

`modules/payroll/index.ts` exports the two Nest modules, the three right codes, and the trusted `PayrollSourceDeductionsService` source port. Expiry imports that public port; payroll still depends only on `identity` and `hr` (`WorkforceService`, `HrReportsService`, `HrSettingsService`, `PositionsService`). Salary assignments and rates are resolved through `PositionsService.baseSalariesForUsers(tx, userIds, month)`, never through HR tables. Current pay terms also read `salarySchedulesForUsers` to show an upcoming assignment or rate even when the employee has no current salary assignment yet.

### Durable expiry sale deductions (ADR-0245)

`payroll_source_deductions` owns immutable source kind/key/reference, employee, signed money,
original requested month and an optional original allocation (`reverses_id`). Only the assigned
month and its actor/time can change. `(source_kind, source_key, user_id)` is unique. The source
module supplies the already calculated VAT-exclusive actual-sale loss and frozen employee split;
payroll never reads expiry/receipt/cost tables or recalculates those prices. Sale allocations are
nonnegative; return allocations are nonpositive and cannot cumulatively exceed the original
employee's sale allocation. Finite NUMERIC(14,2), immutable identity/amount and cumulative return
checks also hold in PostgreSQL. Neither source rows nor settlement history can be deleted or
truncated by the application.

`PayrollSourceDeductionsService.recordInTx(tx, actor: Actor, input)` is a server-only port, with
`{ sourceKind: 'EXPIRY_SALE' | 'EXPIRY_RETURN', sourceKey, sourceReference, requestedMonth,
reversesSourceKey?, allocations: { userId, amount: string }[] }`. It writes in the caller's sale
transaction and needs no payroll permission. Exact immutable payload replay returns the same
rows; a changed payload conflicts. IDs must be unique per request and money must be finite text
with no more than two decimals. There is no HTTP endpoint for creating arbitrary source charges.
Commerce calls `lockInTx(tx)` once for the whole batch before its first expiry financial row
lock, following the stock posting flow's existing order for stock locks. The port reacquires
that transaction-reentrant gate defensively on each allocation write.

The operator chooses any writable month, including a past DRAFT month. A future chosen month
can wait for its run; future run creation remains prohibited. Missing runs, missing/ineligible
payroll lines and approved months retain
their sources without rejecting a completed sale or choosing another month. Read states are
`NEEDS_MONTH`, `WAITING_RUN`, `MONTH_CLOSED`, `MISSING_LINE`, `READY`, `SETTLED`. Pending sources
are independent of draft lines, so `recompute(refreshTerms: true)` can remove and later restore
an employee without losing an obligation. Every draft recompute derives source totals afresh.
Positive source money adds to deductions after SI/PIT; negative money adds to untaxed additions,
leaving gross and the tax basis unchanged. The existing negative-net policy remains unchanged.

Before settlement, returns inherit the original allocation's assigned month. After an approved
settlement, a return becomes an unassigned credit and needs an explicitly chosen writable
month; the approved payslip is unchanged. Reassigning a pending source moves that employee's
pending sale and pending returns together, while settled sources cannot move. No other month
is selected automatically.

`payroll_source_settlements` freezes each exact source amount and run on approval, with one active
settlement per source. Reopening first makes the run DRAFT, then releases its settlements while
preserving their history and recalculates the draft. Reapproval appends fresh settlement rows;
it never pays or deducts the same source twice. Source writes enter a transaction-scoped source
batch gate before source keys and sorted payroll months, so repeated calls for a multi-line sale
cannot invert source/month locks. Approval/recompute/reopen use the same month locks and take
neither source locks nor the batch gate.

| Route | Right | Contract |
|---|---|---|
| `GET /source-deductions?sourceReference=&sourceKey=&userId=&month=&pendingOnly=` | view | up to 2000 newest source allocations, state and settlement/release history |
| `PUT /source-deductions/:id/month` | manage | `{ month: 'YYYY-MM' }`; choose any month with no APPROVED run, returning the pending employee group |

`Payslip` / `Line` additionally carry `sourceDeductions[] = { id, name, sourceKind,
sourceReference, amount }`; the signed amount is only that employee's allocation. The transparent
label is **Хугацааны хямдралын алданги**. An employee's own approved payslip contains no source
key, purchase/receipt cost, other employee's allocation or employer cost. Score-only users see
no source amounts. Protected source reads require payroll view, month assignment requires
manage. New source audit payloads contain IDs, month and state metadata only; approval audit
also omits monetary totals because generic audit readers need not hold payroll rights.

`apps/api/test/integration/expiry-payroll.int-spec.ts` covers exact/concurrent replay, invalid
money and duplicate employees, sale rollback, chosen future and past DRAFT months, pending and settled returns,
explicit credit assignment, draft projection and unchanged tax basis, recompute/removed line
durability, protected reads, employee isolation, approval/reopen history, and SQL immutability.
`apps/api/test/integrity/expiry-payroll-races.spec.ts` covers cumulative concurrent returns,
database over-reversal/NaN guards and approval racing a finalized sale without losing its debt.

## 4. REST (`/api/v1/payroll/…`)

Rights: **view** = `hr.payroll.view`, **manage** = `hr.payroll.manage`, **score** = `hr.payroll.score` or manage, **self** = any signed-in staff member. `Idem` = needs an `Idempotency-Key` header.

### The employee's own side (self)

| Route | Answer |
|---|---|
| `GET /me/payslips` | `Payslip[]`: the caller's payslips of APPROVED runs, newest month first |
| `GET /me/payslips/:month` | `Payslip`; 404 when the month has no approved payslip for the caller (no run, a draft, or not on it); 422 for a bad month |
| `GET /me/terms` | `{ hasTerms, positionId, position, positionSalaryEffectiveMonth, baseSalary, nextBaseSalary, nextEffectiveMonth, paysSocialInsurance, items: KpiItem[], kpiTotal }`: the caller's own active sheet and current salary (`hasTerms: false` with zeros when none or explicitly inactive) |

### Settings

| Route | Right | Body → answer |
|---|---|---|
| `GET /settings` | view | → `Settings` |
| `PUT /settings` | manage | `Settings` → `Settings`; 422 for a percent outside 0–100 or credit steps that do not rise |

`Settings` = `{ latePenaltyPercent, employeeSiPercent, employerSiPercent, minimumWage, siCapMultiplier, pitPercent, pitCredits: { upTo: string | null, credit }[] }`.

### KPI templates

| Route | Right | Body → answer |
|---|---|---|
| `GET /templates?includeArchived=` | view | → `Template[]` |
| `POST /templates` (Idem) | manage | `{ name, items: KpiItemRequest[] }` → 201 `Template`; 409 `DUPLICATE_VALUE` for a live name; 422 for two ATTENDANCE items |
| `PUT /templates/:id` | manage | the same body → `Template` |
| `PUT /templates/:id/archived` | manage | `{ archived }` → `Template` |
| `POST /templates/:id/apply` | manage | `{ userIds: number[] }` → `Terms[]`: the template's items replace those people's sheets (salary and insurance flag kept; a person without terms gets them with salary 0) |

`KpiItem` = `{ key, name, source: 'ATTENDANCE' | 'MANUAL', amount, sort }`. `KpiItemRequest` = `{ key?, name, source, amount, sort? }`: send an existing item's `key` back so its score on a draft survives a refresh; omit it for a new item. `Template` = `{ id, name, items, total, archivedAt, updatedAt }`.

### Pay terms

| Route | Right | Body → answer |
|---|---|---|
| `GET /terms` | view | → `Terms[]`: every employed person (and anyone who left but still holds terms), with or without terms |
| `GET /terms/:userId` | view | → `Terms` |
| `PUT /terms/:userId` | manage | `{ baseSalary?, usePositionSalary?, paysSocialInsurance, templateId?, items: KpiItemRequest[], active }` → `Terms`; for assigned employees, explicit salary schedules a personal override next month; omit to preserve the mode or usePositionSalary=true to reset next month (cannot accompany baseSalary); salary remains required for legacy unassigned employees |

`Terms` = `{ userId, fullName, positionId, position, positionSalaryEffectiveMonth, divisionId, divisionName, left, hasTerms, active, baseSalary, nextBaseSalary, nextEffectiveMonth, paysSocialInsurance, templateId, templateName, items: KpiItem[], kpiTotal, updatedAt }`. `positionId` and `position` identify the employee's current card binding; the nullable `positionSalaryEffectiveMonth` says when that binding supplies salary. `baseSalary` is the current month's effective assignment/rate, or preserved legacy fallback, so a pending card change does not change current pay. The nullable next fields identify the nearest scheduled salary. ADR-0244 adds `salarySource` / nullable `nextSalarySource` (`POSITION`, `PERSONAL`, `LEGACY`) and independent nullable `positionBaseSalary`, `positionNextBaseSalary`, `positionNextEffectiveMonth` defaults to both Terms and own Terms. They distinguish an employee override from a shared position rate. `hasTerms` includes an applicable position's automatic defaults. Changing terms changes no existing run.

### Advances

| Route | Right | Body → answer |
|---|---|---|
| `GET /advances?month=&userId=&includeVoided=` | view | → `Advance[]` (at most 2000, newest first) |
| `POST /advances` (Idem) | manage | `{ userId, month, amount, paidOn, note? }` → 201 `Advance`; 409 `DOC_STATE_INVALID` when the month's run is APPROVED |
| `POST /advances/:id/void` | manage | `{ reason }` → `Advance`; 409 when voided already or the month's run is APPROVED |

`Advance` = `{ id, userId, fullName, month, amount, paidOn, note, createdByName, createdAt, voidedAt, voidedByName, voidReason }`. A DRAFT line of that person follows in the same transaction.

### Runs (HR)

| Route | Right | Body → answer |
|---|---|---|
| `GET /runs` | view | → `Run[]`, newest month first |
| `POST /runs` (Idem) | manage | `{ month, note? }` → 201 `RunDetail`; 409 `DUPLICATE_VALUE` (the month has one, `params.id`); 422 for a future month |
| `GET /runs/:id` | view | → `RunDetail` |
| `GET /runs/:id/lines/:lineId` | view | → `Line` |
| `GET /runs/:id/export.xlsx` | view | the run as Excel, one row per employee |
| `POST /runs/:id/recompute` | manage | `{ refreshTerms? }` → `RunDetail`: attendance, the fixed salary's workdays (the employed span from the card), advances and the rates read again; with `refreshTerms` the snapshot follows the terms as they are (people added and removed, salaries, items; a score stays with its item's `key`) |
| `POST /runs/:id/approve` | manage | → `RunDetail`; 409 `DOC_STATE_INVALID` with `params.unscored` while a MANUAL item has no score, or `params.lines = 0` |
| `POST /runs/:id/reopen` | manage | `{ reason }` → `RunDetail`; 409 unless APPROVED |
| `POST /runs/:id/lines/:lineId/adjustments` (Idem) | manage | `{ kind: 'ADDITION' | 'DEDUCTION', name, amount, taxable? }` → 201 `Line` |
| `DELETE /runs/:id/lines/:lineId/adjustments/:adjustmentId` | manage | → `Line` |

Every write on an APPROVED run answers 409 `DOC_STATE_INVALID` (`params.status`).

`Run` = `{ id, month, status, note, settings: Settings, attendanceTo, computedAt, createdAt, createdByName, approvedAt, approvedByName, reopenedAt, reopenedByName, reopenReason, lineCount, unscoredCount, totals }`; `totals` = `{ baseSalary, kpiTotal, gross, employeeSi, employerSi, pit, advance, otherAdditions, deductions, net, totalCost }`. `RunDetail` = `Run` + `lines: Line[]` (by name).

`Payslip` (the employee's view) = `{ id, runId, month, runStatus, approvedAt, userId, fullName, position, divisionName, baseSalary, monthlySalary, salaryDays, salaryMonthDays, paysSocialInsurance, attendanceMeasured, workdays, attendedDays, lateDays, items, adjustments, advances, unscoredCount, kpiTotal, taxableAdditions, gross, siBase, employeeSi, pitCredit, pit, advance, otherAdditions, deductions, net }` with
- `baseSalary` is the fixed salary **paid**: `monthlySalary` (the terms') × `salaryDays` ÷ `salaryMonthDays`, the planned workdays inside the employed span and in the whole month (null on a line computed before 2026-11-21). Prorated when `salaryDays < salaryMonthDays` (`isSalaryProrated`); the screens then show «11 / 22 ажлын өдөр» under «Тогтмол цалин»;
- `items[]` = `{ id, key, name, source, amount, scorePercent | null, basePercent | null, penaltyPercent | null, earned, note, scoredByName, scoredAt }` — for the ATTENDANCE item `basePercent` is attended ÷ workdays and `penaltyPercent` what the late days took off; the counts are on the payslip itself;
- `adjustments[]` = `{ id, kind, name, amount, taxable, createdAt }`; `advances[]` = `{ id, amount, paidOn, note }`.

`Line` (HR's view) = `Payslip` + `{ employerSi, totalCost }`.

Reading order of a payslip: `baseSalary` + each item's `earned` (= `kpiTotal`) + `taxableAdditions` = `gross`; − `employeeSi` (НДШ) − `pit` (ХХОАТ, after `pitCredit`) − `advance` − `deductions` + `otherAdditions` = `net`.

### Scoring (score)

These three routes are `@Authenticated()` and check `hr.payroll.score` or `hr.payroll.manage` in the service (403 otherwise). They show no amount.

| Route | Body → answer |
|---|---|
| `GET /scoring/runs` | → `{ runId, month, status, manualCount, unscoredCount }[]` |
| `GET /scoring/runs/:id` | → `Scoring` = `{ runId, month, status, lines: { lineId, userId, fullName, position, divisionName, items: { itemId, name, scorePercent, note, scoredByName, scoredAt }[] }[] }` (MANUAL items only; a person without one is left out) |
| `PUT /scoring/runs/:id/scores` | `{ scores: { itemId, scorePercent: string | null, note? }[] }` (1–500; `null` takes a score back) → `Scoring`; 422 for an ATTENDANCE item, an item of another run or a percent outside 0–100; 409 on an APPROVED run |

## 5. Invariants

1. All arithmetic goes through `@tugeel/shared/payroll`; money is two decimals HALF_UP, the attendance ratio one decimal.
2. A KPI item earns `amount × score %`, the score within 0–100; an unscored MANUAL item earns 0 and blocks approval.
3. The attendance score comes only from the time report's days (`HrReportsService.days`): attended ÷ planned workdays − late days × the penalty, never below 0; an untracked person gets 100 %, a month without planned days 100 %. The report holds only the days inside the employed span, so a newcomer's score counts from the day they joined; the KPI items' amounts are never prorated.
   - The fixed salary paid (ADR-0235, 2026-11-21) = the monthly salary × planned workdays inside the employed span (max(month start, `employed_on`) … min(month end, `left_on`)) ÷ planned workdays of the month, from the person's own week plan, money HALF_UP; whole when the span holds every workday or the month has none. Both counts and the amount are a snapshot on the line, read again on create and recompute of a DRAFT only.
4. A sheet holds at most one ATTENDANCE item; a person is on a run only with active terms (including an assigned position's defaults) and employed at some point of the month.
5. A run holds a snapshot: later changes of terms, templates, cards or rates reach a DRAFT only through `recompute`, and never an APPROVED run. Creation and `recompute(refreshTerms: true)` resolve the salary assignment and position rate using the run's month, so a scheduled increase or reassignment cannot change earlier months. The payslip's position label follows that month's salary assignment. Without `refreshTerms`, the salary, position and KPI snapshot stays; manual scores survive a refresh by item key.
6. An APPROVED run's lines, items and free lines never change (services and database triggers); its month takes no new or voided advance. Reopening needs `hr.payroll.manage` and a reason and is audited.
7. One run per month; never for a future month. Every write of a month holds that month's advisory lock.
8. An employee reads only their own payslips, only of APPROVED runs, without the employer's cost; a scorer without `hr.payroll.view` sees names and scores, never an amount.
9. Every write has an audit row in its transaction; the settings, templates, terms, advances and runs are never deleted.
10. The AI assistant reads nothing of payroll (no `ai.*` view).

## 6. Tests

`packages/shared/src/payroll/payroll.test.ts` (the KPI percent and its clamp; the counts from report days; the owner's 200,000 example; the fixed salary split by workdays — the owner's 1,000,000 → 500,000 example, a leaver mid-month, a whole month; the floor; an insured employee's НДШ and ХХОАТ with the credit; a non-insured employee; the capped base; a negative net; the credit table; the settings check; the month). `apps/api/test/integration/payroll.int-spec.ts` (the rates and the rights; templates, a duplicate name, two attendance items; a template applied and the sheet edited; a run built from 22 planned days with 20 attended and 2 late; an advance deducted; a manager scoring without seeing pay; an uninsured employee; free lines; recompute with and without `refreshTerms`; approval refused while unscored, then freezing — services and the `app` role's SQL; an employee reading only their own approved payslip; the Excel; reopen with a reason, a voided advance, the audit rows; a newcomer joined on 16 September: salary 11 / 22 = 500,000, attendance 11 of 11, a corrected card read on recompute, the approved line frozen and the payslip showing the split).

Removed with ADR-0359 (replaced by `payroll-salaries.int-spec.ts`): `payroll-positions.int-spec.ts` covered assigned new staff without personal rows, preserved legacy fallback and exclusion before the first salary assignment (also after KPI terms are saved), pending legacy bindings and reassignments taking salary next month, rejection of personal salary overrides, current versus next-month rates, stable manual scores on refresh, unchanged approved salary and position snapshots, and explicit inactive terms excluding an assigned employee.

## 7. Screens

Web «Хүний нөөц → Цалин» (`apps/web/src/features/payroll`: runs, a run's sheet with scoring, pay terms and templates, advances, settings) and the staff app's «Миний цалин» (`apps/mobile/app/(staff)/payroll`: the payslips, the own sheet, a scorer's screen). Under «Тогтмол цалин» the run's table, the line window (with the monthly salary) and the payslip show «11 / 22 ажлын өдөр» when the salary was split.

Two papers on A4 across (owner 2026-12-22, web only, `hr.payroll.view`; `print-sheet.tsx` holds their frame: `CompanyHead`, «Баталсан» with the director, the signatures at the foot):

- `/hr/payroll/positions/print?id=&from=` (`positions-print-page.tsx`): a sheet per position that has KPI items, from what «Албан тушаалын KPI» holds now: the facts, what the month's most is made of, each item with who rates it, when and how it is computed (with its own threshold, prizes and cut), the deductions and the rules. `from` replaces the date shown as «Хэрэгжих хугацаа» on the paper only.
- `/hr/payroll/runs/:id/print?position=` (`run-print-page.tsx`): a sheet per position of the run, a row per person with every KPI's amount and percent, the attendance cut, bonus, НДШ, ХХОАТ, advance, deductions and net; below, the reason of each deduction and bonus. A column nobody has is left out; the run's status is printed.

A new measure adds its `payroll.web.print.who|whenOf|howOf.<SOURCE>` texts, which these papers print.

Migration 0124 adds a nullable legacy marker without a default, preserving existing terms as NULL. The new column then defaults to false for future inserts. Existing NULL terms retain legacy salary; a normal save records true. Missing terms are never legacy. No existing business row is rewritten.
