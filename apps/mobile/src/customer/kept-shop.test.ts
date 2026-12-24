import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { StoreCategory, StoreProduct, StoreShopQuery } from '../api/customer';
import {
  isEstimated,
  keptBarcodeOf,
  keptQuote,
  keptShop,
  knownProducts,
  onPhoneDay,
} from './kept-shop';

const product = (id: number, more: Partial<StoreProduct> = {}): StoreProduct =>
  ({
    id,
    sku: String(260000 + id),
    name: `Бараа ${id}`,
    categoryId: 1,
    thumbUrl: null,
    images: [],
    isNew: false,
    stock: 'IN',
    favourite: false,
    basePrice: `${id}000.00`,
    dealPrice: null,
    deal: null,
    units: [
      {
        id: id * 10,
        uomName: 'ш',
        uomCode: 'PC',
        factorToBase: '1.000000',
        isBase: true,
        isDefaultSales: true,
        barcodes: [],
        wholesale: `${id}000.00`,
        basis: 'WAREHOUSE',
      },
    ],
    ...more,
  }) as unknown as StoreProduct;

const withCode = (id: number, code: string): StoreProduct => {
  const made = product(id);
  return { ...made, units: made.units.map((unit) => ({ ...unit, barcodes: [code] })) };
};

const query = (more: Partial<StoreShopQuery> = {}): StoreShopQuery => ({
  q: '',
  categoryIds: [],
  chip: 'all',
  sort: 'PRICE_ASC',
  inStock: false,
  ...more,
});

describe('the shop over the products the phone has seen', () => {
  const milk = product(3, { name: 'Сүү 3.2% 1л', favourite: true });
  const flour = product(1, { name: 'Гурил 2кг', categoryId: 21, stock: 'OUT' });
  const tea = product(2, { name: 'Цай ногоон', isNew: true });
  const categories = [
    { id: 1, parentId: null, name: 'Хүнс' },
    { id: 20, parentId: null, name: 'Гурил, будаа' },
    { id: 21, parentId: 20, name: 'Гурил' },
  ] as StoreCategory[];
  const ids = (more: Partial<StoreShopQuery>) =>
    keptShop([milk, flour, tea], categories, query(more)).data.map((one) => one.id);

  it('sorts by price and answers one whole page', () => {
    const page = keptShop([milk, flour, tea], categories, query());
    expect(page.data.map((one) => one.id)).toEqual([1, 2, 3]);
    expect(page).toMatchObject({ nextCursor: null, total: 3, favouriteCount: 1 });
    expect(ids({ sort: 'PRICE_DESC' })).toEqual([3, 2, 1]);
  });

  it('finds by name, by code and under a parent category', () => {
    expect(ids({ q: 'сүү' })).toEqual([3]);
    expect(ids({ q: '260002' })).toEqual([2]);
    expect(ids({ categoryIds: [20] })).toEqual([1]);
  });

  it('keeps the chips and «in stock»', () => {
    expect(ids({ chip: 'favourites' })).toEqual([3]);
    expect(ids({ chip: 'new' })).toEqual([2]);
    expect(ids({ inStock: true })).toEqual([2, 3]);
  });
});

describe('a scanned code', () => {
  it('finds its product, and none when two carry it', () => {
    const code = '4006381333931';
    expect(keptBarcodeOf([withCode(1, code), product(2)], code)).toMatchObject({
      productUnitId: 10,
      product: { id: 1 },
    });
    expect(keptBarcodeOf([withCode(1, code), withCode(2, code)], code)).toBeNull();
    expect(keptBarcodeOf([product(2)], code)).toBeNull();
  });
});

describe('the cart without the server', () => {
  it('is estimated from the newest copy of each product', () => {
    const client = new QueryClient();
    client.setQueryData(['customer', 'products', 'batch', [1]], [product(1)], { updatedAt: 1 });
    const dearer = product(1, { basePrice: '1500.00' });
    dearer.units = dearer.units.map((unit) => ({ ...unit, wholesale: '1500.00' }));
    client.setQueryData(['customer', 'products', 'batch', [1, 2]], [dearer], { updatedAt: 2 });
    expect(knownProducts(client)).toHaveLength(1);
    const quote = keptQuote(client, [{ productUnitId: 10, qty: '2' }]);
    expect(quote && isEstimated(quote)).toBe(true);
    expect(quote?.quote.total).toBe('3000.00');
    expect(keptQuote(client, [])).toBeNull();
  });

  it('counts the days from the phone when the kept answer is older', () => {
    expect(onPhoneDay({ today: '2026-12-24', x: 1 }, '2026-12-25')).toEqual({
      today: '2026-12-25',
      x: 1,
    });
    const kept = { today: '2026-12-25' };
    expect(onPhoneDay(kept, '2026-12-24')).toBe(kept);
  });
});
