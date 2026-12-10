# ADR-0321: A category with subcategories holds no products

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-10 |
| Decider | Owner (2026-12-10: «Барааны том ангилал сонгогдсон бараануудыг засья. Жишээ нь шингэн бүтээгдэхүүн гэдэг нь том бүлэг ба зөвхөн дэд бүлгүүдэд нь бараа ангилал авах боломжтой байх ёстой.») |

## Context

The category tree let a product take any category. On 2026-12-10 the real system had 44 products filed directly on seven top groups («Амттан», «Цай Кофе», «Шингэн Бүтээгдэхүүн» …), beside the thousands in their subgroups: lists, reports and the apps' category pages showed them under no subgroup. They came from the pickers, which offered every category, and from the Erkhet sync, which matched Erkhet's group name with the top group of the same name.

## Decision

1. **A category that has subcategories holds no products.** A new product, a changed category (the product form, the ticked rows' «Ангилал солих», the registration on the web and in the staff app, the Excel import) takes a category without subcategories; otherwise 422 `categoryId` / `leaf` (the import: `NOT_ALLOWED` on the row's category). A product keeps the category it already has: an old product on a group is still edited, until it is moved.
2. **A category that holds products takes no subcategory.** Creating a category under it, or moving one under it, is refused with 422 `parentId` / `holdsProducts`: its products are moved out first.
3. **What no person chose goes to the group's «Ангилаагүй», or nowhere.** Where a category comes from a name or a model (the Erkhet full sync and its details, the erxes product facts, the AI registration proposal), a group stands for its one subcategory named «Ангилаагүй» when that has no subcategories (`productCategoryOf`, `@tugeel/shared/catalog`); without one the row is left for a person. The AI proposal is given only the categories a product may take.
4. The pickers show the groups, to keep the tree readable, but they cannot be chosen; the staff app lists only what can be chosen.
5. No database constraint: the rule is the services'. The 44 products are moved by hand after the owner agrees to the list; reports keep reading a product on a group as the group's own (`own`), for what is not yet moved.

## Consequences

Code ranges are unchanged: a subcategory without a range still uses its nearest ancestor's (ADR-0044 #1), so a product in «Ангилаагүй» is numbered from the group's block. Splitting a category that holds products into subgroups takes two steps (move the products, then add the subgroups). No schema change. The staff app's shorter list arrives with its next APK; until then the server refuses a group.

## Related

ADR-0044, ADR-0051, ADR-0098, ADR-0223, ADR-0277, ADR-0291, `docs/modules/catalog.md`.
