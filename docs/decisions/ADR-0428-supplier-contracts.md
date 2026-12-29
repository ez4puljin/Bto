# ADR-0428 Supplier contract discounts at receipt costing

Status: Accepted, 2026-12-29

## Context

Supplier agreements may set different rates for household goods, food and individual products. Receiving staff handle the invoice and must retain the existing manual invoice discount workflow without receiving the negotiated terms.

## Decision

Only an administrator with finance read access may read or save the per-supplier rules. Revisions are append-only. The last saved revision must match on save. No contract rates or calculated amounts appear on receipt DTOs. Authorized financial readers can see discount amounts and may infer rates. This is an intentional limit of confidentiality.

First costing chooses the active agreement on the supplier document date. Product rate (including zero) takes priority over assigned group, then supplier default. A manual discount anywhere on the receipt suppresses the automatic discount for the entire receipt. A count difference (313011) is excluded. A new contract never reprices an already costed receipt. Later costing versions retain the original eligibility and revision, including when a manual discount is removed. A date correction moves the reported bill date and preserves the agreement chosen at first costing (ADR-0419).

## Consequences

The finance service stores per-version line reductions, document amounts and input VAT differences in the same transaction as the bill. ADR-0236 posting applies: inventory cost stays gross of the discount, the payable is reduced by the full discount and discount income excludes input VAT. Re-costing posts the difference, re-posting uses the saved version, and deleting a bill removes its calculation with the financial purge. The reporting view exposes line amounts without rules. The supplier and profit reports use these amounts with the existing receipt discount calculations.
