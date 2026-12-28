import { describe, expect, it } from 'vitest';
import {
  type Cart,
  cartFrom,
  cartIssues,
  cartReducer,
  customerCartIssues,
  customerOrderRequestOf,
  EMPTY_CART,
  lineOf,
  MAX_LINES,
  orderRequestOf,
  qtyOf,
} from './cart';
import { canonical, outcomeOf, pendingFor } from './send';

const unit = (productUnitId: number, isBase = true) => ({
  productId: 100 + productUnitId,
  productUnitId,
  sku: `SKU${productUnitId}`,
  name: 'Кола',
  uomName: isBase ? 'ш' : 'хайрцаг',
  uomCode: isBase ? 'PCS' : 'BOX',
  factorToBase: isBase ? '1' : '12',
  isBase,
  wholesale: isBase ? '1150' : '12000',
  thumbUrl: null,
});

describe('the cart (ADR-0061 #8)', () => {
  it('keeps one line per product unit and removes a line at 0', () => {
    let cart = cartReducer(EMPTY_CART, { type: 'add', line: unit(1), qty: 2 });
    cart = cartReducer(cart, { type: 'add', line: unit(1), qty: 3 });
    cart = cartReducer(cart, { type: 'add', line: unit(2, false), qty: 1 });
    expect(cart.lines.map((line) => [line.productUnitId, line.qty])).toEqual([
      [1, '5'],
      [2, '1'],
    ]);
    expect(qtyOf(cart, 1)).toBe(5);
    cart = cartReducer(cart, { type: 'setQty', productUnitId: 1, qty: 0 });
    expect(cart.lines.map((line) => line.productUnitId)).toEqual([2]);
    expect(cartReducer(cart, { type: 'add', line: unit(3), qty: 0 })).toBe(cart);
    expect(cartReducer(cart, { type: 'setQty', productUnitId: 2, qty: 2.7 }).lines[0]?.qty).toBe(
      '2',
    );
  });

  it('keeps one line per product from its page: another unit replaces it in place', () => {
    const pieces = { ...unit(1), productId: 7 };
    const boxes = { ...unit(2, false), productId: 7 };
    let cart = cartReducer(EMPTY_CART, { type: 'add', line: unit(5), qty: 1 });
    cart = cartReducer(cart, { type: 'setLine', line: pieces, qty: 6 });
    cart = cartReducer(cart, { type: 'add', line: unit(6), qty: 1 });
    cart = cartReducer(cart, { type: 'setLine', line: boxes, qty: 2 });
    expect(cart.lines.map((line) => [line.productUnitId, line.qty])).toEqual([
      [5, '1'],
      [2, '2'],
      [6, '1'],
    ]);
    expect(lineOf(cart, 7)?.uomCode).toBe('BOX');
    cart = cartReducer(cart, { type: 'setLine', line: boxes, qty: 0 });
    expect(lineOf(cart, 7)).toBeUndefined();
    expect(cart.lines).toHaveLength(2);
  });

  it('holds at most the lines an order takes', () => {
    let cart: Cart = {
      ...EMPTY_CART,
      lines: Array.from({ length: MAX_LINES - 2 }, (_, index) => ({
        ...unit(index + 1),
        qty: '1',
      })),
    };
    for (let id = MAX_LINES - 1; id <= MAX_LINES + 5; id += 1) {
      cart = cartReducer(cart, { type: 'add', line: unit(id), qty: 1 });
    }
    expect(cart.lines).toHaveLength(MAX_LINES);
  });

  it('goes on past 300 lines with the cart an app of the 300 line limit left (owner 2026-12-28)', () => {
    // What staff app 0.32.0 kept on the phone, as it reads back after the update.
    const kept = JSON.stringify({
      lines: Array.from({ length: 300 }, (_, index) => ({
        ...unit(index + 1),
        qty: String(index + 1),
      })),
      customer: { id: 9, code: '1009', name: 'Дэлгүүр' },
      fulfilment: 'DELIVERY',
      addressId: 31,
      deliveryDate: '2026-12-28',
      paymentMethod: 'CASH',
      note: 'n',
      urgent: false,
      promisedAt: null,
    } satisfies Cart);
    let cart = cartFrom(JSON.parse(kept));
    expect(JSON.stringify(cart)).toBe(kept);
    for (let id = 301; id <= 450; id += 1) {
      cart = cartReducer(cart, { type: 'setLine', line: unit(id), qty: 2 });
    }
    const { lines } = orderRequestOf(cart, 5);
    expect(lines).toHaveLength(450);
    expect(lines[0]).toEqual({ productUnitId: 1, qty: '1' });
    expect(lines[299]).toEqual({ productUnitId: 300, qty: '300' });
    expect(lines[449]).toEqual({ productUnitId: 450, qty: '2' });
  });

  it('delivers to the customer’s default address, or lets them pick up without one', () => {
    const customer = { id: 9, code: '1009', name: 'Дэлгүүр' };
    let cart = cartReducer(EMPTY_CART, { type: 'customer', customer, defaultAddressId: 31 });
    expect(cart).toMatchObject({ fulfilment: 'DELIVERY', addressId: 31 });
    cart = cartReducer(cart, { type: 'customer', customer, defaultAddressId: null });
    expect(cart).toMatchObject({ fulfilment: 'PICKUP', addressId: null });
    cart = cartReducer(cart, { type: 'address', addressId: 32 });
    expect(cart).toMatchObject({ fulfilment: 'DELIVERY', addressId: 32 });
    // Pickup and back keeps the chosen address.
    cart = cartReducer(cart, { type: 'pickup' });
    expect(orderRequestOf(cart, 1).addressId).toBeNull();
    cart = cartReducer(cart, { type: 'delivery' });
    expect(cart).toMatchObject({ fulfilment: 'DELIVERY', addressId: 32 });
  });

  it('sends the urgent mark and the promised hour only when they are set (ADR-0409)', () => {
    expect(Object.keys(orderRequestOf(EMPTY_CART, 1))).not.toContain('urgent');
    expect(Object.keys(orderRequestOf(EMPTY_CART, 1))).not.toContain('promisedAt');
    const at = '2026-10-17T04:00:00.000Z';
    let cart = cartReducer(EMPTY_CART, { type: 'urgent', urgent: true });
    cart = cartReducer(cart, { type: 'promise', promise: { at, date: '2026-10-17' } });
    // The goods go on the promised day; another day takes the promise off, the same one keeps it.
    expect(cart.deliveryDate).toBe('2026-10-17');
    expect(orderRequestOf(cart, 1)).toMatchObject({ urgent: true, promisedAt: at });
    cart = cartReducer(cart, { type: 'deliveryDate', date: '2026-10-17' });
    expect(cart.promisedAt).toBe(at);
    expect(cartReducer(cart, { type: 'deliveryDate', date: '2026-10-18' }).promisedAt).toBeNull();
    expect(cartReducer(cart, { type: 'sent' })).toMatchObject({ urgent: null, promisedAt: null });
  });

  it('does not send a hall movement until it is the main load or urgent (ADR-0418)', () => {
    const today = '2026-10-15';
    expect(cartIssues(EMPTY_CART, today, 5, true)).toContain('sendAs');
    expect(cartIssues(EMPTY_CART, today, 5)).not.toContain('sendAs');
    for (const urgent of [true, false]) {
      const cart = cartReducer(EMPTY_CART, { type: 'urgent', urgent });
      expect(cartIssues(cart, today, 5, true)).not.toContain('sendAs');
      expect(orderRequestOf(cart, 5).urgent).toBe(urgent);
    }
  });

  it('lists what keeps it from being sent, and builds the order body', () => {
    const today = '2026-10-15';
    expect(cartIssues(EMPTY_CART, today, null)).toEqual([
      'lines',
      'customer',
      'address',
      'deliveryDate',
      'payment',
      'stage',
    ]);
    let cart = cartReducer(EMPTY_CART, { type: 'add', line: unit(1), qty: 3 });
    cart = cartReducer(cart, {
      type: 'customer',
      customer: { id: 9, code: '1009', name: 'Дэлгүүр' },
      defaultAddressId: null,
    });
    cart = cartReducer(cart, { type: 'deliveryDate', date: '2026-10-14' });
    cart = cartReducer(cart, { type: 'payment', method: 'CREDIT' });
    expect(cartIssues(cart, today, 5)).toEqual(['deliveryDate']);
    cart = cartReducer(cart, { type: 'deliveryDate', date: '2026-10-16' });
    cart = cartReducer(cart, { type: 'note', note: '  Өглөө  ' });
    expect(cartIssues(cart, today, 5)).toEqual([]);
    // No contact person: the order is the customer's (the owner, 2026-10-18).
    expect(orderRequestOf(cart, 5)).toEqual({
      stageId: 5,
      customerId: 9,
      fulfilment: 'PICKUP',
      deliveryDate: '2026-10-16',
      addressId: null,
      contactName: null,
      contactPhone: null,
      paymentMethod: 'CREDIT',
      note: 'Өглөө',
      lines: [{ productUnitId: 1, qty: '3' }],
    });
  });

  it('starts the next order on today once one is sent, keeping only the payment', () => {
    let cart = cartReducer(EMPTY_CART, { type: 'add', line: unit(1), qty: 3 });
    cart = cartReducer(cart, {
      type: 'customer',
      customer: { id: 9, code: '1009', name: 'Дэлгүүр' },
      defaultAddressId: 31,
    });
    cart = cartReducer(cart, { type: 'deliveryDate', date: '2026-10-18' });
    cart = cartReducer(cart, { type: 'payment', method: 'CREDIT' });
    cart = cartReducer(cart, { type: 'note', note: 'Өглөө' });
    const sent = cartReducer(cart, { type: 'sent' });
    expect(sent).toEqual({ ...EMPTY_CART, paymentMethod: 'CREDIT' });
    // The date is the screen's to propose again: today, an issue until it does.
    expect(sent.deliveryDate).toBeNull();
    expect(cartIssues(sent, '2026-10-17', 5)).toContain('deliveryDate');
  });

  it('reads a stored cart back safely', () => {
    expect(cartFrom(null)).toEqual(EMPTY_CART);
    expect(cartFrom({ lines: 'x' })).toEqual(EMPTY_CART);
    expect(cartFrom({ lines: [unit(1)], note: 'n' })).toMatchObject({
      note: 'n',
      fulfilment: 'DELIVERY',
    });
    // A cart stored with a contact person keeps everything else and drops the contact.
    const withContact = cartFrom({
      lines: [unit(1)],
      customer: { id: 9, code: '1009', name: 'Дэлгүүр' },
      contactName: 'Бат',
      contactPhone: '99112233',
      paymentMethod: 'CASH',
    });
    expect(withContact).toEqual({
      ...EMPTY_CART,
      lines: [unit(1)],
      customer: { id: 9, code: '1009', name: 'Дэлгүүр' },
      paymentMethod: 'CASH',
    });
    expect(orderRequestOf(withContact, 5)).toMatchObject({ contactName: null, contactPhone: null });
    // A cart stored before units had codes.
    const { uomCode: _code, ...old } = unit(1);
    expect(cartFrom({ lines: [old] }).lines[0]?.uomCode).toBeNull();
  });
});

describe('the pending send (ADR-0061 #8)', () => {
  const now = new Date('2026-10-15T10:00:00Z');
  let keys = 0;
  const newKey = () => `key-${(keys += 1)}`;

  it('keeps the key for the same body and takes a new one for another', () => {
    const body = { b: 1, a: [{ y: 2, x: 1 }] };
    const first = pendingFor(null, body, newKey, now);
    expect(pendingFor(first, { a: [{ x: 1, y: 2 }], b: 1 }, newKey, now)).toBe(first);
    expect(pendingFor(first, { ...body, b: 2 }, newKey, now).key).not.toBe(first.key);
    const old = { ...first, startedAt: '2026-10-08T09:00:00Z' };
    expect(pendingFor(old, body, newKey, now).key).not.toBe(first.key);
    expect(canonical({ b: 1, a: undefined, c: null })).toBe('{"b":1,"c":null}');
  });

  it('reads an answer: sent, wait, unknown or refused', () => {
    expect(outcomeOf(201, null)).toBe('sent');
    expect(outcomeOf(409, 'IDEMPOTENCY_KEY_IN_PROGRESS')).toBe('wait');
    expect(outcomeOf(0, 'NETWORK')).toBe('unknown');
    expect(outcomeOf(503, 'SERVICE_UNAVAILABLE')).toBe('unknown');
    expect(outcomeOf(422, 'VALIDATION_FAILED')).toBe('refused');
    expect(outcomeOf(409, 'IDEMPOTENCY_KEY_REUSED')).toBe('refused');
  });

  it('makes «Bto300»’s order: no customer, stage or contact; a day up to the last one', () => {
    const line = {
      productId: 5,
      productUnitId: 51,
      sku: '1',
      name: 'Coca-Cola 0.5л',
      uomName: 'хайрцаг',
      uomCode: 'BOX',
      factorToBase: '20',
      isBase: false,
      wholesale: '20000',
      thumbUrl: null,
    };
    let cart = cartReducer(EMPTY_CART, { type: 'add', line, qty: 2 });
    expect(customerCartIssues(cart, '2026-10-19', '2026-12-18')).toEqual([
      'address',
      'deliveryDate',
      'payment',
    ]);
    cart = cartReducer(cart, { type: 'address', addressId: 3 });
    cart = cartReducer(cart, { type: 'deliveryDate', date: '2026-12-19' });
    cart = cartReducer(cart, { type: 'payment', method: 'CREDIT' });
    expect(customerCartIssues(cart, '2026-10-19', '2026-12-18')).toEqual(['deliveryDate']);
    cart = cartReducer(cart, { type: 'deliveryDate', date: '2026-10-20' });
    cart = cartReducer(cart, { type: 'note', note: '  10 цагаас өмнө  ' });
    expect(customerCartIssues(cart, '2026-10-19', '2026-12-18')).toEqual([]);
    expect(customerOrderRequestOf(cart)).toEqual({
      fulfilment: 'DELIVERY',
      deliveryDate: '2026-10-20',
      addressId: 3,
      paymentMethod: 'CREDIT',
      note: '10 цагаас өмнө',
      lines: [{ productUnitId: 51, qty: '2' }],
    });
    expect(customerOrderRequestOf(cartReducer(cart, { type: 'pickup' }))).toMatchObject({
      fulfilment: 'PICKUP',
      addressId: null,
    });
  });
});
