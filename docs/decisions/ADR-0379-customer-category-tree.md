# ADR-0379: Customer categories are a tree; reports take several customer groups

| | |
|---|---|
| Status | Accepted (amends ADR-0107, ADR-0133) |
| Date | 2026-12-21 |
| Deciders | Owner («Харилцагчдын ангилал дээр дэд ангилалтай болгох. Жишээ нь Мөрөн зүүн бүс, Мөрөн баруун бүс гэсэн ангиллыг шууд Мөрөн сум гэдэг ангилалд харьяалагддаг болгох … тайлан авах нөхцөлд олон ангилал сонгож тайлан авах боломжтой болго»), Claude (Claude Code session) |

## Context

Customer categories were a flat list (ADR-0107), the Erkhet groups at the migration. The owner
wants zones such as «Мөрөн зүүн бүс» and «Мөрөн баруун бүс» to belong to «Мөрөн сум», and the
report prompts that take a customer group («Барааны борлуулалт», «Авлага өглөгийн тайлан») to take
several at once. Supplier categories are already a tree (ADR-0161); this follows them.

## Decision

1. **`customer_categories.parent_id`** (migration `0233_customer_category_tree`, additive): NULL at
   the top, any depth, index `customer_categories_parent_idx`. The name stays unique over the whole
   list (`customer_categories_name_key_key`), unlike suppliers' categories: the customer import and
   the Erkhet sync find a category by its name.
2. **No circles; a parent retires last.** `CustomerCategoriesService.update` locks the table, refuses
   a move below itself (422 `parentId` `circle`), refuses to retire a category with an active child
   (409 `CUSTOMER_CATEGORY_HAS_CHILDREN`), and a category is made, moved or brought back only under
   an active parent (409 `CUSTOMER_CATEGORY_INACTIVE`).
3. **A category means itself and everything below it** wherever customers are filtered by it: the
   customer list (`GET /customers?categoryId`), `CustomersService.idsInCategories`, the reports.
   A customer may sit in a parent category directly; nothing forces the lowest level.
4. **Reads.** `GET /customer-categories` returns the tree in order with `parentId`, `path`
   («Мөрөн сум / Мөрөн зүүн бүс»), `depth` and `customerCount` (it and below). The report options
   carry `parent_id` for customer groups.
5. **Reports take several groups.** `ProductSalesQuery.customerCategoryIds` and
   `LedgerReportQuery.customerCategoryIds` (each with its groups below), beside the old single
   `customerCategoryId`, which older links still send. The prompts and the product sales bar pick
   many (the URL repeats `cc`).
6. **Screens.** «Харилцагчийн ангилал» shows the tree indented with a customer count and «Дэд ангилал
   нэмэх»; the form has «Дээд ангилал». The customer list filter, form and detail show the path.

Not built, because not asked for: segment conditions by category tree, the assistant's view of the
tree, moving many customers at once.

## Consequences

- Existing categories stay at the top; the office arranges them on the screen.
- `CustomersService.idsInCategory(id)` is replaced by `idsInCategories(ids)`.

## Related

ADR-0107, ADR-0133, ADR-0161.
