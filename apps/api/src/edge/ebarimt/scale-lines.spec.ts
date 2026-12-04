import { Decimal } from '@tugeel/shared/money';
import type { EdgeReceiptLine } from '../db/schema';
import { offReceipt, scaleLines, VOUCHERS_OFF_RECEIPT } from './ebarimt.service';

const line = (name: string, total: string, vat: string): EdgeReceiptLine => ({
  name,
  barCode: null,
  barCodeType: 'UNDEFINED',
  classificationCode: '6214600',
  taxType: 'VAT_ABLE',
  taxProductCode: null,
  measureUnit: 'ш',
  qty: '1.000',
  total,
  vat,
});

const sum = (lines: EdgeReceiptLine[], key: 'total' | 'vat') =>
  lines.reduce((acc, item) => acc.plus(item[key]), new Decimal(0));

describe('scaleLines (ADR-0284)', () => {
  it('brings the lines down to what the customer pays, exactly, with their VAT in proportion', () => {
    const lines = [
      line('a', '1300.00', '118.18'),
      line('b', '2000.00', '181.82'),
      line('c', '999.00', '90.82'),
    ];
    const scaled = scaleLines(lines, new Decimal('4000'));
    expect(sum(scaled, 'total').toFixed(2)).toBe('4000.00');
    for (const [index, item] of scaled.entries()) {
      const was = lines[index];
      if (!was) throw new Error('line');
      expect(new Decimal(item.total).lt(was.total)).toBe(true);
      // VAT stays the same share of the line (within a fen of rounding).
      const share = new Decimal(item.vat)
        .div(item.total)
        .minus(new Decimal(was.vat).div(was.total));
      expect(share.abs().lt('0.001')).toBe(true);
    }
  });

  it('leaves the lines as they are when nothing is taken off', () => {
    const lines = [line('a', '1300.00', '118.18')];
    expect(scaleLines(lines, new Decimal('1300'))).toEqual(lines);
  });

  it('takes bonus points off the receipt; partner vouchers only when switched', () => {
    const taken = offReceipt(new Decimal('500'), new Decimal('100'));
    expect(taken.toFixed(2)).toBe(VOUCHERS_OFF_RECEIPT ? '600.00' : '100.00');
  });
});
