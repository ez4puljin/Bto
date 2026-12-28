# ADR-0427: «Агуулахын борлуулалтын биелэлт» compares the wholesale with the same days before

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-28 |
| Decider | Owner (2026-12-28 «…/pos/progress шиг агуулах цэсэнд агуулахын борлуулалтын биелэлт цэс нэм. Агуулах агуулахаар төрөл бүрээр өссөн, бууралттай нийлүүлэгч гэх мэт удирдлагын түвшинд хяналт хийх зориулалттай. Нийлүүлэгчээс тайлан руу үсэрдэг байх. тэнд ХТ нарын борлуулалт бас харагддаг байхаар хий. Топ харилцагч жагсаалт гэх мэт»); #1–#5 are Claude's defaults |
| Migration | none |

## Context

«Борлуулалтын биелэлт» (ADR-0394) holds the halls' tills against approved plans. The warehouses have
no plan, and Bto's wholesale began on 2026-12-07, so there is no year or even month to hold them
against yet.

## Decision

1. **Fulfilment is against the same days before**: today and seven days against a week earlier (the
   weekdays match), a month against the same days of the month before. The running day counts up to
   the same hour on both sides. Days before Bto's first wholesale invoice are never compared as
   zeros: the comparison starts where both sides have sales, or is left out and the page says since
   when Bto has them. A plan per warehouse is a later decision of the owner.
2. The amount is the one on the invoice, VAT inside, credit notes taken off: the lines of the
   supplier's sales paper (`WHOLESALE_LINES`), now shared by both. Till sales stay out. No cost and
   no profit.
3. A sale belongs to the warehouse of its line, to the product's main supplier and to whoever took
   the order; the customers' app is a row of its own among the reps.
4. A row opens the report behind it at `/inventory/sales-progress/report`: one supplier, rep,
   customer or category with its products, narrowed further by the next row, and from there the
   documents in «Борлуулалт /Бараагаар/» (net of VAT there, which the button says).
5. The right is `reports.view`, as for every other report of the sales.

## Consequences

`GET /reports/warehouse-progress` runs on the reports' replica behind their gate. The month has no
comparison until January 7, 2027.
