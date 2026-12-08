import { describe, expect, it } from 'vitest';
import type { IssueDetail } from './api';
import { parsePrice, startPrice } from './issue-helpers';

const line = (over: Partial<IssueDetail['lines'][number]>) =>
  ({
    id: 1,
    enteredQty: '4',
    saleUnitPrice: null,
    saleAmount: null,
    ...over,
  }) as IssueDetail['lines'][number];

const issue = (code: string | null) => ({ expenseTypeCode: code }) as IssueDetail;

describe('issue print prices', () => {
  it('reads a typed price, refusing letters and a third decimal', () => {
    expect(parsePrice('1,250')?.toString()).toBe('1250');
    expect(parsePrice('99.5₮')?.toString()).toBe('99.5');
    expect(parsePrice('')).toBeNull();
    expect(parsePrice('12a')).toBeNull();
    expect(parsePrice('1.234')).toBeNull();
  });

  it('starts from the frozen sale price of a damage charge, else the posted cost', () => {
    expect(startPrice(issue('DAMAGE_CHARGE'), line({ saleAmount: '10000', amount: '7000' }))).toBe(
      '2500',
    );
    expect(startPrice(issue('SUPPLIER_RETURN'), line({ amount: '7000.00' }))).toBe('1750');
    expect(startPrice(issue('SUPPLIER_RETURN'), line({}))).toBe('');
  });
});
