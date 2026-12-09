import { describe, expect, it } from 'vitest';
import {
  amountOf,
  changeOf,
  type DraftGroup,
  draftProblem,
  groupNumbers,
  groupsBody,
  typedQty,
  validQty,
} from './draft';

const output = (qty: string) => ({
  productId: 9,
  name: 'Бэлэг',
  unitName: 'ш',
  price: '5000',
  qty,
});

describe('the conversion draft', () => {
  it('takes a quantity above zero with up to three decimals', () => {
    expect(validQty('50')).toBe(true);
    expect(validQty('0.125')).toBe(true);
    expect(validQty('0')).toBe(false);
    expect(validQty('0.000')).toBe(false);
    expect(validQty('1.2345')).toBe(false);
    expect(validQty('')).toBe(false);
    expect(typedQty(' 1,5 ')).toBe('1.5');
  });

  it('says why a draft cannot be saved', () => {
    const groups: DraftGroup[] = [{ key: -1, productIds: [1, 2], outputs: [output('50')] }];
    expect(draftProblem(groups)).toBeNull();
    expect(draftProblem([])).toBeNull();
    expect(draftProblem([{ key: -1, productIds: [1], outputs: [] }])).toBe('EMPTY_GROUP');
    expect(draftProblem([{ key: -1, productIds: [], outputs: [output('1')] }])).toBe('EMPTY_GROUP');
    expect(draftProblem([{ key: -1, productIds: [1], outputs: [output('')] }])).toBe('BAD_QTY');
  });

  it('numbers the goods by their conversion and builds the save', () => {
    const groups: DraftGroup[] = [
      { key: 4, productIds: [1, 2], outputs: [output('50')] },
      { key: -1, productIds: [3], outputs: [output('2.5')] },
    ];
    expect([...groupNumbers(groups)]).toEqual([
      [1, 1],
      [2, 1],
      [3, 2],
    ]);
    expect(groupsBody(groups)).toEqual({
      groups: [
        { productIds: [1, 2], outputs: [{ productId: 9, qty: '50' }] },
        { productIds: [3], outputs: [{ productId: 9, qty: '2.5' }] },
      ],
    });
  });

  it('counts an amount and the change from the first order', () => {
    expect(amountOf('50', '5000')).toBe('250000');
    expect(amountOf('50', null)).toBeNull();
    expect(amountOf('x', '5000')).toBeNull();
    expect(changeOf('4', '3')).toEqual({ kind: 'less', by: '1' });
    expect(changeOf('4', '5.5')).toEqual({ kind: 'more', by: '1.5' });
    expect(changeOf('4', '4.000')).toBeNull();
    expect(changeOf(null, '2')).toEqual({ kind: 'added' });
  });
});
