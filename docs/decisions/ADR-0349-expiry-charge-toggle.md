# ADR-0349 · Optional employee charges for expiry markdowns

| | |
|---|---|
| Status | Accepted for local testing |
| Date | 2026-12-12 |
| Scope | Expiry approvals, sold quantities, returns and payroll |

## Context

A manager needs to discount expiring goods even when the company absorbs the loss. A product may already have responsible staff configured. Each new approval needs its own decision, including a buy/get offer at the ordinary price.

## Decision

The web form opens with «Ажилтанд алдагдал тооцох» unchecked. The server freezes the choice on the immutable approval and records it in the approval audit. All existing publication permissions, warehouse scope, cost, quantity, price and concurrency checks still apply.

- With `chargeEmployees: false`, save an empty employee list and no payroll month. The item's staff settings remain available for other approvals.
- With `chargeEmployees: true`, require active employees and a payroll month. Split realized losses among those employees using the existing rules.
- Migration `0201_expiry_charge_toggle` adds a nullable boolean. Existing approvals and requests from older clients that omit the field keep the previous validation and payroll behavior. Only an explicit false opts out.

The private detail returns the choice to users with liability access. It returns null for legacy approvals and for users without that access. The till and order price offers carry no payroll information.

## Consequences

For every sale, including a synced POS sale, the loss remains the positive difference between frozen cost and actual revenue. An unchecked offer creates no employee shares or payroll entry. A return reverses the company loss in proportion to cumulative returned quantity, rounding each cumulative total to cents and taking the difference. The final return therefore reverses the original loss exactly. Charged returns continue to reverse each employee's original share. The sale and return database guards enforce these rules alongside the original quantity limits.
