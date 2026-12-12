# ADR-0344: «НӨАТ-ын баримт» has a right of its own, `finance.ebarimt.read`

|            |                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------- |
| Status     | Accepted |
| Date       | 2026-12-12                                                                                        |
| Deciders   | Owner (2026-12-12: «Ганбат ажилтан дээр https://app.puljika.site/finance/ebarimt-receipts харагддаг болго»), Claude |
| Amends     | ADR-0185 (the receipts' routes and screen were behind `finance.read` alone) |

## Context

The owner asked that Ганбат (position «Агуулахын ахлах», its only holder) open «Санхүү → НӨАТ-ын
баримт». The page, its print and its api routes were behind `finance.read`, which also opens every
other «Санхүү» page: payments, cash, customers' and suppliers' balances, the journal and the books.
A warehouse lead needs the receipts only.

## Decision

1. A new right `finance.ebarimt.read` («Зөвхөн НӨАТ-ын баримт харах, хэвлэх»): no role holds it until
   an admin ticks it on a position.
2. `GET /ebarimt/receipts`, `GET /ebarimt/receipts/attention`, `GET /ebarimt/receipts/:id` and
   `POST /ebarimt/receipts/:id/print` take `finance.read` **or** `finance.ebarimt.read`
   (`@Authenticated()` and a check in the controller, as facility's routes do). Resolving an
   unanswered receipt and its undo stay `finance.invoices.manage`; preparing one again stays the
   invoice's route.
3. The web's menu item and both pages (`/finance/ebarimt-receipts`, its `/:id/print`) open to either
   right. Nothing else of «Санхүү» opens with the new one.
4. No migration: the api syncs the catalog into `permissions` at boot.

## Consequences

A holder of only the new right sees every wholesale receipt (buyer, TIN, amounts) and prints it
with its lottery (ADR-0340), but no balance, payment or book. The receipt's link to its sale on the
page still asks for `finance.read` there.
