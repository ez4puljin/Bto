import { Decimal } from '@tugeel/shared/money';
import { describe, expect, it } from 'vitest';
import { batchProduct, batchShare } from '@/test/sales-fixtures';
import {
  countRow,
  countSummary,
  isTakenOff,
  parseCount,
  splitTotal,
  toggledCount,
  type TypedCount,
} from './batch-counts';
import type { BatchProduct } from './batches-api';

const share = (
  orderId: number,
  qtyBase: string,
  fields?: Partial<BatchProduct['shares'][number]>,
) => batchShare(orderId, orderId * 10, qtyBase, fields);
/** The batch's order of its orders: 3, then 1, then 2. */
const rankOf = (orderId: number) => [3, 1, 2].indexOf(orderId);
const row = (shares: BatchProduct['shares'], typed?: TypedCount) =>
  countRow(batchProduct(1, 'Цэвэр ус 1л', shares), rankOf, typed);
const partsOf = (entry: ReturnType<typeof row>) => entry.parts?.map((part) => part.toFixed());

describe('a typed count', () => {
  it('reads grouped thousands and refuses what is no count', () => {
    expect(['12', '1,200', '1 200', '0.5', '0'].map((text) => parseCount(text)?.toFixed())).toEqual(
      ['12', '1200', '1200', '0.5', '0'],
    );
    for (const text of ['', ' ', '.', '-1', 'арван', '1e9', 'Infinity', undefined])
      expect(parseCount(text), String(text)).toBeNull();
  });

  it('fills the orders in turn: a shortage comes off the last, the rest goes to it', () => {
    const caps = [5, 3, 2].map((cap) => new Decimal(cap));
    const split = (total: number) =>
      splitTotal(new Decimal(total), caps).map((part) => part.toNumber());
    expect([0, 4, 7, 10, 12].map(split)).toEqual([
      [0, 0, 0],
      [4, 0, 0],
      [5, 2, 0],
      [5, 3, 2],
      [5, 3, 4],
    ]);
  });
});

describe('a product of the window', () => {
  it('starts with what is ordered, or was confirmed before, in the batch’s order', () => {
    const entry = row([
      share(1, '5'),
      share(2, '4', { qtyPickedBefore: '3' }),
      share(3, '6'),
      // Confirmed already: not typed again.
      share(4, '9', { qtyPicked: '9' }),
    ]);
    expect(entry.text).toBe('14');
    expect(entry.open.map((part) => part.orderId)).toEqual([3, 1, 2]);
    expect(partsOf(entry)).toEqual(['6', '5', '3']);
    expect(partsOf(row([share(1, '5'), share(3, '6')], { text: '7' }))).toEqual(['6', '1']);
    expect(row([share(1, '5')], { text: '' }).parts).toBeNull();
  });

  it('is taken off with one press and put back with the count that stood there', () => {
    const shares = [share(1, '5'), share(3, '6')];
    const off = toggledCount(row(shares), undefined);
    expect(off).toEqual({ text: '0', before: '11' });
    expect(isTakenOff(row(shares, off))).toBe(true);
    expect(partsOf(row(shares, off))).toEqual(['0', '0']);
    expect(toggledCount(row(shares, off), off)).toEqual({ text: '11' });

    // A count typed first comes back, not the ordered one.
    const typed = { text: '7' };
    const offAgain = toggledCount(row(shares, typed), typed);
    expect(toggledCount(row(shares, offAgain), offAgain)).toEqual({ text: '7' });
    // A 0 typed by hand or confirmed before has nothing to come back to: the ordered count.
    expect(toggledCount(row(shares, { text: '0' }), { text: '0' })).toEqual({ text: '11' });
    const reopened = [share(1, '5', { qtyPickedBefore: '0' })];
    expect(isTakenOff(row(reopened))).toBe(true);
    expect(toggledCount(row(reopened), undefined)).toEqual({ text: '5' });
  });

  it('is not taken off once it was confirmed', () => {
    expect(isTakenOff(row([share(1, '5', { qtyPicked: '0' })]))).toBe(false);
  });

  it('counts what «Батлах» changes', () => {
    const shares = [share(1, '5')];
    expect(
      countSummary([
        row(shares),
        row(shares, { text: '5.0' }),
        row(shares, { text: '0' }),
        row(shares, { text: '4' }),
        row(shares, { text: '6' }),
        row([share(1, '5', { qtyPicked: '2' })]),
      ]),
    ).toEqual({ products: 6, off: 1, changed: 2 });
  });
});
