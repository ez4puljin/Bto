# ADR-0394: «Борлуулалтын биелэлт»: the plans, the tills' sales and the goods in demand, for everyone

| | |
|---|---|
| Status | Accepted (no migration, no new right) |
| Date | 2026-12-23 |
| Decider | Owner, 2026-12-23: «Заалны төлөвлөгөө хэр биелэлт яваа, Кассуудын борлуулалтын график болон Эрэлттэй байгаа бараа дүнгээр, тоогоор зэрэг хянах харах боломжтой цонх үүсгэ … Төлөвлөгөөнд хамааралтай бүх ажилтанд ажилтны апп ашиглан харах боломжтой байна. Web дээр хэн бүхэнд харагддаг байна.» |
| Amends | ADR-0386 #9 (the plans' progress no longer needs `pos.plans.view`; typing and approving still need `pos.plans.manage`) |

## Context

ADR-0386 shows how far a plan got only to holders of `pos.plans.view`. The people whose pay hangs on the plan could not see it, and nothing in Bto showed the tills' day by hour or what sells best right now.

## Decision

1. **One window**, «Супермаркет → Борлуулалтын биелэлт» (`/pos/progress`) on the web and `/sales-progress` in the staff app: the tills' plans of the month, the tills' net sales as a stacked chart, and the twenty best sellers ranked by money and by count side by side, each row saying both. A period is today (by hour), the last seven days, this month or the month before.
2. **Who**: on the web every signed-in staff member (`@Authenticated()`), as the owner said; the amounts sold and planned are therefore open to all staff, costs and profit are not shown. In the staff app the menu entry is there for whoever a plan concerns: their position is named on a planned till, or a plan of the month is their own (`GET …/status`). Their own hall and row come first and are marked «Миний».
3. **Only approved plans** are shown. A draft reads «Төлөвлөгөө батлагдаагүй» with the sales alone, since a number management has not approved must not reach the staff.
4. **States**: MET as soon as the sales reach the plan; MISSED after its last day; WAITING before its first; between them ON_TRACK or BEHIND against an even pace through yesterday, so nobody is «behind» every morning. «Өнөөдөр хэрэгтэй» is what was left this morning divided by the days left, today included.
5. **Where it runs**: under `/api/v1/reports/…`, which the centre sends to the reports' replica and its gate (ADR-0193), so many open screens never slow the tills' api. The screens ask again every two minutes.
6. Figures come from the tills as they are now (`PosSalesFiguresService`, returns taken off), never from a stored copy, as in ADR-0386 #3.

7. **Cashiers ranked** (web, owner 2026-12-25: «тоон графикуудыг илүү мэргэжлийн харагдацтай болго. Пос бүрийн Ахлах касс болон энгийн кассын борлуулалтаар нь эрэмбэсэн байна»): under the chart each till lists who sold there in the chosen period, the senior cashiers and the others apart, the most first, with the amount and the share of the till. A senior is whoever holds `pos.approval.codes`, as «Кассчид» marks them (ADR-0294). A return counts against the cashier of the sale it takes back, as in the race (ADR-0386). The chart (ECharts, the validated `--series-*` colours) says the period's total, each till's share, the average of the finished days and the best day or hour.

## Alternatives considered

| Alternative | Why not |
|---|---|
| Give every position `pos.plans.view` | The planning page shows drafts, suggestions and history, and every new position would have to be ticked. |
| Show it to everyone in the app too | The owner named the plan's people; a driver's menu does not need it. |
| One ranking with a switch | The owner asked for money and count at the same time. |

## Consequences

Tests: `store-kpi.int-spec.ts`, `plan-figures.spec.ts`, the web's `progress-page.test.tsx`, the staff app's `src/progress/logic.test.ts` and `menu.test.ts`. The staff app's screen arrives with the next APK (iPhones: with the deploy).

## Related

ADR-0193, ADR-0301, ADR-0385, ADR-0386; `docs/modules/store-kpi.md`.
