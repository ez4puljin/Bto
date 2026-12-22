# ADR-0392: KPI scores read from what Bto already records

| | |
|---|---|
| Status | Accepted (migration `0243_kpi_measures`, additive) |
| Date | 2026-12-23 |
| Decider | Owner, 2026-12-22: the plan of the supermarket's KPI pay, approved 23:27 UB («баталсан»); «Өөрийнхөө саналаар шууд хий» 2026-12-23 |
| Amends | ADR-0385 #7 and ADR-0386 #5 (five more measures of the library), ADR-0312 (a counter video is rated, and in the office too), ADR-0307 (a deleted receiving line says why) |

## Context

Five of the supermarket's KPIs are already written down by the work itself: the voids a senior approves at the till, the edits of a booked receipt, the organiser's corrections of a seller's receiving, the handover review with the counter's video, and the camera operators' checks. Until now somebody would have counted them by hand at the month's end.

## Decision

1. **The measures** are answered by `store-kpi` through payroll's port (ADR-0386 #5) and are read again at every recompute; nothing is copied. They read only a person's counted days (`kpi_from`, joined, left); earlier days count whole.
2. **A fixed cut per case** (`UNIT_CUTS`): the item names an amount (`unitCut`), never a constant in code. Each case takes it off the part of the KPI the counted days are worth, and stops at nothing of it: a KPI is never negative and never touches the base salary.
   - `TILL_VOIDS`: every void somebody approved for the cashier, whatever its reason, one per approval as on «Устгалын хяналт».
   - `RECEIPT_EDITS`: every product edited later on a receipt this person booked, once per receipt and product; a changed note is not an edit.
3. **`RECEIVING_ACCURACY`**: the share of the seller's received lines the organiser neither corrected nor deleted because of the seller. Deleting somebody else's line asks why: `SELLER_ERROR`, `NOT_DELIVERED`, `OTHER_SUPPLIER`, `OTHER`; only the first counts. An app from before this sends no reason, and that deletion counts for nobody. No receiving in the month is a full score.
4. **`SHELF_REVIEW`**: the average of two halves, each worth the same: the organiser's handover ratings of the criteria marked `in_kpi`, and the ratings of the counter videos. A worked day (a punch, a review or a video) without a video is 0. A video not yet rated holds the month's approval back; a video whose file was cleared before anybody rated it holds nothing back. A day the organiser did not review counts nowhere; a seller never reviewed in the counted days has no score.
5. **Rating the videos**: «Сайн» is one tap, «Дунд» and «Муу» say why, and the seller reads it in the app. A counter video may be rated for 45 days (other photos still 7), in the staff app and on «Хүний нөөц → Ээлжийн үнэлгээ», which lists the month's days with unrated videos.
6. **`CAMERA_CHECKS`**: the share of the operator's worked days on which the day's quota of receipts (ADR-0343) and every void were checked, by whichever operator. A day is due once the day after it has passed.
7. **Which criteria count** is data (`facility_review_criteria.in_kpi`); the migration marks the display, the price labels and the cleanliness.
8. **By hand over a measure** stays as in ADR-0386 #8, and the payslip keeps what the score was made of.

## Alternatives considered

| Alternative | Why not |
|---|---|
| Counting a void only when its reason blames the cashier | The owner decided that every approved void counts, having seen the numbers. |
| A cut that may pass the KPI into the salary | The owner's rule: it stops at the KPI. |
| Making the deletion's reason mandatory in the api | The apps already on the phones would fail at the shelf. |
| Storing daily scores | A late rating, a deleted sale or an edited receipt would leave them wrong. |

## Consequences

`store-kpi` also reads inventory and facility (`eslint.config.mjs` G1). Payroll items carry `unitCut`; the positions' file does too. Tests: `packages/shared/src/payroll/measures.test.ts`, `store-kpi-measures.int-spec.ts`, `facility.int-spec.ts`, the web's `handover-page.test.tsx` and `position-kpi-file.test.ts`.

## Related

ADR-0273, ADR-0307, ADR-0312, ADR-0343, ADR-0378, ADR-0385, ADR-0386, ADR-0391; `docs/modules/store-kpi.md`, `docs/modules/payroll.md`, `docs/modules/facility.md`, `docs/modules/inventory.md`, `docs/modules/pos.md`.
