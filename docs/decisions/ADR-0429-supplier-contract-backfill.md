# ADR-0429 Prior supplier discounts by explicit confirmation

Status: Proposed, 2026-12-30. Amends ADR-0428 for previously costed receipts with no recorded agreement.

Saving still changes no historical balance. A finance administrator may preview the latest saved revision and confirm the entire displayed set. Select posted, costed receipts by supplier document date (effective date as fallback). Skip count variances, manual discounts, zero reductions and previously recorded calculations, including zero. A later change to an existing agreement cannot silently replace a recorded revision.

Confirmation serializes against terms edits and locks receipt headers in id order. It rechecks the revision and the preview fingerprint before posting in one transaction. It stores the current costing version and uses the existing receipt correction source with suffix :0 reserved for this adjustment (costings start at 1). Apply only the payable debit, discount income and input VAT reduction. Preserve stock, the original bill, the receipt group, the existing closed-month posting policy and the frozen revision for later price changes. The actor is recorded on the financial submission.

The supplier page folds receipt lines after all pages load and recomputes running balances from the opening. Other postings and explicit reversals remain visible. The discount label reflects the current calculation, like ADR-0424. Invoice and contract amounts are visible to financial readers, while rates, preview and confirmation stay admin-only.
