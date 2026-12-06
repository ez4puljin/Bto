# ADR-0294: «Ахлах касс» is ticked per cashier, and the till's own menu shows that cashier the void code

|           |                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                                          |
| Date      | 2026-12-07                                                                                        |
| Deciders  | Owner (2026-12-07, «pos/cashiers цэсэнд зарим касс дээр ахлах касс гэсэн сонголт хийх боломжтой болго … Ахлах кассын касс дэлгэцийн цэсэнд Засварын код хардаг цэс оруул … Зөвхөн ахлах кассууд болон Заал зохион байгуулагч нарын ажилтны апп дээр засварын код харах цэс харагддаг байна»), Claude |
| Relates   | ADR-0270 (the one-minute void code), ADR-0278 (a person's own staff-app menu rights), ADR-0275 (positions give access) |

## Context

ADR-0270 shows the one-minute void code to whoever holds `pos.approval.codes`: the «Ахлах кассчин»
and «Заалны зохион байгуулагч» positions, on the web page and in the staff app. The senior cashier
works a till of their own, where the code was not shown, and the owner wants to choose which
cashiers are senior on «Супермаркет → Кассчид» without giving them another position.

## Decision

1. «Ахлах касс» is the cashier's own `pos.approval.codes`, kept as a person's own right
   (`user_extra_permissions`, ADR-0278) rather than a new column: the web page, the staff app's
   menu and the centre's code issue already follow that right, so no migration and no new staff
   APK. `PUT /pos/cashiers/:userId/senior { senior }` (`pos.manage`) gives or takes it through
   `StaffAppMenusService.setOwnRight`, audited, never one's own. The list answers `senior` (the right
   from anywhere) and `seniorByPosition` (from the position: the tick shows set and cannot take it).
2. The snapshot marks such a cashier `approvalCodes: true` (absent otherwise); the kiosk's session
   carries it, and the sale screen's «Цэс» shows «Засварын код» only then. The till asks its edge
   (`GET /kiosk/approval-code`, every two seconds while open), which asks the centre
   (`POST /pos/sync/approval-codes/issue { userId }`, 8 s). The centre issues the person's code in
   force (ADR-0270 #2) only for an active cashier of an active account who holds the right now,
   else `FORBIDDEN`; an unanswered centre is `POS_APPROVAL_CODE_OFFLINE`.
3. Who sees the code stays a right: a senior cashier (ticked or by position), a floor organizer by
   position, and ADMIN. Nobody else's menu shows it.

## Consequences

- Whoever holds `pos.manage` (the cashiers page's right) may now give this one right; ADR-0278's
  other menu rights stay ADMIN's.
- Unticking takes the code away at once at the centre; the till's menu entry goes at its next
  snapshot pull.
- «Апп → Ажилтны аппын цэс» shows the same tick as the person's own «Засварын код» menu right; the
  two screens edit the same row.
