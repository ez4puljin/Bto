import { describe, expect, it } from 'vitest';
import { movementByOrderer, type MovementProduct } from './movement-groups';

const order = (id: number, createdById: number | null, createdByName: string | null) => ({
  id,
  number: `N-${id}`,
  createdById,
  createdByName,
});
const product = (
  productId: number,
  shares: [orderId: number, ordered: string, picked: string | null][],
): MovementProduct => ({
  productId,
  productName: `Бараа ${productId}`,
  baseUnitName: 'ш',
  shares: shares.map(([orderId, qtyBase, qtyPicked]) => ({ orderId, qtyBase, qtyPicked })),
});
const told = (groups: ReturnType<typeof movementByOrderer>) =>
  groups.map((group) => [
    group.name,
    group.orderNumbers,
    group.products.map((entry) => [
      entry.productId,
      entry.ordered.toString(),
      entry.picked.toString(),
    ]),
  ]);

describe('movementByOrderer', () => {
  it('puts each person’s goods together, two orders of one person as one', () => {
    const groups = movementByOrderer(
      [order(1, 7, 'Оюунчимэг'), order(2, 8, 'Болор'), order(3, 7, 'Оюунчимэг')],
      [
        product(10, [
          [1, '6', '6'],
          [2, '4', '3'],
          [3, '1', '1'],
        ]),
        product(11, [[2, '5', '5']]),
      ],
    );
    expect(told(groups)).toEqual([
      ['Оюунчимэг', ['N-1', 'N-3'], [[10, '7', '7']]],
      [
        'Болор',
        ['N-2'],
        [
          [10, '4', '3'],
          [11, '5', '5'],
        ],
      ],
    ]);
  });

  it('keeps two people of one name apart, and leaves out what did not go', () => {
    const groups = movementByOrderer(
      [order(1, 7, 'Болор'), order(2, 8, 'Болор'), order(3, null, null), order(4, 9, 'Туяа')],
      [
        product(10, [
          [1, '6', '2'],
          [2, '4', '0'],
          [3, '1', '1'],
        ]),
        product(11, [
          [2, '5', '4'],
          [4, '5', null],
        ]),
      ],
    );
    expect(told(groups)).toEqual([
      ['Болор', ['N-1'], [[10, '6', '2']]],
      ['Болор', ['N-2'], [[11, '5', '4']]],
      [null, ['N-3'], [[10, '1', '1']]],
    ]);
  });
});
