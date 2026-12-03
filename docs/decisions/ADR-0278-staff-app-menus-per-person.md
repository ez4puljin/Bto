# ADR-0278: A person may get staff-app menus on top of their position

|           |                                                                                       |
| --------- | ------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                              |
| Date      | 2026-12-03                                                                            |
| Deciders  | Owner (2026-12-03: «… албан тушаалаар нь ямар Ажилтны апп цэсүүд харагдуулахыг тохируулдаг. Web дээрх Апп тохиргоо дотор зарим ажилтан дээр Албан тушаал цэс + Нэмэлтээр өөр цэс нэмэх боломжтой. Хэнд ямар цэс харагдаж байгааг хянах тохируулах боломжтой болго»), Claude |
| Relates   | ADR-0275 (positions own access; amended), ADR-0174 (the staff app's «Цэс»), ADR-0027 (permissions) |

## Context

The staff app draws its «Цэс» from the person's rights (`apps/mobile/src/staff/menu.ts`), and since ADR-0275 rights come only from the position: giving one person one more menu meant a new position for them. The owner wants, on the web's «Апп» settings, to see who sees which staff-app menu and to add menus to one person on top of their position's.

## Decision

1. `@tugeel/shared/auth` `STAFF_APP_MENU_RIGHTS` names each right that opens a staff-app menu and the menus it opens (`sales.orders.rep` → ХТ захиалга, Айлчлал, …; `sales.orders.pick` → Бэлтгэл; …); `STAFF_APP_COMMON_MENUS` are everyone's. The phone's `menu.ts` and this list must say the same: a new right-bound menu is added to both.
2. Table `user_extra_permissions` (migration `0148_user_extra_permissions`; user, permission, who, when; PK user + permission, cascades with the user and the permission) holds a person's own rights. Only the rights of `STAFF_APP_MENU_PERMISSIONS` may be written there; never ADMIN, `identity.*`, finance or any other right.
3. The guard's access query (`AccessService.resolve`) and the holder queries (`PermissionHoldersService.activeHolders`, `UserNamesService.holdersInWarehouse`, `holdersOf`) read these rights with the roles' rights, so the next request and the next opening of the app see them; nothing else changes (finance rights per company stay the roles').
4. «Апп → Ажилтны аппын цэс» (`/app/staff-menus`, `GET /staff-app-menus`, `PUT /staff-app-menus/:userId { permissions }`) lists every active person with their menus, grey from the position and blue «+» added to them, filters by name and by menu, and opens a person to tick their own menu rights. Reading and writing need `identity.users.manage` (ADMIN only, never delegable); nobody changes their own (`SELF_EDIT_FORBIDDEN`); a disabled account is refused; each change is audited on `users` (`extraPermissions` before and after).
5. A menu the position gives cannot be taken away from one person here: the position is changed instead. This amends ADR-0275's consequence («granting a right to one person means moving them to a position»): for the staff app's menu rights, a person may hold them on their own.

## Consequences

A right added for a menu is the whole right: the web pages behind the same right open for that person too (a picker's right also shows the web's picking). No new APK is needed: the phone already draws its menu from the rights `GET /auth/me` returns.
