# ADR-0259: Delivery time, learned lead days, the truck of a delivery and the monthly purchase plan (smart ordering, phase 3)

|           |                                                                                         |
| --------- | --------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                                |
| Date      | 2026-11-30                                                                              |
| Deciders  | Owner (2026-11-30: phase 3, the delivery time, the truck with it, the plan), Claude      |
| Relates   | ADR-0257, ADR-0258 (the reorder window), ADR-0115, ADR-0118 (the order), ADR-0121, ADR-0122 (trucks and loads) |

## Context

ADR-0258 named phase 3: lead, cycle and safety days per supplier instead of three constants. The
owner answered on 2026-11-30: «Тухайн захиалгыг хэзээ хэдэн цагт хүргэхийг тэмдэглэж оруулдаг
байна. Захиалах давтамж оруулдаг байхгүй. Сарын нийт худалдан авалтын төлөвлөгөө оруулчихсан
байвал төлөвлөгөөний биелэлт харагддаг байх.» — the time each supplier of an order delivers, no
order-frequency input, and a monthly plan per supplier with its fulfilment («Нийлүүлэгч тус бүрд
сарын нийт дүн оруулсан байна. Оруулаагүй бол "Сарын төлөвлөгөө оруулаагүй" л харагддаг байна»).
He added: «Нийлүүлэгч хүргэх огноотой цуг, ямар машинд хуваарилж байгааг сонгодог байх. Ингэснээр
машины нийт даац болон төлөвлөгдсөн ачааны жин харагддаг байна.»

## Decision

1. **«Хүргэх огноо, цаг».** `purchase_order_suppliers.expected_delivery_at` (timestamptz, nullable).
   Set, changed or cleared by whoever may type that supplier's quantities (`editRight`: a manager,
   the orderer up to «Замд», a keeper of the products' home in «Бэлдэж»), until «Ирсэн», on an order
   not archived (409 `PO_NOT_EDITABLE`, `reason` the status or `ARCHIVED`; 403 otherwise).
   `PUT /purchase-orders/:id/suppliers/:supplierId/delivery {expectedAt | null}`. Audited as
   `DELIVERY purchase_order_suppliers` (ISO before → after); the history shows kind `DELIVERY` in
   Ulaanbaatar time; the order's `updated_at` moves (the yellow bar).
2. **«Хоцорсон».** The expected time has passed and the supplier is before «Ирсэн»
   (`isDeliveryLate`, `@tugeel/shared/procurement`). The order page shows it per supplier; the list
   shows the earliest open delivery (`nextDeliveryAt`) and `lateCount`; the reorder window's «Замд
   яваа» shows the earliest expected arrival of the goods on the way (`arrival`, order suppliers
   «Бэлдэж» … «Замд», orders not archived) with «Хоцорсон» when it has passed.
3. **The learned lead time.** Two more nullable columns, `sent_at` and `arrived_at`, stamped by
   the move into «Илгээсэн» and «Ирсэн» and cleared by the step back out of them; migration 0132
   fills them once from the audit rows of the moves before it (the last step into each, for rows
   still at or past it). A supplier's lead = the median of the elapsed days between the two over
   its last 5 completed deliveries (still at or past «Ирсэн», whatever the archive), rounded up, at
   least 1; without any, 5 (`SupplierLeadTimesService`). The status history in the audit log could
   have answered each time, but reading another module's log for every product of the window was
   too heavy; the stamps are this module's own.
4. **The reorder window.** Each product takes its main supplier's lead: «Дуусаж буй» below lead + 7
   days of cover (12 with the default), the suggestion's target lead + 15 + 7 days of sales (27 with
   the default). Cycle 15 and safety 7 stay constants (no order-frequency input). The row carries
   `lead {days, samples}`: «Хүргэх хоног: N» with «сүүлийн K хүргэлтээр» or «анхны утга». The
   page's `attentionDays` / `targetDays` keep the default numbers.
5. **«Машин» with the delivery.** On the order page's delivery dialog a manager (loads stay a
   manager's, ADR-0121) may choose an active truck; it works only through the existing loads: the
   truck's load on this order is made when missing, this supplier's quantities on the one other
   truck it rode on move to it (a supplier split over several trucks keeps its split), and whatever
   of its lines is off every truck is put on it (`PUT …/suppliers/:supplierId/truck {truckId}`,
   `OrderLoadsService.placeSupplier`, audited as `LOAD_ADD` / `LOAD_ASSIGN`). «Машингүй» changes no
   load. The picker reads `GET …/suppliers/:supplierId/truck-plan?truckId&date` (read right, kg only):
   «Даац», «Төлөвлөгдсөн» = Σ base quantity × product weight of every load line on that truck whose
   order supplier is expected that Ulaanbaatar day, across all orders, with this supplier as it would
   ride once chosen, «Энэ нийлүүлэгч», «Үлдэх»; red «Даац хэтэрсэн» when over; products without a
   weight count 0 and are named «Жингүй бараа: N». Each load of the order answers the same per
   delivery day of its suppliers (`loads[].days`), shown on the loads panel.
6. **«Худалдан авалтын төлөвлөгөө».** Table `purchase_plans` (supplier, month `YYYY-MM`) → amount
   `numeric(14,2)` ≥ 0 (the convention's money type), who and when; audited `CREATE` / `UPDATE` /
   `DELETE purchase_plans` (entity id `supplier:month`). Page `/procurement/plan` in the procurement
   menu, right `procurement.prices.read`; entering, changing (an empty box removes) and «Хуулах» (last
   month's plans where this month has none) take `procurement.orders.manage`. Rows: every ACTIVE
   supplier with a plan or a purchase in the month:
   - «Орлогод авсан»: its posted goods receipts dated in the month (delivery note's date, else the
     posting's), at the amount the receipts list shows (`ReceiptsService.list`);
   - «Захиалсан»: its order suppliers before «Нягтлан шалгаж» (to «Ирсэн», whose draft is not
     posted), orders not archived, counted in the Ulaanbaatar month of the expected delivery, else
     of the order date: each line's base quantity (the shipped one once typed from «Ачигдаж байна»)
     × the product's last purchase price per base unit — order lines carry no price of their own;
   - «Нийт» = received + ordered; «Биелэлт» received ÷ plan and total ÷ plan (%), a bar; a total row.
   `GET /procurement/plans?month&supplierId`, `PUT /procurement/plans/:month/suppliers/:supplierId
   {amount | null}`, `POST /procurement/plans/:month/copy-previous` (idempotent). The reorder window
   shows, for a price reader filtering one supplier, «Энэ сарын төлөвлөгөө: X ₮ · Биелэлт Y%» or
   «Сарын төлөвлөгөө оруулаагүй».
7. **Data.** Migration `0132_delivery_and_plans` only adds: the table, three nullable columns, a
   partial index on (supplier, arrived_at), and the one-time fill of the two stamps.

## Consequences

The window's status and suggestion follow each supplier's real deliveries as they happen; the
window reads every active product's main supplier once more and the lead of every supplier in one
statement. A delivery marked in minutes counts as one day. The plan's ordered amount is an estimate
at last prices. A day's truck weight is only as complete as the products' weights, which the screen
says. Not built: a guide article for the plan and the delivery time (`apps/web/src/features/guide`).
