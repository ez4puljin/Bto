import type { QueryClient } from '@tanstack/react-query';
import { classifyBarcode, lookupCandidates } from '@tugeel/shared/gtin';
import { Decimal } from '@tugeel/shared/money';
import type { components } from '@tugeel/api-client';
import type { StoreCategory, StoreProduct, StoreQuote, StoreShopQuery } from '../api/customer';
import { ubDate } from '../dates/dates';
import { estimateQuote, type MaybeEstimated } from '../offline/estimate';
import { keysOf, matches, matchesStrictly, termsOf } from '../offline/match';
import { productsIn } from './product-cache';

// «Оргил» without the server (ADR-0397): the shop, the scanner and the cart's estimate over the
// products this phone has already seen. The server prices and checks the order when it arrives.

type StorePage = components['schemas']['CustomerAppProductPage'];
type StoreBarcode = components['schemas']['CustomerAppBarcode'];

/** Every product the app's lists hold, each once, the freshest copy. */
export function knownProducts(client: QueryClient): StoreProduct[] {
  const found = new Map<number, StoreProduct>();
  const lists = client
    .getQueryCache()
    .findAll({ queryKey: ['customer', 'products'] })
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt);
  for (const { state } of lists) {
    for (const product of productsIn<StoreProduct>(state.data)) {
      if (!found.has(product.id)) found.set(product.id, product);
    }
  }
  return [...found.values()];
}

/** The chosen categories with everything under them. */
function withChildren(categories: readonly StoreCategory[], ids: readonly number[]): Set<number> {
  const all = new Set<number>();
  const queue = [...ids];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (all.has(id)) continue;
    all.add(id);
    for (const category of categories) if (category.parentId === id) queue.push(category.id);
  }
  return all;
}

function withBarcode(products: readonly StoreProduct[], code: string): StoreBarcode[] {
  const keys = new Set(lookupCandidates(code));
  return products.flatMap((product) =>
    product.units
      .filter((unit) =>
        unit.barcodes.some((barcode) => {
          const classified = classifyBarcode(barcode);
          return classified.ok && keys.has(classified.value.lookupKey);
        }),
      )
      .map((unit) => ({ productUnitId: unit.id, product })),
  );
}

/** A scanned code among the known products; null when none, or two products, carry it. */
export function keptBarcodeOf(
  products: readonly StoreProduct[],
  code: string,
): StoreBarcode | null {
  const hits = withBarcode(products, code);
  return new Set(hits.map((hit) => hit.product.id)).size === 1 ? (hits[0] ?? null) : null;
}

/** «Бараа» over the known products: one page, with the shop's filters and order. */
export function keptShop(
  products: readonly StoreProduct[],
  categories: readonly StoreCategory[],
  query: StoreShopQuery,
): StorePage {
  const text = query.q.trim();
  const terms = termsOf(text);
  const byCode = /^\d+$/.test(text)
    ? new Set(withBarcode(products, text).map((hit) => hit.product.id))
    : new Set<number>();
  const inCategory =
    query.categoryIds.length > 0 ? withChildren(categories, query.categoryIds) : null;
  const rows: { product: StoreProduct; rank: number }[] = [];
  for (const product of products) {
    if (inCategory && !inCategory.has(product.categoryId)) continue;
    if (query.chip === 'favourites' && !product.favourite) continue;
    if (query.chip === 'deals' && product.deal === null) continue;
    if (query.chip === 'new' && !product.isNew) continue;
    if (query.inStock && product.stock === 'OUT') continue;
    let rank = 0;
    if (text !== '' && !byCode.has(product.id)) {
      const keys = keysOf(product.name, [product.sku]);
      if (!matches(keys, terms)) continue;
      rank = matchesStrictly(keys, terms) ? 1 : 2;
    }
    rows.push({ product, rank });
  }
  const bySort = (a: StoreProduct, b: StoreProduct): number => {
    if (query.sort === 'NEW') {
      return a.isNew === b.isNew ? b.id - a.id : a.isNew ? -1 : 1;
    }
    if (a.basePrice === null || b.basePrice === null) {
      return a.basePrice === b.basePrice ? a.id - b.id : a.basePrice === null ? 1 : -1;
    }
    const order = new Decimal(a.basePrice).comparedTo(b.basePrice);
    return (query.sort === 'PRICE_ASC' ? order : -order) || a.id - b.id;
  };
  rows.sort((a, b) => a.rank - b.rank || bySort(a.product, b.product));
  return {
    data: rows.map((row) => row.product),
    nextCursor: null,
    total: rows.length,
    favouriteCount: products.filter((product) => product.favourite).length,
  };
}

/** The cart from the kept prices, in the quote's shape, marked `estimated`; null without lines. */
export function keptQuote(
  client: QueryClient,
  lines: readonly { productUnitId: number; qty: string }[],
): StoreQuote | null {
  if (lines.length === 0) return null;
  const products = knownProducts(client);
  return {
    quote: estimateQuote(products, lines, ubDate(new Date().toISOString())),
    stock: lines.map((line) => ({
      productUnitId: line.productUnitId,
      stock:
        products.find((product) => product.units.some((unit) => unit.id === line.productUnitId))
          ?.stock ?? 'IN',
      mayBackorder: false,
    })),
    orderDeals: [],
  };
}

/** Did the phone estimate this quote (the server was away)? */
export const isEstimated = (quote: StoreQuote): boolean =>
  (quote.quote as MaybeEstimated).estimated === true;

/** The checkout's kept choices on a later day than they were read: «today» is the phone's. */
export function onPhoneDay<T extends { today: string }>(choices: T, phoneDay: string): T {
  return phoneDay > choices.today ? { ...choices, today: phoneDay } : choices;
}
