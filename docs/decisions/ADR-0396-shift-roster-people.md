# ADR-0396: Who stands on the shift roster is marked on the employee's card

| | |
|---|---|
| Status | Accepted (migration `0246_roster_people`, additive) |
| Date | 2026-12-25 |
| Decider | Owner, 2026-12-25: «Ажилтанд ээлжийн хуваарьтай ажилтан эсэхийг ажилтаны мэдээлэл toggle тохируулдаг байх. … энэ цэсэнд зөвхөн ээлжтэй ажилчид байна. Бүх ажилчид биш.» |
| Amends | ADR-0391 (the roster listed everybody the reader leads, and for HR the whole company) |

## Context

The roster (ADR-0391) listed every employee to HR and to the owner: drivers, keepers and the office stood between the sellers and cashiers whose shifts change, and most rows could never be filled. Neither the position nor the schedule says who works shifts: the hall's organiser has a schedule of their own, and a position may have both kinds.

## Decision

1. **A switch on the card**, «Ээлжийн хуваарьтай» (`hr_employees.on_roster`, off by default), says who works by the shift roster. `hr.attendance.manage` changes it: at once on the card, with the form when the card is edited, or when a new employee is registered. The change is audited like the rest of the card.
2. **The roster lists only those people**, for HR and for a leader alike; a leader still sees only their own. Shifts are typed and swapped only for people on it, on both sides of a swap (`ROSTER_NOT_MEMBER`).
3. **Taken off the roster**, a person follows the weekly schedule again: the shifts typed after today are cleared, with the audit saying which, because nobody could see or change them any more while attendance and the pay kept counting them. The days until today stay, and a week or month already over still shows whoever worked a typed shift in it, read only.
4. Bto does not guess: neither a position nor a division switches anybody on.

## Alternatives considered

| Alternative | Why not |
|---|---|
| The mark on the position | Most positions are of one kind, yet the owner asked for it per person, and an employee on fixed hours can share a position with shift workers. |
| Everybody whose card names no schedule of their own | The office and the warehouses follow the company's schedule without one. |
| Keeping the shifts to come when somebody is taken off | The pay would be cut by a roster nobody sees. |

## Consequences

Until HR switches people on, the roster is empty and says what to do. The staff app keeps its shape: «Миний ээлж» shows a person off the roster their weekly schedule, without swaps. Tests: `hr-roster.int-spec.ts`, the web's `employee-page.test.tsx` and `roster-page.test.tsx`.

## Related

ADR-0131, ADR-0144, ADR-0145, ADR-0391; `docs/modules/hr.md`.
