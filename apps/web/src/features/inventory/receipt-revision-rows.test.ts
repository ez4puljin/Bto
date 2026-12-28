import { describe, expect, it } from 'vitest';
import type { ReceiptLine } from './api';
import {
  figuresOf,
  revisionTotals,
  type RevisionRow,
  rowOf,
  typedFigure,
  unitChangeOf,
  withQty,
  withUnit,
} from './receipt-revision-rows';

const PCS = { id: 1, name: 'ш', factor: '1' };
const BOX = { id: 2, name: 'хайрцаг', factor: '30' };

const line = (over: Partial<ReceiptLine> = {}): ReceiptLine =>
  ({
    id: 9,
    productUnitId: BOX.id,
    unitName: BOX.name,
    factorSnapshot: BOX.factor,
    units: [PCS, BOX],
    enteredQty: '20',
    docUnitPrice: '45000',
    docAmount: '900000',
    freeGoods: false,
    productName: 'Кола',
    productSku: '101',
    warehouseId: 1,
    ...over,
  }) as ReceiptLine;
const row = (over: Partial<ReceiptLine> = {}): RevisionRow => rowOf(line(over), 'k', true);

describe('a posted receipt’s line in another unit (ADR-0419)', () => {
  it('counts the same goods in pieces and keeps the amount', () => {
    const pieces = withUnit(row(), PCS.id);
    expect(pieces.qty).toBe('600');
    expect(figuresOf(pieces)).toEqual({ price: '1500', amount: '900000' });
    expect(unitChangeOf(pieces)).toEqual({
      sameGoods: true,
      sourceBase: '600',
      base: '600',
      asGoods: '600',
      asNumber: '20',
    });
    expect(typedFigure(pieces)).toEqual({});
    // Back to boxes: nothing is changed any more.
    const back = withUnit(pieces, BOX.id);
    expect(back.qty).toBe('20');
    expect(unitChangeOf(back)).toBeNull();
    expect(figuresOf(back)).toEqual({ price: '45000', amount: '900000' });
  });

  it('keeps the amount when only the unit was wrong', () => {
    const wrong = withUnit(
      row({ enteredQty: '3960', docUnitPrice: '100', docAmount: '396000' }),
      1,
    );
    const number = withQty(wrong, '3960');
    expect(unitChangeOf(number)).toMatchObject({ sameGoods: false, sourceBase: '118800' });
    expect(figuresOf(number)).toEqual({ price: '100', amount: '396000' });
  });

  it('keeps the price per piece for another count in another unit', () => {
    expect(figuresOf(withQty(withUnit(row(), PCS.id), '610'))).toEqual({
      price: '1500',
      amount: '915000',
    });
  });

  it('keeps the number when the count does not come out in the new unit', () => {
    const pieces = row({
      productUnitId: PCS.id,
      unitName: PCS.name,
      factorSnapshot: '1',
      enteredQty: '100',
      docUnitPrice: '10',
      docAmount: '1000',
    });
    const boxes = withUnit(pieces, BOX.id);
    expect(boxes.qty).toBe('100');
    expect(unitChangeOf(boxes)).toMatchObject({ sameGoods: false, base: '3000', asGoods: null });
  });

  it('turns a typed price into the amount it came to', () => {
    const pieces = withUnit({ ...row(), typed: 'price', text: '46000' }, PCS.id);
    expect(pieces).toMatchObject({ qty: '600', typed: 'amount', text: '920000' });
    expect(typedFigure(pieces)).toEqual({ amount: '920000' });
  });

  it('offers a unit no longer the product’s only as the line’s own', () => {
    expect(row({ units: [PCS] }).units.map((unit) => unit.id)).toEqual([BOX.id, PCS.id]);
  });
});

describe('the price and the amount (owner 2026-12-28)', () => {
  it('reckons the unit price from the count and the typed amount', () => {
    const typed: RevisionRow = { ...row(), qty: '7', typed: 'amount', text: '100000' };
    expect(figuresOf(typed)).toEqual({ price: '14285.71', amount: '100000' });
    expect(typedFigure(typed)).toEqual({ amount: '100000' });
  });

  it('reckons the amount from the count and the typed price', () => {
    const typed: RevisionRow = { ...row(), typed: 'price', text: '46000,5' };
    expect(figuresOf(typed)).toEqual({ price: '46000,5', amount: '920010' });
    expect(typedFigure(typed)).toEqual({ unitPrice: '46000.5' });
  });

  it('sends nothing for the price the line already has', () => {
    expect(typedFigure({ ...row(), typed: 'price', text: '45000' })).toEqual({});
  });
});

describe('the foot of the editor', () => {
  const second = rowOf(line({ id: 10, docAmount: '100000', docUnitPrice: '5000' }), 'l', true);
  const discount = (over: object) => ({
    id: 1,
    kind: 'NOTE' as const,
    pct: '10',
    amount: null,
    lineIds: [] as number[],
    onGross: false,
    total: null,
    ...over,
  });

  it('adds the lines up and takes the discounts off as they are typed', () => {
    const totals = revisionTotals([withQty(row(), '10'), second], [discount({})]);
    expect(totals.qty.toFixed()).toBe('900');
    expect(totals.amount.toFixed()).toBe('550000');
    expect(totals.discount?.toFixed()).toBe('55000');
    expect(totals.payable?.toFixed()).toBe('495000');
  });

  it('drops the discount of a line taken out and tells one that is too large', () => {
    const fixed = discount({ kind: 'LINES', pct: null, amount: '200000', lineIds: [9] });
    expect(revisionTotals([second], [fixed]).payable?.toFixed()).toBe('100000');
    expect(revisionTotals([withQty(row(), '1'), second], [fixed]).payable).toBeNull();
  });
});
