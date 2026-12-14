import { describe, expect, it } from 'vitest';
import {
  EXPIRY_QTY_PATTERN,
  EXPIRY_SOON_DAYS,
  EXPIRY_STATUSES,
  EXPIRY_URGENT_DAYS,
  EXPIRY_VIEWS,
  expiryDateBounds,
  expiryPercentPrice,
  expiryUnitPriceLoss,
  expiryUrgency,
  isExpiryDateInRange,
} from '.';
import { addDays } from '../time';

describe('expiryUrgency', () => {
  it.each([
    [-400, 'EXPIRED'],
    [-1, 'EXPIRED'],
    [0, 'URGENT'],
    [EXPIRY_URGENT_DAYS, 'URGENT'],
    [EXPIRY_URGENT_DAYS + 1, 'SOON'],
    [EXPIRY_SOON_DAYS, 'SOON'],
    [EXPIRY_SOON_DAYS + 1, 'OK'],
    [4000, 'OK'],
  ])('%i days left is %s', (daysLeft, urgency) => {
    expect(expiryUrgency(daysLeft)).toBe(urgency);
  });
});

describe('isExpiryDateInRange', () => {
  const today = '2026-11-07';

  it('takes a date in the past: finding expired goods is the point', () => {
    expect(isExpiryDateInRange('2026-11-06', today)).toBe(true);
    expect(isExpiryDateInRange('2021-11-07', today)).toBe(true);
  });

  it('refuses a date more than 5 years back', () => {
    expect(isExpiryDateInRange('2021-11-06', today)).toBe(false);
  });

  it('takes a date up to 15 years ahead and refuses the next day', () => {
    expect(isExpiryDateInRange('2041-11-07', today)).toBe(true);
    expect(isExpiryDateInRange('2041-11-08', today)).toBe(false);
  });

  it('counts its window from a leap day without slipping', () => {
    expect(isExpiryDateInRange('2019-02-28', '2024-02-29')).toBe(true);
    expect(isExpiryDateInRange('2019-02-27', '2024-02-29')).toBe(false);
  });

  it.each(['2026-02-30', '2026-13-01', '07.11.2026', '', 'tomorrow'])(
    'refuses %j, which is no calendar date',
    (date) => {
      expect(isExpiryDateInRange(date, today)).toBe(false);
    },
  );
});

describe('expiryDateBounds', () => {
  it('gives the first and the last date a record may hold', () => {
    expect(expiryDateBounds('2026-11-07')).toEqual({ min: '2021-11-07', max: '2041-11-07' });
  });

  it('counts from a leap day without slipping', () => {
    expect(expiryDateBounds('2024-02-29')).toEqual({ min: '2019-02-28', max: '2039-02-28' });
  });

  it.each(['2026-11-07', '2024-02-29', '2026-01-01'])(
    'draws the same line as isExpiryDateInRange from %s',
    (today) => {
      const { min, max } = expiryDateBounds(today);
      expect(isExpiryDateInRange(min, today)).toBe(true);
      expect(isExpiryDateInRange(addDays(min, -1), today)).toBe(false);
      expect(isExpiryDateInRange(max, today)).toBe(true);
      expect(isExpiryDateInRange(addDays(max, 1), today)).toBe(false);
    },
  );
});

describe('the lists', () => {
  it('every status except ARCHIVED is also a view of the list', () => {
    for (const status of EXPIRY_STATUSES) {
      expect(EXPIRY_VIEWS).toContain(status);
    }
  });
});

describe('EXPIRY_QTY_PATTERN', () => {
  it.each(['0', '12', '2.5', '0.125', '99999999999.999'])('takes %s', (value) => {
    expect(EXPIRY_QTY_PATTERN.test(value)).toBe(true);
  });

  it.each(['-1', '1.2345', '', '1,5', '1e3', '.5', '100000000000'])('refuses %j', (value) => {
    expect(EXPIRY_QTY_PATTERN.test(value)).toBe(false);
  });
});

describe('loss from the unit price (ADR-0358 #4–#5)', () => {
  it('rounds a percent off the ordinary price to a whole tögrög', () => {
    expect(expiryPercentPrice('2490', 30).toFixed()).toBe('1743');
    expect(expiryPercentPrice('1000', 50).toFixed()).toBe('500');
  });

  it('counts max(0, unit price − charged) per sold unit', () => {
    expect(
      expiryUnitPriceLoss({ qty: '61', unitPrice: '2000', charged: '1500' }).total.toFixed(),
    ).toBe('30500');
    // The hall's price after the discount is still above the unit price: no loss.
    expect(
      expiryUnitPriceLoss({ qty: '10', unitPrice: '2000', charged: '2100' }).total.toFixed(),
    ).toBe('0');
  });

  it('loses the whole unit price on a free N+M unit, never offset by a paid unit’s markup', () => {
    const loss = expiryUnitPriceLoss({
      qty: '7',
      unitPrice: '1000',
      charged: '1200',
      buyQty: '2',
      freeQty: '1',
    });
    expect(loss.free.toFixed()).toBe('2');
    expect(loss.paid.toFixed()).toBe('5');
    expect(loss.total.toFixed()).toBe('2000');
  });
});
