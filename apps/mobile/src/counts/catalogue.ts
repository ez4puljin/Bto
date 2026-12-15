import type { components } from '@tugeel/api-client';
import { lookupCandidates } from '@tugeel/shared/gtin';
import { keysOf, matches, matchesStrictly, type RowKeys, termsOf } from '../offline/match';

/**
 * The products a counter's phone keeps to count without the server (ADR-0366): every active
 * product with its units and barcode lookup keys, downloaded while online. A scan is found by the
 * server's own lookup keys (`lookupCandidates`), a search by the words of the name or the code.
 */

export type CountCatalogue = components['schemas']['StockCountCatalogue'];
export type CatalogueProduct = components['schemas']['StockCountCatalogueProduct'];
export type CatalogueUnit = components['schemas']['StockCountCatalogueUnit'];

interface Index {
  byId: Map<number, CatalogueProduct>;
  keys: Map<number, RowKeys>;
  barcodes: Map<string, { productId: number; unitId: number }[]>;
}

const indexes = new WeakMap<CountCatalogue, Index>();

function indexOf(catalogue: CountCatalogue): Index {
  const known = indexes.get(catalogue);
  if (known) return known;
  const index: Index = { byId: new Map(), keys: new Map(), barcodes: new Map() };
  for (const product of catalogue.products) {
    index.byId.set(product.id, product);
    index.keys.set(product.id, keysOf(product.name, [product.sku]));
    for (const unit of product.units) {
      for (const key of unit.barcodes) {
        const list = index.barcodes.get(key) ?? [];
        list.push({ productId: product.id, unitId: unit.id });
        index.barcodes.set(key, list);
      }
    }
  }
  indexes.set(catalogue, index);
  return index;
}

export function isCatalogue(value: unknown): value is CountCatalogue {
  if (typeof value !== 'object' || value === null) return false;
  const c = value as Partial<CountCatalogue>;
  return typeof c.at === 'string' && Array.isArray(c.products);
}

/** The product and the unit a read code is on; null when unknown or on two products. */
export function findByCode(
  catalogue: CountCatalogue,
  code: string,
): { product: CatalogueProduct; unit: CatalogueUnit } | null {
  const index = indexOf(catalogue);
  const hits = lookupCandidates(code).flatMap((key) => index.barcodes.get(key) ?? []);
  if (new Set(hits.map((hit) => hit.productId)).size !== 1) return null;
  const hit = hits[0];
  const product = hit ? index.byId.get(hit.productId) : undefined;
  const unit = product?.units.find((one) => one.id === hit?.unitId);
  return product && unit ? { product, unit } : null;
}

export function productOf(catalogue: CountCatalogue, id: number): CatalogueProduct | null {
  return indexOf(catalogue).byId.get(id) ?? null;
}

/** Products whose name or code has every typed word, the closer ones first. */
export function searchCatalogue(
  catalogue: CountCatalogue,
  query: string,
  limit = 40,
): CatalogueProduct[] {
  const terms = termsOf(query);
  if (terms.length === 0) return [];
  const index = indexOf(catalogue);
  const text = query.trim();
  const exact: CatalogueProduct[] = [];
  const strict: CatalogueProduct[] = [];
  const rest: CatalogueProduct[] = [];
  for (const product of catalogue.products) {
    if (product.sku === text) {
      exact.push(product);
      continue;
    }
    const keys = index.keys.get(product.id);
    if (!keys || !matches(keys, terms)) continue;
    (matchesStrictly(keys, terms) ? strict : rest).push(product);
  }
  return [...exact, ...strict, ...rest].slice(0, limit);
}
