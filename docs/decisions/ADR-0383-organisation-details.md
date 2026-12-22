# ADR-0383 — The organisation's details are kept once, on the server

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-22 |
| Deciders | Owner, Claude (Claude Code session) |

## Context

Owner 2026-12-22: official papers and reports should take their header from one «байгууллагын үндсэн мэдээлэл»; typing it in again each time is a nuisance. `fin.companies` («Компани», ADR-0084) held only the legal name, the register number and the TIN; «Бичиг баримт» kept the address, the contacts and the signers in each browser; printed reports carried the name alone.

## Decision

- `company_profiles` (migration `0237_company_profiles`, owned by `fin-bridge`): one row per `bto.company_code` with address, phone, email, city, director's title and name, accountant's name; all nullable, trimmed, blank stored as null. The Finance Core stays unaware of it (ADR-0069).
- `GET /company` (every staff member) carries it as `profile`; `PUT /company/profile` (`finance.settings.manage`) replaces it whole, audited as `company_profiles`.
- The page «Компани» is called «Байгууллагын мэдээлэл», the owner's word, with a second card «Толгой, гарын үсэг».
- On the web `useOrganisation()` is the only source of a letterhead or a signer, and `CompanyHead` the header of a printed report. A new paper uses them and keeps no copy of its own.
- What a browser kept before (`tugeel.officeDocs.org.v1`) stands in, and fills the form, until the profile is first saved; it is never written again.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Columns on `fin.companies` | The core would hold a print concern no posting needs |
| Keys in `settings` | Dated rows, one value a day per key: a typo could not be corrected the same day |

## Consequences

**Positive.** One place to type, every computer prints the same.

**Negative.** The sales document, the till receipt and the warehouse papers keep their own layouts and print the name (and numbers) only.

## Related

ADR-0084, ADR-0069, docs/modules/fin-bridge.md.
