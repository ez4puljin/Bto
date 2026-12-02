# ADR-0275: A position is a person's access; roles stay underneath as its permission set

|           |                                                                                       |
| --------- | ------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                              |
| Date      | 2026-12-02                                                                            |
| Deciders  | Owner (2026-12-02: «Дүр болон албан тушаал хооронд нь нэгтгэ. Алба хэлтэс бол чөлөөт байж болно. Тэгэхээр албан тушаалаар эрх өгдөг болно»; «Кассчин гэсэн дүртэй хүнийг Update дараа албан тушаал нь Кассчин байна»), Claude |
| Relates   | ADR-0243 (positions grant roles), ADR-0027 (roles and permissions), ADR-0084 (company roles) |

## Context

ADR-0243 let a position name several roles, while roles were still edited on their own page and on a person's card. Staff and the owner saw two words, «Дүр» and «Албан тушаал», for one thing: what a person may do. The owner asked for one concept, given by position; the department stays free text.

## Decision

1. Every position owns exactly one role, its own permission set (`hr_positions.role_id`, NOT NULL, UNIQUE, restrictive FK). The role carries the position's name; a system role may now carry a name, so the code defaults of a system role keep flowing to the position built on it (ADR-0027's permission engine, guards and company mirrors are unchanged).
2. A position may also grant ADMIN («Админ эрх»): `hr_position_roles` holds the own role plus ADMIN when ticked. The position «Админ» owns ADMIN itself and its rights cannot be edited.
3. The roles page and editing roles on a person's card are gone (`/roles` opens «Хүний нөөц → Албан тушаал»). Only ADMIN ticks a position's rights; an ADMIN cannot change their own position's rights. A position may start without a salary; its first rate starts the current month.
4. Migration `0144_positions_own_access` keeps every person's effective rights identical: each existing position gets its own role (the union of the roles it named); each person with roles but no position gets the position of exactly those roles (one role: the position named by it, Кассчин → «Кассчин»; several: one position named by the card's text, else by the roles' names); each role still without a position gets one by its name unless the name is taken. A position named as a system role (or «Камер хянагч», mapped to CCTV_OPERATOR; the sellers' «Худалдагч» is SELLER, ADR-0273) is built on that role, its code defaults added, the rights of the roles it named ticked on it as overrides. A person's `hr_employees.position` text becomes the position's name; the old text and roles are written to the audit log. One exception, by the owner's cards of 2026-12-02 («Админ эрхийг хас»; «Пүлжин админ бусад хүний admin эрх хас», their sign-in being `admin`): only the sign-in `admin` keeps ADMIN, and only while it is an active ADMIN, so Bto can never be left without one. Everyone else who held ADMIN keeps their other rights («Заалны зохион байгуулагч» and «Камер хянагч» stop granting ADMIN); one who held ADMIN alone gets a position without rights, named as their card said, for the owner to fill.
5. At boot every new system role a release adds gets a position named by its label, unless that name is taken (`syncSystemRolePositions`).
6. No screen says «Дүр» any more; people see «Албан тушаал».

## Consequences

Granting a right to one person means moving them to a position that has it, or making a new position. A position shared by several people changes all of them at once, which is what the owner asked for.
