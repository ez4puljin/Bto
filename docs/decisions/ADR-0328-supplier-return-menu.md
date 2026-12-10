# ADR-0328: «Нийлүүлэгчийн буцаалт» — a supplier return filled by several people from their own locations

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-10 |
| Decider | Owner (2026-12-10: «Худалдагч нарт нийлүүлэгчийн буцаалт цэс байгаа юу? байхгүй бол үүсгэ … Цэсний тохиргоо дотор байршил тохируулдаг байна … Буцаалт бүртгэж байна төлөвтэй байхад Агуулахын нярав өөрийн утсаар … бараа нэмэхэд тухайн бараа нь тохируулсан байршлаас тоо хийгдсэн байна … Нягтлан болон Заалын зохион байгуулагч … тоо ш, нэгж үнэ өөрчлөх боломжтой ба шууд батлахад нийлүүлэгч өглөг буурч, барааны үлдэгдэл хасагддаг байна. Батласан буцаалтаа хэвлэх … Web дээр агуулах цэс дээр тухайн цэс харагддаг байна») |
| Builds on | ADR-0305 (return price from the last receipt, payable falls by it), ADR-0327 (an issue posted at once), ADR-0117, ADR-0081 |

## Context

Supplier returns were made only by the accountant on the web through «Агуулах → Зарлага». Sellers in the halls and warehouse keepers hold the goods; the owner wants them to record the return themselves, on their phones, each taking the goods off their own location, and the accountant or the floor organiser to check the quantities and prices and approve it.

## Decision

1. **One posting path.** A supplier return is a goods issue of the seeded type `SUPPLIER_RETURN` to a supplier; the menu is a view and a set of routes over it (`/supplier-returns`, `SupplierReturnsService`). The issue's DRAFT reads «Буцаалт бүртгэж байна»; the approval is ADR-0327's direct posting; the books are ADR-0305's (the payable, account 310101 on live, falls by the return prices, VAT inside; the difference against the average cost goes to the cost of sales). The return still shows in «Зарлага».
2. **Each person's location** (`supplier_return_locations`, one row per user, migration `0183_supplier_return_menu`, additive): chosen in the menu's «Тохиргоо» among the active warehouses and stores of the person's write scope. A return cannot be made and a line cannot be added without one (`SUPPLIER_RETURN_NO_LOCATION`).
3. **Lines from several people.** While a return is a DRAFT anyone with the right opens it and adds lines; each line leaves from its maker's location and carries who entered it (`goods_issue_lines.created_by`, additive; every issue line records it from now on) and when. The same product may appear on several lines. The unit price starts from the supplier's last receipt price of the chosen unit (`GET /supplier-returns/:id/price`) and is shown with the line's amount before «Нэмэх»; the menu shows return prices to everyone who may enter lines.
4. **Rights.** `inventory.supplier_returns.enter` (SELLER, WAREHOUSE, POS_CASHIER, POS_SUPERVISOR, FLOOR_ORGANIZER, ACCOUNTANT by default): open the menu, make a return, add lines, change the quantity of or remove one's own line, change the text of one's own return, cancel one's own return while nobody else added to it. `inventory.supplier_returns.approve` (ACCOUNTANT, FLOOR_ORGANIZER): change any line's quantity and unit price, remove any line, approve and cancel. The approval posts every location's part although a location may lie outside the approver's write scope (each line's maker held that location).
5. **Print.** An approved return prints (`/inventory/supplier-returns/:id/print`): number, created and approved dates, supplier, counter account, the transaction's text, every line with its location and maker, the total, and «Хүлээлгэн өгсөн» / «Хүлээн авсан» with a signature and a date line each.
6. **Where.** Web «Агуулах → Нийлүүлэгчийн буцаалт»; staff app «Цэс → Нийлүүлэгчийн буцаалт» (Android needs a new APK; iPhones get it with the web at `/m/`).

## Consequences

Goods leave each location only at the approval. A position that is not built on one of the system roles above gets the rights by an admin's tick on «Хүний нөөц → Албан тушаал».

## Related

ADR-0305, ADR-0327, ADR-0117, ADR-0081, ADR-0275, `docs/modules/inventory.md`.
