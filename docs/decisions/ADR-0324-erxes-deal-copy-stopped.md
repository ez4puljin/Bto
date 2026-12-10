# ADR-0324: The copy of erxes's deals is stopped and taken out

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-10 |
| Decider | Owner (2026-12-10: «https://app.puljika.site/sales/erxes татаж байгааг бүрэн зогсоож арилга») |
| Supersedes | ADR-0218 (new erxes deals as draft orders), ADR-0220 («Хугацаагаар татах») |

## Context

Until 2026-12-07 the company took its orders in erxes, and Bto copied them: every minute from the ticked pipelines (ADR-0218) and, on request, the deals of chosen days (ADR-0220), each as a draft order. Since 2026-12-07 orders are entered in Bto itself. A deal copied now would be a second order beside Bto's own, so the owner asked for the copy to stop and its page to go.

## Decision

1. **Bto reads no deal from erxes any more.** The job `erxes.pull`, its queue and its schedule are gone (`RETIRED_SCHEDULES` in `common/jobs/job-registry.ts`: the worker takes a retired job's schedule off pg-boss at each start, since pg-boss keeps the row otherwise). The routes `POST /erxes/pull`, `/erxes/range/*`, `/erxes/deals*`, `/erxes/pipelines*` and `/erxes/users*` and their services (`ErxesPullFlowService`, `ErxesRangeFlowService`, `ErxesCopyService`, `ErxesDirectoryFlowService`) are deleted.
2. **The page «Борлуулалт → Erxes-ээс ирсэн» (`/sales/erxes`), its menu entry, its dialogs and its guide article are deleted.**
3. **What was copied stays.** No table is dropped and no row changed: `erxes_deals` keeps which order came from which deal, and the order panel's «Erxes» section (`GET /erxes/orders/:orderId/deal`) still shows it, from Bto's rows only. The orders themselves are ordinary Bto orders and are not touched.
4. **The saved erxes sign-in stays** (`erxes_settings`, `GET/PATCH /erxes/settings`, `POST /erxes/settings/test`), without a screen: Erkhet's stock by location (ADR-0221, «Агуулах → Эрхэтийн үлдэгдэл») and «Эрхэт тулгалт»'s category and price profile of a product (ADR-0223) read erxes with it. Its switch `enabled` no longer does anything. Neither of the two reads a deal or writes anything to erxes.

## Consequences

Waiting deals (`erxes_deals.status = 'WAITING'`) are never tried again and no screen lists them. The tables `erxes_pipelines` and `erxes_users` are no longer read; they are dropped in a later migration when the two remaining uses of erxes go too. Changing the saved sign-in now takes the api (`PATCH /erxes/settings`). The integration suites `erxes-deal-copy` and `erxes-range` went with the code they proved.

## Related

ADR-0218, ADR-0220, ADR-0221, ADR-0223, `docs/modules/erxes.md`.
