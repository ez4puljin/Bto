import { Decimal } from '../money';
import { markedUpRatioPrice } from './location';
import { perBasePrices, type PriceProfileValues, type PriceRounding } from './profile';

export const SUPPLIER_RULE_SCOPES = ['ALL', 'CATEGORY', 'PRODUCT'] as const;
export type SupplierRuleScope = (typeof SUPPLIER_RULE_SCOPES)[number];

/** The supermarket part of a supplier's markup line (ADR-0286). */
export interface SupplierRuleRetail {
  markupPct: Decimal;
  /** Whole tugriks after the percentage. */
  markupAmount: Decimal;
  rounding: PriceRounding;
  /** Base units of the product in a till's cart from which the bulk markup applies. */
  bulkMinQty: Decimal | null;
  bulkMarkupPct: Decimal | null;
}

/** What a supplier's line adds to the last received price. Zero and zero is «нэмэгдэлгүй». */
export interface SupplierRuleValues {
  markupPct: Decimal;
  markupAmount: Decimal;
  rounding: PriceRounding;
  /** null: the product keeps the price profile it has. */
  retail: SupplierRuleRetail | null;
}

/** The price profile values a line's supermarket part stands for (loose pieces add nothing). */
export function supplierRuleProfile(retail: SupplierRuleRetail): PriceProfileValues {
  return {
    looseMarkupPct: new Decimal(0),
    retailMarkupPct: retail.markupPct,
    retailMarkupAmount: retail.markupAmount,
    retailBulkMinQty: retail.bulkMinQty,
    retailBulkMarkupPct: retail.bulkMinQty === null ? null : retail.bulkMarkupPct,
    retailBulkDiscountPct: null,
    rounding: retail.rounding,
    retailRounding: null,
    retailBulkRounding: null,
  };
}

export interface SupplierRulePrices {
  /** The warehouse price of one base unit, whole MNT. */
  warehouse: Decimal;
  /** The supermarket's; null when the line leaves the product's profile as it is. */
  retail: Decimal | null;
  retailBulk: Decimal | null;
}

/**
 * One base unit's selling prices from a received price given as an amount for a base quantity
 * (the ratio stays exact until the one rounding, ADR-0246 #3). `profile` prices the supermarket
 * when the line has no supermarket part: the product's own profile values, or null for none.
 */
export function supplierRulePrices(
  amount: Decimal,
  qtyBase: Decimal,
  rule: SupplierRuleValues,
  profile: PriceProfileValues | null = null,
): SupplierRulePrices {
  const warehouse = markedUpRatioPrice(
    amount,
    qtyBase,
    rule.markupPct,
    rule.markupAmount,
    rule.rounding,
  );
  const values = rule.retail ? supplierRuleProfile(rule.retail) : profile;
  if (!values) return { warehouse, retail: null, retailBulk: null };
  const per = perBasePrices(warehouse, values);
  return { warehouse, retail: per.retail, retailBulk: per.retailBulk };
}

/**
 * The line a product takes: its own, else its nearest category's walking up the tree, else the
 * supplier's «бүх бараа» line; null when none covers it.
 */
export function pickSupplierRule<R extends { scope: SupplierRuleScope }>(
  rules: {
    all: R | null;
    byCategory: ReadonlyMap<number, R>;
    byProduct: ReadonlyMap<number, R>;
  },
  productId: number,
  categoryId: number | null,
  parentOf: ReadonlyMap<number, number | null>,
): R | null {
  const own = rules.byProduct.get(productId);
  if (own) return own;
  let at = categoryId;
  for (let depth = 0; at !== null && depth < 64; depth += 1) {
    const hit = rules.byCategory.get(at);
    if (hit) return hit;
    at = parentOf.get(at) ?? null;
  }
  return rules.all;
}
