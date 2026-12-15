import { describe, expect, it } from 'vitest';
import { type CountCatalogue, findByCode, productOf, searchCatalogue } from './catalogue';
import { isPendingCount, pendingOf, type PendingCount } from './pending';

const CATALOGUE: CountCatalogue = {
  at: '2026-12-15T01:00:00.000Z',
  products: [
    {
      id: 1,
      sku: '1001',
      name: 'Сүү 1л',
      units: [
        {
          id: 11,
          uomName: 'ш',
          factorToBase: '1',
          isBase: true,
          fractional: false,
          barcodes: ['04006381333931'],
        },
        {
          id: 12,
          uomName: 'хайрцаг',
          factorToBase: '12',
          isBase: false,
          fractional: false,
          barcodes: ['14006381333938'],
        },
      ],
    },
    {
      id: 2,
      sku: '1002',
      name: 'Сүүтэй цай',
      units: [
        {
          id: 21,
          uomName: 'ш',
          factorToBase: '1',
          isBase: true,
          fractional: false,
          barcodes: ['ABC-7'],
        },
      ],
    },
  ],
};

describe('the counter’s product list', () => {
  it('finds a read code on its unit, a box’s code on the box', () => {
    expect(findByCode(CATALOGUE, '4006381333931')).toMatchObject({
      product: { id: 1 },
      unit: { id: 11 },
    });
    expect(findByCode(CATALOGUE, '14006381333938')).toMatchObject({ unit: { id: 12 } });
    expect(findByCode(CATALOGUE, 'abc-7')).toMatchObject({ product: { id: 2 } });
    expect(findByCode(CATALOGUE, '9780306406157')).toBeNull();
  });

  it('searches by the words of the name and the exact code', () => {
    expect(searchCatalogue(CATALOGUE, 'сүү').map((p) => p.id)).toEqual([1, 2]);
    expect(searchCatalogue(CATALOGUE, 'цай').map((p) => p.id)).toEqual([2]);
    expect(searchCatalogue(CATALOGUE, '1002').map((p) => p.id)).toEqual([2]);
    expect(searchCatalogue(CATALOGUE, '  ')).toEqual([]);
    expect(productOf(CATALOGUE, 2)?.name).toBe('Сүүтэй цай');
  });
});

describe('numbers kept on the phone', () => {
  const kept = (fields: Partial<PendingCount>): PendingCount => ({
    key: 'k',
    writtenAt: '2026-12-15T01:00:00.000Z',
    status: 'waiting',
    problem: null,
    tries: 0,
    countId: 5,
    productId: null,
    unitId: null,
    code: '4006381333931',
    qty: '3',
    name: '4006381333931',
    sku: '4006381333931',
    unitName: 'ш',
    videoUri: null,
    ...fields,
  });

  it('lists a count’s own, newest first, and reads back only whole ones', () => {
    const list = [
      kept({ key: 'a' }),
      kept({ key: 'b', writtenAt: '2026-12-15T02:00:00.000Z' }),
      kept({ key: 'c', countId: 6 }),
    ];
    expect(pendingOf(list, 5).map((one) => one.key)).toEqual(['b', 'a']);
    expect(isPendingCount(kept({}))).toBe(true);
    expect(isPendingCount({ ...kept({}), qty: 3 })).toBe(false);
  });
});
