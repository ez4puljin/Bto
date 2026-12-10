# ADR-0304: A camera operator's check of a till correction says what was found and what happened

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-08 |
| Deciders | Owner (2026-12-08 «Камер хянагч касс засварыг шалгасан дарахад Асуудал илэрсэн, илрээгүй буюу асуудалгүй гэсэн сонголттой байх ба алийг ч сонгосон үйл явдлыг цөөн үгээр бичиж оруулаад илгээх дардаг байх»), Claude (a project thread) |
| Amends | ADR-0270 (the camera operator's check) |

## Context

ADR-0270 lets a camera operator mark each till void checked against the cameras with one press of «Шалгасан». The owner wants the check to say what the operator found and to carry their words, so a check is never a blind tick.

## Decision

1. `pos_void_reviews` gains `outcome` (`ISSUE` «Асуудал илэрсэн» | `OK` «Асуудалгүй», `VOID_REVIEW_OUTCOMES` in `@tugeel/shared/pos`) and `note` (a few words, at most 500 characters). Both are null only on the checks made before this decision; a CHECK keeps them null together. Migration `0165_pos_void_review_outcome`, additive only (ADR-0298).
2. `POST /api/v1/pos/void-reviews/{id}` now takes a body `{ outcome, note }`; both are required and the note may not be blank (422 `VALIDATION_FAILED`). A void already checked keeps its first operator, outcome and note (unchanged from ADR-0270). The audit row carries the outcome and the note.
3. In the staff app «Касс засвар», «Шалгасан» opens a sheet: the two choices, the note, and «Илгээх» (disabled until both are given). A checked card shows the outcome and the note. The web's «Супермаркет → Хасалт» panel shows them as «Камерын дүн» and «Камерчны тэмдэглэл».

## Consequences

- An older staff APK that sends no body gets a validation error on «Шалгасан» until it is updated; the published APK carries a higher version (ADR-0229). The browser copy (`/m/`, ADR-0301) updates with the deploy.
- Nothing yet reports or alerts on `ISSUE` checks; a list or notice for them is a later change if the owner asks.

## Related

ADR-0270, ADR-0298, `docs/modules/pos.md`.
