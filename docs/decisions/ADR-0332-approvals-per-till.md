# ADR-0332: A senior cashier approves only at their own tills

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-11 |
| Deciders | Owner («Заалны архи пос засварын зөвшөөрөл Үндсэн заалын ахлах дээр очиж байгааг болиулах. Пос бүр ахлах кассууд дээр тухайн посын кассуудын зөвшөөрөл ирдэг байх. ЗБ дээр бүх посын зөвшөөрөл, засварын код хүчинтэй байна.»), Claude |
| Amends | ADR-0270 (a code approved a void at any till), ADR-0294 / owner 2026-12-08 (every senior cashier's till showed every till's approval request) |

## Context

The store has two tills, К1 «Үндсэн заал» and К2 «Заалны архи», each with its own senior cashiers. A void asked at К2 popped up on К1's senior cashiers' tills, and their codes worked at К2 too. The owner wants each till's voids answered only by that till's senior cashiers, while the floor organiser (ЗБ) answers every till.

## Decision

1. **Whose till.** A senior cashier's tills are their own till list on «Супермаркет → Кассчид» («Ажиллах пос», `pos_cashier_tills`, owner 2026-11-17). An approver with no list (the floor organiser, who is no till cashier; the admin) approves at every till. No new setting and no migration.
2. **Requests.** The edge shows a pending request only to approvers of the asking till (`KioskAuthService.approvesAt`), and refuses a decision on another till's request as not found.
3. **Codes.** The centre checks the code's owner against the till before it takes the code: another till's senior cashier's code is refused with `POS_APPROVAL_CODE_NOT_HERE` (403) and stays unused, so it still works on its own till. It does not count towards the five wrong codes.
4. The supervisor's PIN keeps ADR-0124's rule (the till's own supervisor list).

## Consequences

A senior cashier moved to another till is moved on «Кассчид»; a senior cashier with no till chosen approves everywhere, like the floor organiser.

## Related

ADR-0124, ADR-0270, ADR-0294, `docs/modules/pos.md`.
