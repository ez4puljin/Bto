# ADR-0311: The office types a store's «Bto300» password directly; the one-time code stays only as a fallback route

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-09 |
| Deciders | Owner (2026-12-09 «bto300 дээр Нэг удаагийн код үүсгэхгүй шууд password reset хийх боломжтой болго. Анхны нууц үгийг оруулдаг. Дараа нь шууд reset хийдэг байх.»), Claude (a project thread) |
| Amends | ADR-0079 #3 (the office reads out a one-time code; the store sets its own password) |

## Context

Under ADR-0079 #3 the office linked a store's phone, pressed «Код үүсгэх» and read a 30-minute code to the store, which typed the code and a new password into the app; a forgotten password went the same way. The owner finds the code step slow and wants the office to give the password itself, as HR already does for staff (ADR-0145).

## Decision

1. `POST /customers/:id/app-account/password { password }` (`partners.customer_app.manage`, 200, `Cache-Control: no-store`, never `@Idempotent`, so the password is never stored for a replay): the office sets the store's password, the first one after linking the phone or a new one when it was forgotten. Same policy as the store's own (`checkPassword`: 8–128 characters, not the sign-in phone) → `PASSWORD_TOO_WEAK` (422); a closed account → `ACCOUNT_DISABLED`; an inactive customer → `CUSTOMER_INACTIVE`.
2. Setting it clears the failed count and the lock, revokes a live code and ends every session of the store (`PASSWORD_CHANGED`). Audit `PASSWORD_SET_BY_OFFICE` on `customer_users` with `{ reset, sessionsEnded }` and the staff actor; the password is never stored in clear or logged. The customer's «Өөрчлөлтийн түүх» shows it.
3. The «Апп» card offers «Нууц үг тохируулах» (no password yet) or «Нууц үг солих» instead of «Код үүсгэх»; linking or changing the phone opens the password dialog at once. The field is shown in clear so it can be read out.
4. The store is not forced to change the office's password at first sign-in (owner: keep it simple); it can change it in the app («Нууц үг солих» with the current one) as before.
5. The one-time code is kept underneath as a fallback: `POST …/code` and the app's «Анх удаа эсвэл нууц үгээ мартсан» still work, but no screen issues a code any more. No migration.

## Consequences

- The office knows each store's password until the store changes it; a store that wants its own sets it in the app.
- The code route, the table `customer_password_codes` and the app's redeem screen can be dropped later in a separate change if nobody uses them.

## Related

ADR-0079, ADR-0145, ADR-0303, docs/modules/partners.md §4, docs/modules/identity.md.
