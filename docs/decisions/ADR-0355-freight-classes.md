# ADR-0355: Products carry a freight class with a transport cost per tonne

| | |
|---|---|
| Status | Accepted |
| Date | 2026-12-14 |
| Deciders | Owner (2026-12-14 «Барааны болгонд ачааны ангилал сонгодог байх … Ачааны ангилал үүсгэхдээ тус бүрт тээврийн зардал тонн болгонд хэдэн төгрөг байхыг тохируулдаг байна … жагсаалтнаас check хийж байгаад ачааны ангилал сонгож болно»), Claude |
| Related | ADR-0051 (bulk changes of ticked products), ADR-0049 #6 (the product export) |

## Decision

1. A catalog table `freight_classes` (migration 0204, additive): name (unique by `name_key`), `cost_per_tonne NUMERIC(14,2) ≥ 0` (MNT for one tonne, 0 = not set yet), `position` (the owner's order). The migration seeds the owner's six: Хүнд, Хөнгөн, Цул, «Чипс, Сумо», Бэлэн хоол, Грийн, with the cost 0 for the owner to fill in.
2. `products.freight_class_id` (nullable FK): one class per product. NULL is allowed: an existing product without a class is not blocked from anything; «Дутуу мэдээлэл → Ачааны ангилалгүй» (`missing=FREIGHT_CLASS`) lists them so they are filled in.
3. Set by `catalog.products.manage`: «Бараа → Ачааны ангилал» (`/catalog/freight-classes`, `GET/POST/PATCH/DELETE /freight-classes`; a class products carry is not deleted), the product card's form, and «Засах → Ачааны ангилал солих» on the ticked products of the list (`POST /products/bulk/freight-class`, one audit row per changed product, like the category). The list and its Excel export have a «Ачааны ангилал» column.
4. **What the cost per tonne feeds is not decided**: nothing in costs, prices, orders or reports reads it yet. The owner is asked; the per-tonne figure needs the product's weight (`products.weight_kg`, kg per base unit), which already exists.
