import { describe, expect, it } from 'vitest';
import { holdersOf, stockLocations } from './locations';

describe('«Үлдэгдэл» over every location', () => {
  it('offers the working warehouses, then the halls; no truck, transit or closed one', () => {
    const one = (id: number, kind: string, status = 'ACTIVE') => ({
      id,
      name: `W${id}`,
      kind,
      status,
    });
    expect(
      stockLocations([
        one(1, 'TRANSIT'),
        one(2, 'STORE'),
        one(3, 'WHOLESALE'),
        one(4, 'WHOLESALE', 'INACTIVE'),
        one(5, 'VEHICLE'),
        one(6, 'WHOLESALE'),
      ]),
    ).toEqual([
      { id: 3, name: 'W3' },
      { id: 6, name: 'W6' },
      { id: 2, name: 'W2' },
    ]);
  });

  it('tells who holds a product, the fullest first, a negative balance too', () => {
    const names = new Map([
      [1, 'Бөөний'],
      [2, 'Заал'],
      [3, 'Гэрээт'],
    ]);
    expect(
      holdersOf(
        [
          { warehouseId: 2, onHand: '-3.000' },
          { warehouseId: 3, onHand: '0.000' },
          { warehouseId: 1, onHand: '120.000' },
        ],
        names,
      ),
    ).toEqual([
      { name: 'Бөөний', onHand: '120.000' },
      { name: 'Заал', onHand: '-3.000' },
    ]);
  });
});
