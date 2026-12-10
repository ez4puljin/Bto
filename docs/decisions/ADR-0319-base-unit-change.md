# ADR-0319: The base unit of a product may take another unit of measure

|           |                                                                                       |
| --------- | ------------------------------------------------------------------------------------- |
| Status    | Accepted                                                                              |
| Date      | 2026-12-10                                                                            |
| Deciders  | Owner (2026-12-10: «Хэмших нэгж ш гээд буруу сонгосон бол яаж солих боломжтой болго»; on the decision card: «Гүйлгээтэйд ч админ солино») |
| Relates   | ADR-0008 (units and factors; #4 amended: the base unit's unit of measure is no longer fixed forever), ADR-0044 (registration), ADR-0291 (185 base-unit differences with Erkhet left for a person) |

## Context

A product's base unit is chosen at registration («ш», «кг» …) and nothing could change it: the
trigger `product_units_immutable` (migration `0003_catalog`) refuses any change of a unit's unit of
measure, for the migrator too. Goods sold by weight were registered as pieces by mistake, and the
comparison with Erkhet lists 185 products whose base unit differs. The only way out was a new
product under a new code.

Every quantity in the system is a number of base units, and nothing stores the name of the unit
beside it: stock, document lines, prices per base unit and pack factors all read the unit through
the product's base row.

## Decision

1. **A relabel, never a conversion.** `POST /products/:id/base-unit { uomId }`
   (`catalog.products.manage`) gives the base row another unit of measure. The row keeps its id, so
   barcodes, prices and document lines keep pointing at it. No quantity, price or factor is
   recalculated: 10 «ш» become 10 «кг». The base row's own e-Barimt measure unit is cleared (the new
   unit of measure's default applies), and a product that becomes «кг» gets the weight 1.
2. **A product that documents name needs its own right.** «Named» means a row in any table with a
   foreign key to `products` or `product_units`, found through the database's own foreign keys,
   except the tables listed in `BASE_UNIT_FREE_TABLES` (the product's description, prices, where it
   is shown, and the two stock caches). A table added later counts as a use until it is listed. A
   product nothing names is changed by whoever edits products. One that is named is changed only by
   the holder of the new right `catalog.products.base_unit` (ADMIN only by default; the owner's
   choice on the card), else 409 `UNIT_BASE_IN_USE`. Its old documents read in the new unit from
   then on; the audit row of the change says which table named it.
3. **Limits.** Never a box (`BOX`); never a unit of measure another current unit of the product
   has; packs must stay exact in the new unit (`UNIT_FACTOR_INEXACT`: a 2.5 kg box is no number of
   pieces); a named product never goes from a fractional unit to one counted whole
   (409 `UNIT_BASE_WHOLE_ONLY`), since quantities with decimals may already be written.
4. **The database still guards.** `product_units_guard()` (migration `0179_base_unit_change`) lets
   the unit of measure change only on a current base row and only while the transaction-local
   setting `tugeel.base_uom_change` is `on`; `ProductBaseUnitService` sets it around its one UPDATE.
   Product, factor, base flag and every other row's unit of measure stay immutable.
5. **Reading other modules' tables.** The use check reads only whether a row exists, in tables the
   catalog does not own. It is the one place the catalog does so, by design: asking each module
   through a hook would miss the next table someone adds, and missing one would let a relabel
   through unnoticed.

## Consequences

- The tills read unit names from the snapshot, whose version is a hash of its content: the next
  pull carries the new unit.
- A product whose stock was really counted in pieces and must become kilograms is not served by
  this (the numbers would be wrong): its stock is corrected by a stocktake or an adjustment after
  the change, or it is registered anew.
- The registration form's hint «Дараа нь солихгүй» is no longer true and now says where to change it.

## Related

ADR-0008, ADR-0044, `docs/modules/catalog.md` §4–§6.
