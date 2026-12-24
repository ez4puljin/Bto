# ADR-0398: a colleague's phone registers a person without one, with a photo HR confirms

| | |
|---|---|
| Status | Accepted (migration `0247_photo_punches`, additive) |
| Date | 2026-12-25 |
| Decider | Owner, 2026-12-25: «Ажилтны апп ирц дэээр өөр хүний ирц бүртгэх … ажилтнаа сонгоход front camera асаж тухайн хүн ирсэн дарахад тухайн хүний ирц зурагны хамт … Web дээрээ хүний нөөц ирц эрхтэй хүн зураг харж тухайн хүн мөн байвал баталгаажуулдаг»; the points under «Claude's choice» are not the owner's words |
| Amends | ADR-0131 (a punch was the person's own, HR's correction or an approved request) |

## Context

Attendance is pressed on the person's own phone. Some employees have none, so their days had to be typed by HR.

## Decision

1. **«Ирц → Өөр хүний ирц бүртгэх»** in the staff app: pick the employee, the front camera opens, and «Ирсэн» (or «Явсан» while they are in) takes the photo and registers the punch in one press. Source `COLLEAGUE`, `created_by` = whose phone it was, `photo_file_id` required.
2. **HR looks at the photo** on the web, «Хүний нөөц → Ирц → Зурагтай ирц» (`/hr/attendance/photos`), beside the photo on the employee's card: «Мөн байна» writes `reviewed_at` / `reviewed_by`, «Өөр хүн» strikes the punch out with a reason. `hr.attendance.view` reads, `hr.attendance.manage` decides. What waits is counted on the home page's «Анхаарах».
3. **Any staff member may register a colleague**, never themselves (Claude's choice): the photo and HR's look are the control, and the record says whose phone it was.
4. **It counts at once** (Claude's choice). Lateness, hours, KPI and pay read it like any punch, so a slow review cuts nobody's pay. A rejection removes it from all of them; a confirmed one may still be rejected, a rejected one is not brought back: HR types the time in «Ирцийн бүртгэл».
5. **The phone stands at the person's work site** (Claude's choice): the same radius and accuracy as their own punch, measured against that person's sites. It needs the server; nothing waits on the phone.
6. **The server dates it** and stamps the date, the time, the kind, the person and the registering colleague onto the photo (`stampedPhoto`, 1024 px). The upload itself is dropped.

## Alternatives considered

| Alternative | Why not |
|---|---|
| A shared kiosk with a PIN per person | A PIN is told to a friend; a photo is not. The owner chose the photo. |
| Counting only after the confirmation | A day HR did not reach would be an absence on the payroll. |
| Face recognition | Biometric data and a model to run for a check a person makes in a second. |

## Consequences

The photos stay with the punches: about 100 KB each. The `app` role may update only the review and the strike-out columns, so a photo is never swapped. A rejected «Ирсэн» leaves that day's «Явсан» without its pair, as any strike-out does; HR puts the day right by hand. The staff app needs a new version. Tests: `hr-photo-punches.int-spec.ts`, `hr-pages.test.tsx`, `hr.test.ts`.

## Related

ADR-0131, ADR-0144, ADR-0271, ADR-0366; `docs/modules/hr.md`, `docs/modules/mobile.md` §1d.
