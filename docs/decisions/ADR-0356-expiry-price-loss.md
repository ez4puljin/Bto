# ADR-0356: Expiry markdown loss from the system selling price, never cost

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-14 |
| Decider | Owner (2026-12-14, «барааны өртөг биш систем дээр үнэ болон касс дээр зарагдах үнийн зөрүү эсвэл урамшуулалын тоогоор урамшуулалын хийснээр гарах алдагдлын дүнгээр хариуцлага тооцдог байна. Өртөг огт ашиглахгүй болсон Зөвхөн систем дээрхи бараа нэгж үнээр бодно.») |
| Supersedes | ADR-0345 (the system cost) and, for new approvals, ADR-0245 #3/#7's acquisition-cost loss basis |

## Decision

1. **Loss = system price of the sold units − the amount actually charged**, tax included, never
   below zero. The system price is the approval context's ordinary price per base unit (the till or
   wholesale pipeline quote without the markdown). A price markdown loses the difference per unit;
   a buy/get offer loses its free units at the system price.
2. **Freezing.** Publication stores `loss_basis = 'PRICE'`, `receipt_line_id` NULL,
   `receipt_qty_base` = the budget and `accounting_amount` = round(system price × budget, 2): a
   FIXED-price approval's system price is frozen at publication. An ORDINARY-price approval (its
   paid units at the ordinary price) takes the ordinary price at sale (`baseUnitPrice` of the sale
   input), which is also what its paid units were charged, so its loss is exactly the free units.
   The allocation keeps `cost_amount` = that system price × sold quantity and `revenue_amount` =
   the gross amount charged; payroll shares, returns and rounding follow ADR-0245/ADR-0349.
3. **No cost anywhere on the page.** Commerce detail no longer returns `costBasis` /
   `systemUnitCost` (ADR-0345's `ReceiptsService.expirySystemCost` is removed), receipt evidence is
   not shown, the receipt line and costing version in the request are ignored. A record linked to
   a receipt before keeps only that line's quantity as an upper bound. A markdown card shows
   «Системийн үнэ» for PRICE approvals. The form previews «Бүгд зарагдвал алдагдал».
4. A context without an ordinary price refuses publication (`contextId/price`).
5. **Older approvals** (`loss_basis` NULL) keep their frozen cost basis for their remaining sales
   and returns: approvals are immutable. The guide tells the owner to stop and republish one to
   move it to the new rule.
6. Migration `0206_expiry_price_loss` (additive): the nullable column with its CHECK (PRICE ⇒ no
   receipt line), `expiry_markdown_guard` (a PRICE approval is checked like a source-less one,
   bounded by an old source's quantity) and `expiry_sale_allocation_guard` (PRICE: cost from the
   frozen price, or the sale's `baseUnitPrice` for ORDINARY; revenue = the sale's gross amount).

## Consequences

A loss is now the selling-price give-away, larger than the cost-based one: selling below the
system price always creates a loss, even above cost. Payroll deductions for checked approvals
grow accordingly.

## Related

ADR-0245, ADR-0338, ADR-0345, ADR-0349, `docs/modules/expiry.md`.
