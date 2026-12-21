import type { ProductFacts } from './api';

/** Which price a picture writes beside its products (owner 2026-12-21). */
export const PRICE_MODES = ['RETAIL', 'WHOLESALE', 'MANUAL'] as const;
export type PriceMode = (typeof PRICE_MODES)[number];

/** How many products one picture may show; the server keeps the same limit. */
export const MAX_PICTURE_PRODUCTS = 8;

/** A product on the picture and the price written beside it. */
export interface PictureProduct {
  id: number;
  name: string;
  /** What the picture writes; filled from the chosen list, typed over by hand. */
  price: string;
  /** Typed by hand: a change of the price choice leaves it alone. */
  typed: boolean;
  /** Null while the system's prices are being read. */
  facts: ProductFacts | null;
}

/** The system's price line for a product in a mode; empty when typed by hand or unpriced. */
export function priceOf(facts: ProductFacts | null, mode: PriceMode): string {
  if (!facts || mode === 'MANUAL') return '';
  return (mode === 'RETAIL' ? facts.retail : facts.wholesale)?.text ?? '';
}
