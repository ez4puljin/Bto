import { Decimal } from '@tugeel/shared/money';
import type {
  EdgeLineBonus,
  EdgeQuotedLine,
  SnapshotExpiryOffer,
  SnapshotProduct,
  SnapshotTill,
} from '@tugeel/shared/pos';
import { cartDisplay, cartOffers, priceCart } from './expiry-cart';

const product: SnapshotProduct = {
  id: 1,
  name: 'Tea',
  sku: 'T',
  categoryId: 1,
  terms: null,
  vatRatePct: '10',
  units: [
    { unitId: 11, uomId: 1, uomName: 'ea', factor: '1', isBase: true, barcodes: [] },
    { unitId: 12, uomId: 2, uomName: 'pack', factor: '6', isBase: false, barcodes: [] },
  ],
};
const till: SnapshotTill = {
  id: 3,
  code: 'K3',
  name: 'Till',
  status: 'ACTIVE',
  warehouseId: 7,
  pairingCodeHash: null,
  pairingExpiresAt: null,
};
const offer = (id: number, patch: Partial<SnapshotExpiryOffer> = {}): SnapshotExpiryOffer => ({
  id,
  itemId: id,
  barcode: 'BTOEXP-' + id,
  expiryDate: '2027-01-01',
  productId: 1,
  productUnitId: 11,
  warehouseId: 7,
  channel: 'RETAIL',
  contextId: 3,
  unitPrice: '500',
  qtyAvailable: '3',
  startsAt: '2020-01-01T00:00:00Z',
  stoppedAt: null,
  ...patch,
});
const snapshot = (...expiryOffers: SnapshotExpiryOffer[]) => ({
  snapshot: { expiryOffers },
  units: new Map(product.units.map((unit) => [unit.unitId, { product, unit }])),
  tills: new Map([[till.code, till]]),
});
const pieces = (qty: string) => ({ productUnitId: 11, qty });

describe('automatic POS clearance', () => {
  it('only applies active sources at the matched warehouse and till, in expiry then approval order', () => {
    const loaded = snapshot(
      offer(2),
      offer(3, { expiryDate: '2026-12-31' }),
      offer(1),
      offer(4, { contextId: 4 }),
      offer(5, { warehouseId: 4 }),
      offer(6, { channel: 'WHOLESALE' }),
      offer(7, { stoppedAt: '2021-01-01T00:00:00Z' }),
      offer(8, { startsAt: '2100-01-01T00:00:00Z' }),
      offer(9, { qtyAvailable: '0' }),
      offer(10, { productId: 2 }),
    );
    expect(cartOffers(loaded, [pieces('1')], till.code).map((row) => row.id)).toEqual([3, 1, 2]);
    expect(cartOffers(loaded, [pieces('1')])).toEqual([]);
  });

  it('shares a budget across units, consumes local sales once, and splits a pack into base pieces', () => {
    const loaded = snapshot(offer(1), offer(2));
    const cart = [pieces('1'), { productUnitId: 12, qty: '1' }];
    const priced = priceCart(
      loaded,
      cart,
      cartOffers(loaded, cart, till.code),
      new Map([['BTOEXP-1', new Decimal(1)]]),
    );
    expect(priced).toEqual({
      lines: [
        { ...pieces('1'), expiryBarcode: 'BTOEXP-1' },
        { ...pieces('1'), expiryBarcode: 'BTOEXP-1' },
        { ...pieces('3'), expiryBarcode: 'BTOEXP-2' },
        pieces('2'),
      ],
      source: [0, 1, 1, 1],
    });
  });

  it('does not allocate more than the published balance after returns or reprice a legacy mixed basket', () => {
    const loaded = snapshot(offer(1));
    const cart = [pieces('4')];
    const priced = priceCart(
      loaded,
      cart,
      cartOffers(loaded, cart, till.code),
      new Map([['BTOEXP-1', new Decimal(-2)]]),
    );
    expect(priced.lines).toEqual([{ ...pieces('3'), expiryBarcode: 'BTOEXP-1' }, pieces('1')]);
    expect(cartOffers(loaded, priced.lines, till.code)).toEqual([]);
  });
});

describe('an expiry N+M on the till row (owner 2026-12-15, К1-261215-0430)', () => {
  const bonus: EdgeLineBonus = {
    n: '2',
    m: '1',
    freeQty: '0',
    paidQty: '2',
    freeAmount: '0.00',
    paidEntry: true,
  };
  const part = (qty: string, patch: Partial<EdgeQuotedLine> = {}): EdgeQuotedLine => ({
    productId: 1,
    productUnitId: 11,
    expiryBarcode: 'BTOEXP-4',
    sku: 'T',
    name: 'Tea',
    uomName: 'ea',
    qty,
    priced: true,
    unitPrice: '500.00',
    total: new Decimal(qty).times(500).toFixed(2),
    discount: '0.00',
    bonus,
    ...patch,
  });

  it('carries the bonus on the row when the whole row is the expiry offer, so the till adds the free piece', () => {
    const [row] = cartDisplay(snapshot(), [pieces('2')], [0], [part('2')]);
    expect(row?.bonus).toEqual(bonus);
    expect(row?.expiryParts?.[0]?.bonus).toBeNull();
  });

  it('keeps the bonus on its part when the row is split between the offer and the ordinary price', () => {
    const [row] = cartDisplay(
      snapshot(),
      [pieces('4')],
      [0, 0],
      [part('3'), part('1', { expiryBarcode: undefined, bonus: null })],
    );
    expect(row?.bonus).toBeUndefined();
    expect(row?.expiryParts?.[0]?.bonus).toEqual(bonus);
  });
});
