# ADR-0369: A count's difference borne by several employees by percent, from one month's pay, with the accounts chosen by the system

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-16 |
| Decider | Owner (2026-12-16: «Тооллогоны гүйлгээ хийхдээ олон ажилтан нэмж тус бүрт хэдэн хувь бодохыг гараар оруулахад (нийт 100%) Нийт илүү эсвэл дутагдлын дүнгээр хувиар хувааж сонгосон сарын цалин дээр тооцдог байхаар хий. Данс болон харилцагч төрөл өөрөө мэд.»); the choices marked *Claude's choice* were made by Claude and told to the owner |
| Amends | ADR-0176 #6–#8 (the approval's account and party), ADR-0359 #7 (count shortages to payroll) |

## Context

«Гүйлгээ хийх» on a product count asks the approver for an account and a party type for the surplus and for the shortage, and ADR-0359 #7 takes a shortage charged to *one* employee from a month's pay. In the store several people answer for a hall together. The owner wants to add several employees, type each one's percent (100 in all), split the total difference by those percents onto the chosen month's pay, and not choose accounts or party types at all.

## Decision

1. **«Зөрүүг хэн хариуцах вэ?»** in the approval dialog: «Ажилтнууд хувиар хуваана» (the default) or «Данс, харилцагч сонгоно» (ADR-0176's dialog unchanged). The first lists employees (1–50, each once) with a percent each (0.01–100, two decimals; together exactly 100), «Тэнцүү хуваах», and «Суутгах сар».
2. **What is split: the shortage less the surplus, at the selling price, never below zero** (*Claude's choice*). Both sides are valued like ADR-0176 #8 (the warehouse selling price of the approval day, whole tögrög per product; an unpriced product refuses the approval with `PRICE_MISSING`, and the dialog lists them beforehand). A net surplus is paid to nobody and taken from nobody: rewarding a surplus would reward goods received without a document. `GET /stock-counts/:id/share-preview?uncounted=` shows the three amounts before approval.
3. **Whole tögrög that add up exactly.** Each employee gets the floor of their share and the tögrög left go one each to the largest remainders, the earlier row first on a tie (`splitByPercent`, `@tugeel/shared/inventory`, used by the dialog's preview and the api alike).
4. **Accounts and party chosen by the system** (*Claude's choice*). Every line without its own settlement books with no account and no party: the shortage to `STOCK_LOSS`, the surplus to `STOCK_GAIN` (ADR-0097), at cost, as a count always did; no receivable (`DAMAGE_CHARGE`) is made. The employees' part is a payroll deduction only (ADR-0359 #7: one shortage is recorded in exactly one place), so the books are not booked twice. A line given its own account or party in the sheet keeps it and stays out of the split.
5. **Payroll.** One `STOCK_COUNT` source `count:<id>:shares` for the month with one allocation per employee whose amount is above zero; it shows in «Цалин» under the count shortages, is capped and carried over like any other (ADR-0359 #8), and its reference is the count's number.
6. **Kept on the count.** `stock_count_shares` (employee, name, percent, amount) and `stocktakes.share_month`, `share_shortage`, `share_surplus` (migration `0223_stock_count_shares`, additive). The approved count shows «Ажилтнуудын суутгал» with the split. The shares are written once at approval; changing them later is not built.

## Consequences

- The approver no longer has to know the chart: the common case is a list of people and percents.
- The shortage stays an expense in the books while the employees' deductions lower their pay; payroll is not yet booked by Bto, so the accountant books the deduction when the payroll is entered.
- A net surplus leaves no trace in pay; if the owner wants surpluses paid out, a later decision adds them as a bonus.
