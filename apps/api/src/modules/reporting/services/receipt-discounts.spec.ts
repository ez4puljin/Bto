import { Decimal } from '@tugeel/shared/money';
import {
  discountIncome,
  entryDiscounts,
  type ReceiptCostingRow,
  type ReceiptEntryRef,
  receiptOfEntry,
} from './receipt-discounts';

const row = (
  receiptId: number,
  lineId: number,
  version: number,
  discount: string | null,
  freeGoods = false,
): ReceiptCostingRow => ({
  receiptId,
  lineId,
  version,
  discount: discount === null ? null : new Decimal(discount),
  freeGoods,
});
const entry = (
  entryId: number,
  sourceDocType: string,
  sourceDocId: string,
  reversal = false,
): ReceiptEntryRef => ({ entryId, sourceDocType, sourceDocId, reversal });
const texts = (map: Map<number, Decimal>) =>
  Object.fromEntries([...map].map(([id, value]) => [id, value.toFixed(2)]));

describe('the receipt discount of each payable entry (ADR-0234)', () => {
  it('reads the receipt behind a bill and a re-costing', () => {
    expect(receiptOfEntry('GOODS_RECEIPT', '61')).toEqual({ receiptId: 61, version: null });
    expect(receiptOfEntry('RECEIPT_RECOST', '61:3')).toEqual({ receiptId: 61, version: 3 });
    expect(receiptOfEntry('RECEIPT_RECOST', '61')).toBeNull();
    expect(receiptOfEntry('SUPPLIER_RETURN', '7:2')).toBeNull();
    expect(receiptOfEntry('GOODS_RECEIPT', null)).toBeNull();
  });

  it('gives the bill its discount, a re-costing the change, without free goods', () => {
    const costing = [
      row(1, 10, 1, '300'),
      row(1, 11, 1, '200'),
      row(1, 12, 1, null, true),
      row(1, 10, 2, '250'),
      row(1, 11, 2, '200'),
      row(1, 12, 2, null, true),
    ];
    const entries = [entry(100, 'GOODS_RECEIPT', '1'), entry(101, 'RECEIPT_RECOST', '1:2')];
    expect(texts(entryDiscounts(entries, costing))).toEqual({ 100: '500.00', 101: '-50.00' });
  });

  it('counts a line an edit replaced or took out no more (ADR-0336)', () => {
    const costing = [
      row(5, 50, 1, '300'),
      row(5, 51, 1, '200'),
      row(5, 52, 1, '100'),
      // The edit replaced line 50 with 53 at another price and took line 52 out.
      row(5, 51, 2, '200'),
      row(5, 53, 2, '280'),
    ];
    const entries = [entry(500, 'GOODS_RECEIPT', '5'), entry(501, 'RECEIPT_RECOST', '5:2')];
    expect(texts(entryDiscounts(entries, costing))).toEqual({ 500: '600.00', 501: '-120.00' });
  });

  it('folds a version booked without a payable into the next one booked', () => {
    const costing = [row(2, 20, 1, '100'), row(2, 20, 2, '120'), row(2, 20, 3, '150')];
    // Version 2 moved only the stock: no payable entry.
    const entries = [entry(200, 'GOODS_RECEIPT', '2'), entry(201, 'RECEIPT_RECOST', '2:3')];
    expect(texts(entryDiscounts(entries, costing))).toEqual({ 200: '120.00', 201: '30.00' });
  });

  it('gives a bill booked at the latest version that version’s discount, and turns a reversal', () => {
    const costing = [row(3, 30, 1, '100'), row(3, 30, 2, '80')];
    const entries = [
      entry(300, 'GOODS_RECEIPT', '3'),
      entry(301, 'GOODS_RECEIPT', '3', true),
      entry(302, 'GOODS_RECEIPT', '3'),
    ];
    expect(texts(entryDiscounts(entries, costing))).toEqual({
      300: '80.00',
      301: '-80.00',
      302: '80.00',
    });
  });

  it('gives a contract discount booked afterwards to its own entry (ADR-0429)', () => {
    const contract = (version: number, discount: string) => ({
      ...row(5, 50, version, discount),
      contract: true,
    });
    const bill = entry(500, 'GOODS_RECEIPT', '5');
    const backfill = entry(501, 'RECEIPT_RECOST', '5:0');
    expect(texts(entryDiscounts([bill, backfill], [contract(1, '2640')]))).toEqual({
      500: '0.00',
      501: '2640.00',
    });
    // The note's discount was taken off again before, and the receipt was costed again after it.
    expect(
      texts(
        entryDiscounts(
          [
            bill,
            entry(502, 'RECEIPT_RECOST', '5:2'),
            backfill,
            entry(503, 'RECEIPT_RECOST', '5:3'),
          ],
          [row(5, 50, 1, '100'), contract(2, '2640'), contract(3, '3300')],
        ),
      ),
    ).toEqual({ 500: '100.00', 501: '2640.00', 502: '-100.00', 503: '660.00' });
  });

  it('carries nothing for a receipt without discounts or an entry of no receipt', () => {
    const costing = [row(4, 40, 1, '0'), row(4, 41, 1, null)];
    const entries = [entry(400, 'GOODS_RECEIPT', '4'), entry(401, 'SUPPLIER_RETURN', '9:1')];
    expect(texts(entryDiscounts(entries, costing))).toEqual({ 400: '0.00' });
  });
});

describe('the income a receipt line books (ADR-0236)', () => {
  const line = (
    amount: string,
    docAmount: string | null,
    discount: string | null,
    freeGoods = false,
  ) => ({
    amount,
    docAmount,
    discountAmount: discount,
    freeGoods,
  });

  it('is the discount without its VAT for a line costed before its discount', () => {
    // 11,000 with VAT, 1,100 off: the cost 10,000, owed 9,900 with 900 VAT; the income 1,000.
    expect(discountIncome(line('10000', '11000', '1100'), '10').toFixed(2)).toBe('1000.00');
    // A product without VAT on a VAT receipt: the cost is the whole amount, the discount income.
    expect(discountIncome(line('5500', '5500', '550'), '10').toFixed(2)).toBe('550.00');
    // A receipt without VAT.
    expect(discountIncome(line('2000', '2000', '100'), '0').toFixed(2)).toBe('100.00');
  });

  it('is nothing for a line costed after its discount, free goods or no discount', () => {
    expect(discountIncome(line('9000', '11000', '1100'), '10').toFixed(2)).toBe('0.00');
    expect(discountIncome(line('0', null, null, true), '10').toFixed(2)).toBe('0.00');
    expect(discountIncome(line('10000', '11000', null), '10').toFixed(2)).toBe('0.00');
    expect(discountIncome(line('10000', '11000', '0'), '10').toFixed(2)).toBe('0.00');
  });
});
