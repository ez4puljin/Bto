/**
 * Pricing (ADR-0041, ADR-0048): one warehouse price per product and a price profile that derives
 * the loose, supermarket and supermarket bulk prices, and discount programs that all stack in a
 * fixed order. The resolver is pure: the api fetches what is in force on a date and passes it in;
 * the web shows its explanation and previews prices with the same functions.
 */
export * from './discounts';
export * from './profile';
export * from './cart';
export * from './deals';
export * from './bonus';
export * from './shelf';
export * from './supplier-rule';
export {
  LOCATION_PRICE_TYPES,
  type LocationPriceType,
  type LocationPriceSettings,
  markedUpPrice,
  markedUpRatioPrice,
  locationBasePrice,
  locationTerms,
  tryLocationTerms,
  applyLocationPricing,
} from './location';

/**
 * Why a receipt's price waits for a person (ADR-0307): it would lower the price, or the supplier
 * has no price rule for the product.
 */
export const PRICE_REVIEW_REASONS = [
  'PRICE_DECREASE',
  'RULE_NOT_CONFIGURED',
  /** A receipt's price changed after a person's price, or at a later price check (ADR-0368). */
  'RECEIPT_REPRICED',
] as const;
export type PriceReviewReason = (typeof PRICE_REVIEW_REASONS)[number];
/**
 * Where a receipt's price of a product stands (ADR-0368): a person answered it, it waits, the
 * supplier's rule put it in force by itself, or a later price took its place unanswered.
 */
export const RECEIPT_PRICE_STATUSES = ['REVIEWED', 'WAITING', 'AUTO', 'REPLACED'] as const;
export type ReceiptPriceStatus = (typeof RECEIPT_PRICE_STATUSES)[number];

/** What the reviewer did (ADR-0307): took the proposed price, kept the price, or set another. */
export const PRICE_REVIEW_OUTCOMES = ['ACCEPTED', 'KEPT', 'SET'] as const;
export type PriceReviewOutcome = (typeof PRICE_REVIEW_OUTCOMES)[number];
