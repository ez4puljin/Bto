import { describe, expect, it } from 'vitest';
import { Decimal } from '../money';
import {
  homeSectionKey,
  homeStockCounts,
  parseHomeSectionKey,
  CUSTOMER_LOW_STOCK_BASE,
  CUSTOMER_ORDER_MAX_DAYS,
  CUSTOMER_ORDER_STATES,
  customerOrderStateOf,
  customerOrderStatusesOf,
  defaultDeliveryDate,
  isCustomerDeliveryDate,
  formatOrderNumber,
  cardStockState,
  isCancellable,
  isFinished,
  ORDER_NUMBER_DEFAULTS,
  orderDueAt,
  orderHeaderIssues,
  PROMISE_KEYS,
  promiseChoices,
  orderNumberPatternIssues,
  ORDER_STATUSES,
  orderNumberPrefix,
  REP_MAP_FRESH_DAYS,
  REP_ORDER_STATES,
  renderOrderNumber,
  repOrderStatusesOf,
  stockWord,
  storeIsStale,
} from './index';

describe('rep order states', () => {
  it('puts every order status in exactly one state', () => {
    const all = REP_ORDER_STATES.flatMap((state) => [...repOrderStatusesOf(state)]);
    expect([...all].sort()).toEqual([...ORDER_STATUSES].sort());
    expect(new Set(all).size).toBe(ORDER_STATUSES.length);
  });

  it('keeps drafts, open orders, sold and cancelled apart', () => {
    expect(repOrderStatusesOf('DRAFT')).toEqual(['DRAFT']);
    expect(repOrderStatusesOf('ACTIVE')).toEqual([
      'SUBMITTED',
      'APPROVAL_PENDING',
      'CONFIRMED',
      'PICKING',
      'PACKED',
      'DISPATCHED',
      'DELIVERY_FAILED',
    ]);
    expect(repOrderStatusesOf('SOLD')).toEqual(['DELIVERED', 'INVOICED', 'CLOSED']);
    expect(repOrderStatusesOf('CANCELLED')).toEqual(['CANCELLED']);
  });
});

describe('rep map freshness', () => {
  it('counts an order within the last seven days, today included, as fresh', () => {
    expect(REP_MAP_FRESH_DAYS).toBe(7);
    expect(storeIsStale('2026-10-18', '2026-10-18')).toBe(false);
    expect(storeIsStale('2026-10-12', '2026-10-18')).toBe(false);
    expect(storeIsStale('2026-10-11', '2026-10-18')).toBe(true);
    // Across a month's end.
    expect(storeIsStale('2026-09-27', '2026-10-03')).toBe(false);
    expect(storeIsStale('2026-09-26', '2026-10-03')).toBe(true);
  });

  it('marks a store never ordered for as stale', () => {
    expect(storeIsStale(null, '2026-10-18')).toBe(true);
  });
});

describe('order header', () => {
  const ok = {
    fulfilment: 'DELIVERY' as const,
    deliveryDate: '2026-10-16',
    addressId: 3,
    contactPhone: '9911 2233',
  };

  it('proposes tomorrow and accepts today or later', () => {
    expect(defaultDeliveryDate('2026-10-15')).toBe('2026-10-16');
    expect(orderHeaderIssues(ok, '2026-10-15')).toEqual([]);
    expect(orderHeaderIssues({ ...ok, deliveryDate: '2026-10-15' }, '2026-10-15')).toEqual([]);
    expect(orderHeaderIssues({ ...ok, deliveryDate: '2026-10-14' }, '2026-10-15')).toEqual([
      { path: 'deliveryDate', code: 'notPast' },
    ]);
    expect(orderHeaderIssues({ ...ok, deliveryDate: '16/10' }, '2026-10-15')).toEqual([
      { path: 'deliveryDate', code: 'isDate' },
    ]);
  });

  it('never refuses a pickup for a past date', () => {
    const pickup = { ...ok, fulfilment: 'PICKUP' as const, addressId: null };
    expect(orderHeaderIssues({ ...pickup, deliveryDate: '2026-10-01' }, '2026-10-15')).toEqual([]);
    expect(orderHeaderIssues({ ...pickup, deliveryDate: '16/10' }, '2026-10-15')).toEqual([
      { path: 'deliveryDate', code: 'isDate' },
    ]);
  });

  it('needs an address for a delivery only and a mobile number when a phone is given', () => {
    expect(orderHeaderIssues({ ...ok, addressId: null }, '2026-10-15')).toEqual([
      { path: 'addressId', code: 'required' },
    ]);
    expect(
      orderHeaderIssues(
        { ...ok, fulfilment: 'PICKUP', addressId: null, contactPhone: null },
        '2026-10-15',
      ),
    ).toEqual([]);
    expect(orderHeaderIssues({ ...ok, contactPhone: '123' }, '2026-10-15')).toEqual([
      { path: 'contactPhone', code: 'phone' },
    ]);
  });

  it('cancels before picking only', () => {
    expect(isCancellable('DRAFT')).toBe(true);
    expect(isCancellable('CONFIRMED')).toBe(true);
    expect(isCancellable('PICKING')).toBe(true);
    expect(cardStockState('PACKED', { reserved: false, picked: false })).toBe('NONE');
    expect(cardStockState('PICKING', { reserved: true, picked: true })).toBe('PICKED');
    expect(cardStockState('CONFIRMED', { reserved: true, picked: false })).toBe('RESERVED');
    expect(cardStockState('INVOICED', { reserved: false, picked: true })).toBe('SOLD');
    expect(cardStockState('DELIVERED', { reserved: false, picked: false })).toBe('EMPTY');
    expect(isCancellable('PACKED')).toBe(true);
    expect(isCancellable('DELIVERED')).toBe(false);
    expect(isCancellable('CANCELLED')).toBe(false);
  });
});

describe('finished orders', () => {
  it('archives only what nothing more happens to', () => {
    expect(isFinished('DELIVERED')).toBe(true);
    expect(isFinished('INVOICED')).toBe(true);
    expect(isFinished('CLOSED')).toBe(true);
    expect(isFinished('CANCELLED')).toBe(true);
    expect(isFinished('CONFIRMED')).toBe(false);
    expect(isFinished('PACKED')).toBe(false);
  });
});

describe('order number format', () => {
  it('renders the owner’s format with the day and a padded counter', () => {
    const { pattern, digits } = ORDER_NUMBER_DEFAULTS;
    expect(orderNumberPatternIssues(pattern, digits)).toEqual([]);
    expect(orderNumberPrefix(pattern, '2026-10-05')).toBe('20261005_');
    expect(renderOrderNumber(pattern, digits, '2026-10-05', 1)).toBe('20261005_0001');
    expect(renderOrderNumber(pattern, digits, '2026-10-05', 2)).toBe('20261005_0002');
    expect(renderOrderNumber('ORD-{year}-', 5, '2026-10-05', 42)).toBe('ORD-2026-00042');
    // A counter longer than its digits is never cut.
    expect(formatOrderNumber('20261005_', 4, 12345)).toBe('20261005_12345');
  });

  it('refuses formats that could make two numbers alike', () => {
    expect(orderNumberPatternIssues('', 4)).toEqual([{ path: 'pattern', code: 'EMPTY' }]);
    expect(orderNumberPatternIssues('{year}{month}{day}', 4)).toEqual([
      { path: 'pattern', code: 'ENDS_WITH_DIGIT' },
    ]);
    expect(orderNumberPatternIssues('A1', 4)).toEqual([
      { path: 'pattern', code: 'ENDS_WITH_DIGIT' },
    ]);
    expect(orderNumberPatternIssues('{week}_', 4)).toEqual([
      { path: 'pattern', code: 'UNKNOWN_TOKEN' },
    ]);
    expect(orderNumberPatternIssues('{year} _', 4)).toEqual([
      { path: 'pattern', code: 'BAD_CHAR' },
    ]);
    expect(orderNumberPatternIssues('{year_', 4)).toEqual([{ path: 'pattern', code: 'BAD_CHAR' }]);
    expect(orderNumberPatternIssues('so-{year}-', 6)).toEqual([
      { path: 'pattern', code: 'RESERVED' },
    ]);
    expect(orderNumberPatternIssues('x'.repeat(25), 4)).toEqual([
      { path: 'pattern', code: 'TOO_LONG' },
    ]);
    expect(orderNumberPatternIssues('ХРХ-{year}-', 0)).toEqual([{ path: 'digits', code: 'RANGE' }]);
    expect(orderNumberPatternIssues('ХРХ-{year}-', 9)).toEqual([{ path: 'digits', code: 'RANGE' }]);
    expect(orderNumberPatternIssues('ХРХ-{year}-', 4)).toEqual([]);
  });
});

describe('the customer app (ADR-0079)', () => {
  const d = (value: number | string) => new Decimal(value);

  it('says OUT, LOW or IN by the minimum level, else one pack, else 10 base units', () => {
    expect(stockWord(d(0), d(5), d(12))).toBe('OUT');
    expect(stockWord(d(-1), null, null)).toBe('OUT');
    expect(stockWord(d(4), d(5), d(12))).toBe('LOW');
    expect(stockWord(d(5), d(5), d(12))).toBe('IN');
    expect(stockWord(d(11), null, d(12))).toBe('LOW');
    expect(stockWord(d(12), null, d(12))).toBe('IN');
    expect(stockWord(d(11), d(0), d(12))).toBe('LOW');
    expect(stockWord(d('9.5'), null, null)).toBe('LOW');
    expect(stockWord(d(CUSTOMER_LOW_STOCK_BASE), null, null)).toBe('IN');
  });

  it('counts only the home warehouse, and every one when the app ticks none (ADR-0173)', () => {
    expect(homeStockCounts(3, null)).toBe(true);
    expect(homeStockCounts(3, [])).toBe(true);
    expect(homeStockCounts(3, [1, 3])).toBe(true);
    expect(homeStockCounts(3, [1, 2])).toBe(false);
    expect(homeStockCounts(null, null)).toBe(false);
    expect(homeStockCounts(null, [])).toBe(false);
  });

  it('puts every order status into exactly one customer word', () => {
    const all = CUSTOMER_ORDER_STATES.flatMap((state) => customerOrderStatusesOf(state));
    expect([...all].sort()).toEqual([...ORDER_STATUSES].sort());
    expect(new Set(all).size).toBe(ORDER_STATUSES.length);
    expect(customerOrderStateOf('DRAFT')).toBe('PENDING');
    expect(customerOrderStateOf('CONFIRMED')).toBe('CONFIRMED');
    expect(customerOrderStateOf('PICKING')).toBe('PREPARING');
    expect(customerOrderStateOf('PACKED')).toBe('READY');
    expect(customerOrderStateOf('INVOICED')).toBe('DELIVERED');
    expect(customerOrderStateOf('CANCELLED')).toBe('CANCELLED');
  });

  it('takes delivery days from today to 60 days ahead', () => {
    expect(isCustomerDeliveryDate('2026-10-19', '2026-10-19')).toBe(true);
    expect(isCustomerDeliveryDate('2026-12-18', '2026-10-19')).toBe(true);
    expect(isCustomerDeliveryDate('2026-12-19', '2026-10-19')).toBe(false);
    expect(isCustomerDeliveryDate('2026-10-18', '2026-10-19')).toBe(false);
    expect(isCustomerDeliveryDate('2026-02-30', '2026-01-19')).toBe(false);
    expect(CUSTOMER_ORDER_MAX_DAYS).toBe(60);
  });
});

describe('home section keys (ADR-0092 #1)', () => {
  it('round-trips every kind and a segment', () => {
    for (const kind of [
      'RECENT',
      'PROMOTIONS',
      'DISCOUNTS',
      'NEW',
      'FAVOURITES',
      'DEALS',
    ] as const) {
      expect(parseHomeSectionKey(homeSectionKey({ kind }))).toEqual({ kind });
    }
    expect(homeSectionKey({ kind: 'SEGMENT', segmentId: 12 })).toBe('segment-12');
    expect(parseHomeSectionKey('segment-12')).toEqual({ kind: 'SEGMENT', segmentId: 12 });
  });

  it('refuses anything else', () => {
    for (const key of ['segment', 'SEGMENT-1', 'segment-0', 'segment-x', 'popular', '']) {
      expect(parseHomeSectionKey(key)).toBeNull();
    }
  });
});

describe('promises (ADR-0409)', () => {
  const at = (wall: string) => new Date(`${wall}:00+08:00`);

  it('offers only the hours still to come', () => {
    const keys = (now: string) =>
      promiseChoices(now.slice(0, 10), at(now)).map((choice) => choice.key);
    expect(keys('2026-12-26T09:00')).toEqual([...PROMISE_KEYS]);
    expect(keys('2026-12-26T12:00')).toEqual(PROMISE_KEYS.slice(1));
    expect(keys('2026-12-26T19:00')).toEqual(PROMISE_KEYS.slice(2));
    expect(promiseChoices('2026-12-31', at('2026-12-31T19:00'))[0]?.at).toEqual(
      at('2027-01-01T12:00'),
    );
  });

  it('is due when promised, else a day after the confirmation or when its day ends', () => {
    const order = {
      promisedAt: null,
      confirmedAt: at('2026-12-26T10:00'),
      createdAt: at('2026-12-26T09:00'),
      deliveryDate: '2026-12-26',
    };
    expect(orderDueAt(order)).toEqual(at('2026-12-27T10:00'));
    expect(orderDueAt({ ...order, confirmedAt: null })).toEqual(at('2026-12-27T09:00'));
    expect(orderDueAt({ ...order, deliveryDate: '2026-12-28' })).toEqual(at('2026-12-29T00:00'));
    expect(orderDueAt({ ...order, promisedAt: at('2026-12-26T18:00') })).toEqual(
      at('2026-12-26T18:00'),
    );
  });
});
