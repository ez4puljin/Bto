import { describe, expect, it } from 'vitest';
import {
  type OfficeReturnEarlier,
  officeReturnMoneyOnly,
  officeReturnSettlement,
} from './office-returns';

const NONE: OfficeReturnEarlier = {
  total: 0,
  credit: 0,
  givenBack: 0,
  clawedBack: 0,
  spendBack: 0,
};
const split = (settlement: ReturnType<typeof officeReturnSettlement>) => ({
  credit: settlement.credit.toFixed(2),
  points: settlement.points.toFixed(2),
  money: settlement.money.toFixed(2),
  refundable: settlement.refundable?.toFixed(2) ?? null,
});

describe('officeReturnSettlement (ADR-0417)', () => {
  it('pays a plain sale back in money', () => {
    const plain = { total: 5000, credit: 0, voucher: 0, loyalty: null };
    expect(split(officeReturnSettlement({ returned: 1300, sale: plain, earlier: NONE }))).toEqual({
      credit: '0.00',
      points: '0.00',
      money: '1300.00',
      refundable: null,
    });
  });

  it('takes the debt that is left first, then money', () => {
    const sale = { total: 2600, credit: 1600, voucher: 0, loyalty: null };
    expect(split(officeReturnSettlement({ returned: 1300, sale, earlier: NONE }))).toMatchObject({
      credit: '1300.00',
      money: '0.00',
    });
    expect(
      split(
        officeReturnSettlement({
          returned: 1300,
          sale,
          earlier: { ...NONE, total: 1300, credit: 1300 },
        }),
      ),
    ).toMatchObject({ credit: '300.00', money: '1000.00' });
  });

  it('says how much of a sale with a voucher can still be paid back', () => {
    const sale = { total: 6500, credit: 0, voucher: 5000, loyalty: null };
    expect(
      officeReturnSettlement({
        returned: 1300,
        sale,
        earlier: { ...NONE, total: 1300 },
      }).refundable?.toFixed(2),
    ).toBe('200.00');
  });

  it('gives the spent points back first and takes the earned ones by the money', () => {
    const sale = {
      total: 3900,
      credit: 0,
      voucher: 0,
      loyalty: { earned: 29, spent: 1000, earnBase: 2900 },
    };
    const all = officeReturnSettlement({ returned: 3900, sale, earlier: NONE });
    expect(split(all)).toMatchObject({ points: '1000.00', money: '2900.00' });
    expect(all.loyalty?.clawback.toFixed(2)).toBe('29.00');
  });

  it('exchanges only a plain sale and an expiry offer’s goods', () => {
    expect(officeReturnMoneyOnly([])).toBe(false);
    expect(officeReturnMoneyOnly(['EXPIRY'])).toBe(false);
    expect(officeReturnMoneyOnly(['EXPIRY', 'LOYALTY'])).toBe(true);
  });
});
