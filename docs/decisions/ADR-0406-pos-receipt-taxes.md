# ADR-0406 — POS city tax and replacement receipts

Status: Accepted, 2026-12-26 (owner: «системд гарга»)

## Context

A cashier can return goods after their tax settings have changed. Shift closing,
credit invoices and replacement receipts need the same amounts as the sale.
ADR-0010 defines the inclusive price split. ADR-0017 defines the window for
reporting an original B2B receipt in the preceding month.

## Decision

Send the applicable city rate in the product snapshot. Check the two taxes on
each sale line at the centre. Migration 0253 adds a rate and amount snapshot
keyed by the POS sale line for city-taxed items only. It leaves existing sales
and company settings unchanged. A missing historical snapshot means zero city
tax. The snapshot follows its line when an authorized deletion removes the line.

Returns use the original rates. For city-taxed lines, subtract the split of
previously refunded money from the split of the cumulative refund to allocate
rounding across partial returns. Post city tax to CITY_TAX_PAYABLE, excluding
sales and returns already posted through invoices or credit notes from the
shift journal. Office exchanges use the original rates on returned goods and
current rates on new goods.

An original unissued B2B sale may be retried for the preceding month on days
1 through 7 in Ulaanbaatar after a supervisor checks its status. A partial
refund references the issued receipt by inactiveId and omits backdating.
Full refunds retain cancellation. Unknown outcomes require reconciliation.

A citizen's receipt paid by one terminal charge carries the terminal number,
the RRN and the masked card number in payments[].data (architecture §5.5). A
raw card number is never sent. The details are optional: when PosAPI refuses
the receipt, the till sends it once more without them, so a card buyer is
never left without a receipt.

## Rollout

Apply the central migration before upgrading till software. Refresh snapshots
before selling city-taxed products. A mismatch needs a sync review. The change
does not set a company tax rate or change product eligibility. Validate each
installed terminal and printer separately before enabling the corresponding
features at a store.
