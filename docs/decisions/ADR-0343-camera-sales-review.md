# ADR-0343: The camera operator checks the tills' sales too, against a daily quota

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-12 |
| Deciders | Owner (2026-12-12 «Камер хянагч дээрхи Касс засвар цэсийн нэрийг Касс камер хяналт болго … Өчигдөр болон өнөөдрийн кассын борлуулалтыг посоор, кассаар, борлуулалт дүн их-ээс бага руу, шалгасан гэх мэт шүүж харах … Шалгасан дарахад асуудалтай, асуудалгүй сонгодог. Тайлбар бичдэг … өдөр бүр их дүнтэй баримт дор хаяж 10ш, бага дүнтэй баримт хамгийн багадаа 30ш борлуулалт шалгадаг байх ёстой»), Claude (a project thread) |
| Amends | ADR-0270, ADR-0304 (the camera operator's check of voids) |

## Context

The camera operator (CCTV_OPERATOR, right `pos.voids.review`) checks the tills' voids in the staff app's «Касс засвар». The owner wants the same person to check the sales themselves against the cameras, with a daily quota, and the menu renamed «Касс камер хяналт».

## Decision

1. The staff app menu «Касс засвар» is «Касс камер хяналт». It opens on «Борлуулалт»; the voids stay unchanged under «Засвар».
2. `pos_sale_reviews` (migration `0194_pos_sale_reviews`, additive, ADR-0298): one check per sale — `sale_id` (PK), `reviewed_by`, `reviewed_at`, `outcome` (`ISSUE`/`OK`, the voids' `VOID_REVIEW_OUTCOMES`) and a non-blank `note` (≤ 500). `REVOKE UPDATE, DELETE, TRUNCATE` from `app`: a check is never changed; a second «Шалгасан» keeps the first.
3. Routes under `pos/sale-reviews`, all with `pos.voids.review` (no new right): `GET overview?day=TODAY|YESTERDAY` (the day's tills and cashiers, counts, the quota), `GET ?day=…&tillId&cashierUserId&band=HIGH|LOW&reviewed&outcome&sort=AMOUNT|TIME` (keyset, the largest first by default), `GET :id` (lines, payments with the cash handed over, time, cashier, approver, buyer), `POST :id {outcome, note}`.
4. The day is the sale's Ulaanbaatar `sold_day`; only today and yesterday are offered, as the owner asked. Returns are listed too, marked «Буцаалт».
5. The quota (`SALE_REVIEW_DAILY` in `@tugeel/shared/pos`): of one day's sales, at least 10 high-amount and 30 low-amount receipts checked. A receipt is high-amount from `SALE_REVIEW_HIGH_FROM` = 100,000₮ (owner 2026-12-12 18:19 UB «бага дүн нь 100.000-оос доош … Их дүнтэй баримт нь 100.000 дээш»; first built at 50,000₮). The quota counts the sales of the chosen day that are checked, whenever the check was made, so checking yesterday's sales this morning completes yesterday.

## Consequences

- The screen is in the staff app; the browser copy `/m/` (ADR-0301) gets it with the deploy, Android phones with the next staff APK.
- Nothing alerts on a missed quota or an `ISSUE` check yet; the web shows no sale checks yet.
- The 100,000₮ boundary and the targets are constants; changing them is one line.

## Addendum 2026-12-14: the admin sets the quota

Owner 2026-12-14 «Касс камер хяналт цэсний өдрийн шалгах норм admin гараар тохируулдаг болго».
`pos_settings` gains `sale_review_high_daily`, `sale_review_low_daily` (0–500) and
`sale_review_high_from` (a whole MNT amount above zero), migration
`0205_pos_sale_review_quota`, additive, defaulting to 10, 30 and 100,000₮. They are set on
«Супермаркет → Посын тохиргоо», card «Касс камер хяналтын норм», by `pos.manage`, through
`PUT pos/settings` and its audit row; the overview, the band filter and each row's band read them,
so a changed boundary moves every receipt of the day, checked or not. The constants in
`@tugeel/shared/pos` are only the defaults. The boundary was made settable with the quota (Claude's
choice: same card, same write); a target of 0 shows the quota as met.

## Related

ADR-0270, ADR-0298, ADR-0301, ADR-0304, `docs/modules/pos.md`.
