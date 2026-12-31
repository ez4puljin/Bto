import { describe, expect, it } from 'vitest';
import { Decimal } from '../money';
import {
  layersValue,
  takeFifo,
  unitCostOfValue,
  ADJUSTMENT_REASONS,
  allocateReceiptDiscount,
  allocateReceiptDiscounts,
  averageAfterWithdrawal,
  BinRangeError,
  binCodeRange,
  canRecost,
  costingDeadline,
  formatDocNumber,
  formatReceiptNumber,
  isBinCode,
  isSellableBinType,
  lineAmountOf,
  markupPct,
  MOVEMENT_TYPES,
  TRANSFER_EDIT_LEGS,
  normalizeBinCode,
  ReceiptDiscountError,
  receiptDiscountOutsideCost,
  receiptDiscountTotal,
  receiptLineCost,
  receiptLineVat,
  reaverage,
  revalue,
  systemBinTypes,
  lowestTransferStatus,
  TRANSFER_STATUSES,
  transferReceiveLegs,
  USER_ADJUSTMENT_REASONS,
  unitCostOf,
} from './index';

const text = (value: Decimal) => value.toFixed();
const zero = new Decimal(0);

describe('bin codes', () => {
  it('stores the label text in one form whatever the keyboard typed', () => {
    expect(normalizeBinCode(' a-01-03 ')).toBe('A-01-03');
    // Cyrillic look-alikes typed on the Mongolian layout and a long dash from a word processor.
    expect(normalizeBinCode('А–01–03')).toBe('A-01-03');
    expect(normalizeBinCode('с 12')).toBe('C12');
    expect(normalizeBinCode('Ａ－０１')).toBe('A-01');
  });

  it('accepts Latin capitals, digits and separators only', () => {
    expect(isBinCode('A-01-03')).toBe(true);
    expect(isBinCode('RECEIVING')).toBe(true);
    expect(isBinCode('B.2/7_1')).toBe(true);
    expect(isBinCode('-A')).toBe(false);
    expect(isBinCode('Ф-01')).toBe(false);
    expect(isBinCode('A'.repeat(33))).toBe(false);
  });

  it('generates a block of shelves in the owner’s label format', () => {
    const codes = binCodeRange({
      rows: { from: 'A', to: 'B' },
      racks: { from: 1, to: 2 },
      levels: { from: 1, to: 3 },
    });
    expect(codes).toHaveLength(12);
    expect(codes.slice(0, 4)).toEqual(['A-01-01', 'A-01-02', 'A-01-03', 'A-02-01']);
    expect(codes.at(-1)).toBe('B-02-03');
    expect(
      binCodeRange({
        rows: { from: 'C', to: 'C' },
        racks: { from: 9, to: 10 },
        levels: { from: 1, to: 1 },
        pad: 1,
      }),
    ).toEqual(['C-9-1', 'C-10-1']);
  });

  it('refuses inverted, invalid and oversized ranges', () => {
    const range =
      (rows: [string, string], racks: [number, number], levels: [number, number]) => () =>
        binCodeRange({
          rows: { from: rows[0], to: rows[1] },
          racks: { from: racks[0], to: racks[1] },
          levels: { from: levels[0], to: levels[1] },
        });
    expect(range(['B', 'A'], [1, 1], [1, 1])).toThrow(BinRangeError);
    expect(range(['a', 'b'], [1, 1], [1, 1])).toThrow(BinRangeError);
    expect(range(['A', 'A'], [3, 1], [1, 1])).toThrow(BinRangeError);
    expect(range(['A', 'A'], [1, 1.5], [1, 1])).toThrow(BinRangeError);
    // 26 × 20 × 1 = 520 > 500.
    expect(range(['A', 'Z'], [1, 20], [1, 1])).toThrow(BinRangeError);
    expect(range(['A', 'Y'], [1, 20], [1, 1])()).toHaveLength(500);
  });

  it('creates the system bins of each warehouse kind', () => {
    expect(systemBinTypes('WHOLESALE')).toEqual([
      'RECEIVING',
      'STAGING',
      'SHIP',
      'DAMAGED',
      'RETURNS',
    ]);
    expect(systemBinTypes('STORE')).toContain('SALESFLOOR');
    expect(systemBinTypes('VEHICLE')).toContain('CARGO');
    expect(systemBinTypes('TRANSIT')).toEqual(['TRANSIT']);
    expect(isSellableBinType('STORAGE')).toBe(true);
    expect(isSellableBinType('RECEIVING')).toBe(false);
  });
});

describe('movements and documents', () => {
  it('pairs out and in legs, and gives a transfer receive its own legs', () => {
    for (const [type, rule] of Object.entries(MOVEMENT_TYPES)) {
      if (type.endsWith('_OUT')) expect(rule.sign).toBe(-1);
      if (type.endsWith('_IN')) expect(rule.sign).toBe(1);
    }
    const { TRANSFER_OUT, TRANSFER_IN } = MOVEMENT_TYPES;
    expect(TRANSFER_OUT.legs.slice(0, 3)).toEqual([1, 3, 5]);
    expect(TRANSFER_IN.legs.slice(0, 3)).toEqual([2, 4, 6]);
    // An edit of a received transfer (ADR-0432): out on an odd leg, in on the even one after it.
    expect(TRANSFER_OUT.legs[3]).toBe(TRANSFER_EDIT_LEGS.first);
    expect(TRANSFER_IN.legs.at(-1)).toBe(TRANSFER_EDIT_LEGS.last);
    expect(TRANSFER_IN.legs).toEqual(TRANSFER_OUT.legs.map((leg) => leg + 1));
  });

  it('receives a transfer line exactly, short or over (ADR-0035)', () => {
    const legs = (shipped: string, received: string) =>
      transferReceiveLegs(shipped, received).map(
        ({ leg, place, qty }) => `${leg}:${place}:${qty.toFixed()}`,
      );
    expect(legs('24', '24')).toEqual(['3:TRANSIT:-24', '4:DESTINATION:24']);
    // Two short: TRANSIT empties, the sender gets them back.
    expect(legs('24', '22')).toEqual(['3:TRANSIT:-24', '4:DESTINATION:22', '6:SOURCE:2']);
    // Two over: they leave the sender's bin for the destination.
    expect(legs('10', '12')).toEqual([
      '3:TRANSIT:-10',
      '4:DESTINATION:10',
      '5:SOURCE:-2',
      '6:DESTINATION:2',
    ]);
    expect(legs('10', '0')).toEqual(['3:TRANSIT:-10', '6:SOURCE:10']);
    expect(legs('0', '3')).toEqual(['5:SOURCE:-3', '6:DESTINATION:3']);
    expect(legs('0', '0')).toEqual([]);
    for (const [shipped, received] of [
      ['24', '22'],
      ['10', '12'],
      ['5.5', '5.25'],
    ] as const) {
      const all = transferReceiveLegs(shipped, received);
      // TRANSIT gives up exactly what was shipped; the destination ends up with what arrived.
      const sum = (place: string) =>
        all.filter((leg) => leg.place === place).reduce((total, leg) => total.plus(leg.qty), zero);
      expect(sum('TRANSIT').negated().toFixed()).toBe(shipped);
      expect(sum('DESTINATION').toFixed()).toBe(received);
      for (const leg of all) {
        expect(leg.qty.isNegative()).toBe(leg.movementType === 'TRANSFER_OUT');
      }
    }
  });

  it('shows a request at the lowest of its groups (ADR-0116)', () => {
    expect(lowestTransferStatus(['RECEIVED', 'SHIPPED'])).toBe('SHIPPED');
    expect(lowestTransferStatus(['COUNTED', 'RECEIVED'])).toBe('COUNTED');
    expect(lowestTransferStatus(['REQUESTED', 'DRAFT'])).toBe('DRAFT');
    // A cancelled group does not hold the request back, unless every group is cancelled.
    expect(lowestTransferStatus(['CANCELLED', 'RECEIVED'])).toBe('RECEIVED');
    expect(lowestTransferStatus(['CANCELLED', 'CANCELLED'])).toBe('CANCELLED');
    expect(lowestTransferStatus([])).toBe('CANCELLED');
    expect(TRANSFER_STATUSES.indexOf('COUNTED')).toBe(TRANSFER_STATUSES.indexOf('SHIPPED') + 1);
  });

  it('keeps the system adjustment reasons out of the people’s list', () => {
    expect(ADJUSTMENT_REASONS.OPENING_REVERSAL).toBe(-1);
    expect(USER_ADJUSTMENT_REASONS).not.toContain('OPENING_REVERSAL');
    expect(USER_ADJUSTMENT_REASONS).not.toContain('OPENING');
  });

  it('formats gapless yearly numbers', () => {
    expect(formatDocNumber('GR', '2026', 1)).toBe('GR-2026-000001');
    expect(formatDocNumber('ADJ', '2027', 1234567)).toBe('ADJ-2027-1234567');
    expect(formatReceiptNumber('2026-12-02', 1)).toBe('R-20261202-0001');
    expect(formatReceiptNumber('2026-12-02', 12345)).toBe('R-20261202-12345');
  });
});

describe('cost arithmetic', () => {
  it('re-averages inbound stock and starts empty stock at the incoming cost', () => {
    expect(text(reaverage('10', '1000', '100', '1500'))).toBe('1454.5455');
    expect(text(reaverage('0', '0', '24', '83.3333'))).toBe('83.3333');
    // Same cost in, same average out: intra-warehouse moves never move the average.
    expect(text(reaverage('7', '1234.5678', '3', '1234.5678'))).toBe('1234.5678');
  });

  it('keeps what stays at its value when goods leave at their own cost (TRANSIT)', () => {
    // 10 shipped at 1000 and 10 at 1500 are in transit together (average 1250).
    const pooled = reaverage('10', '1000', '10', '1500');
    expect(text(pooled)).toBe('1250');
    expect(text(averageAfterWithdrawal('20', pooled, '10', '1000'))).toBe('1500');
    expect(text(averageAfterWithdrawal('10', '1500', '10', '1500'))).toBe('1500');
    expect(text(averageAfterWithdrawal('3', '0.0001', '2', '0.0002'))).toBe('0');
  });

  it('turns prices into amounts and amounts into costs per base unit', () => {
    expect(text(lineAmountOf('24000', '12'))).toBe('288000');
    expect(text(lineAmountOf('1666.67', '3'))).toBe('5000.01');
    expect(text(unitCostOf('288000', '288'))).toBe('1000');
    expect(text(unitCostOf('10000', '3'))).toBe('3333.3333');
  });

  it('absorbs a price difference into the stock still on hand only (ADR-0033)', () => {
    // 10 at 1000, 100 received at the provisional 1000, 95 sold, then costed at 1500.
    const sold = revalue({ onHand: '15', avg: '1000', receivedQty: '100', valueDelta: '50000' });
    expect(text(sold.avgAfter)).toBe('1500');
    expect(text(sold.absorbed)).toBe('7500');
    expect(text(sold.variance)).toBe('42500');
    // Nothing issued: the exact moving average.
    const kept = revalue({ onHand: '110', avg: '1000', receivedQty: '100', valueDelta: '50000' });
    expect(text(kept.avgAfter)).toBe('1454.5455');
    expect(kept.absorbed.plus(kept.variance).toFixed()).toBe('50000');
  });

  it('never drives the average below zero and parks the rest as variance', () => {
    const cut = revalue({ onHand: '10', avg: '100', receivedQty: '10', valueDelta: '-5000' });
    expect(text(cut.avgAfter)).toBe('0');
    expect(text(cut.absorbed)).toBe('-1000');
    expect(text(cut.variance)).toBe('-4000');
    const gone = revalue({ onHand: '0', avg: '100', receivedQty: '10', valueDelta: '700' });
    expect(text(gone.avgAfter)).toBe('100');
    expect(text(gone.variance)).toBe('700');
  });

  it('lets a receipt be costed again until the end of the next month', () => {
    expect(costingDeadline('2026-10-15')).toBe('2026-11-30');
    expect(costingDeadline('2026-12-01')).toBe('2027-01-31');
    expect(costingDeadline('2028-01-31')).toBe('2028-02-29');
    expect(canRecost('2026-10-15', '2026-11-30')).toBe(true);
    expect(canRecost('2026-10-15', '2026-12-01')).toBe(false);
  });
});

describe('receipt prices (ADR-0078)', () => {
  it('takes the VAT out of a delivery-note amount at the receipt rate', () => {
    expect(text(receiptLineVat('1100', '10'))).toBe('100');
    expect(text(receiptLineCost('1100', '10'))).toBe('1000');
    // 2,500 × 10 / 110 = 227.2727… → 227.27; the cost keeps the rest.
    expect(text(receiptLineVat('2500', '10'))).toBe('227.27');
    expect(text(receiptLineCost('2500', '10'))).toBe('2272.73');
  });

  it('keeps the whole amount as cost when no VAT applies', () => {
    expect(text(receiptLineVat('2500', '0'))).toBe('0');
    expect(text(receiptLineCost('2500', '0'))).toBe('2500');
  });
});

describe('a costed line whose discount is income (ADR-0236)', () => {
  const rateOf = (docAmount: string | null, discountAmount: string | null, amount: string) =>
    receiptDiscountOutsideCost(
      { docAmount, discountAmount, amount },
      '10',
    )?.vatRatePct.toString() ?? null;

  it('reads the cost before the discount as a line that keeps its discount out', () => {
    // 26,400 with VAT, 2,640 off: the cost is 24,000, not the 21,600 of the amount after it.
    expect(rateOf('26400', '2640', '24000')).toBe('10');
    // A product without VAT on a VAT receipt: its cost is the whole amount.
    expect(rateOf('26400', '2640', '26400')).toBe('0');
  });

  it('leaves a line costed after its discount, or without one, as it was', () => {
    expect(rateOf('26400', '2640', '21600')).toBeNull();
    expect(rateOf('26400', '2640', '23760')).toBeNull();
    expect(rateOf('26400', '0', '24000')).toBeNull();
    expect(rateOf('26400', null, '24000')).toBeNull();
    expect(rateOf(null, null, '24000')).toBeNull();
  });
});

describe('receipt discount and markup (ADR-0099)', () => {
  it('turns a percentage into tugriks on the priced total, or keeps a typed amount', () => {
    expect(text(receiptDiscountTotal('12345', { pct: '5', amount: null }))).toBe('617.25');
    expect(text(receiptDiscountTotal('12345', { pct: null, amount: '500' }))).toBe('500');
    expect(text(receiptDiscountTotal('12345', { pct: null, amount: null }))).toBe('0');
  });

  it('spreads the discount by amount, the remainder on the largest line, nothing on free lines', () => {
    // 100 over 1000 / 2000 / free: 33.33 + 66.67 (66.666… → 66.67) = 100.
    expect(allocateReceiptDiscount(['1000', '2000', null], '100').map(text)).toEqual([
      '33.33',
      '66.67',
      '0',
    ]);
    // 0.01 over three equal lines: the shares round to 0, the cent goes to the first largest.
    expect(allocateReceiptDiscount(['10', '10', '10'], '0.01').map(text)).toEqual([
      '0.01',
      '0',
      '0',
    ]);
    // 10 over three equal lines: 3.33 each, the remaining cent on the first.
    expect(allocateReceiptDiscount(['30', '30', '30'], '10').map(text)).toEqual([
      '3.34',
      '3.33',
      '3.33',
    ]);
    expect(allocateReceiptDiscount(['500', null], '0').map(text)).toEqual(['0', '0']);
  });

  it('refuses a discount above the priced lines', () => {
    expect(() => allocateReceiptDiscount(['100', null], '100.01')).toThrow(RangeError);
    expect(() => allocateReceiptDiscount([null], '1')).toThrow(RangeError);
  });

  it('measures the markup over the receipt price', () => {
    expect(markupPct('1200', '1000')?.toFixed()).toBe('20');
    expect(markupPct('1000', '1200')?.toFixed()).toBe('-16.7');
    expect(markupPct('1000', '0')).toBeNull();
  });
});

describe('receipt discounts on lines and the note (ADR-0103)', () => {
  const lines = [
    { id: 1, amount: '1000' },
    { id: 2, amount: '2000' },
    { id: 3, amount: '3000' },
    { id: 4, amount: null },
  ];
  const shares = (result: { shares: Map<number, Decimal> }) =>
    [...result.shares].map(([id, share]) => `${id}:${text(share)}`);

  it('takes the line discounts first and the note discount on what remains', () => {
    const result = allocateReceiptDiscounts(lines, [
      { kind: 'LINES', pct: '10', amount: null, lineIds: [1, 2] },
      { kind: 'NOTE', pct: null, amount: '570', lineIds: [] },
    ]);
    // Lines 1 and 2 lose 100 and 200; the note's 570 is spread over 900 / 1800 / 3000 (5,700).
    expect(shares(result)).toEqual(['1:190', '2:380', '3:300', '4:0']);
    expect(result.totals.map(text)).toEqual(['300', '570']);
    expect(result.totals.map(text)).toEqual(['300', '570']);
  });

  it('reckons a note discount on the lines before their own discounts when asked (ADR-0374)', () => {
    // The supplier's note of 2026-12-07: 5,478,000 of products, 501,600 off chosen products and
    // «Нийт урамшуулал 10%» of 547,800 on the 5,478,000, payable 4,428,600.
    const note = [
      { id: 1, amount: '870000' },
      { id: 2, amount: '1152000' },
      { id: 3, amount: '576000' },
      { id: 4, amount: '1152000' },
      { id: 5, amount: '1152000' },
      { id: 6, amount: '576000' },
    ];
    const result = allocateReceiptDiscounts(note, [
      { kind: 'NOTE', pct: '10', amount: null, lineIds: [], onGross: true },
      { kind: 'LINES', pct: '8', amount: null, lineIds: [1] },
      { kind: 'LINES', pct: '10', amount: null, lineIds: [2, 3, 4, 5] },
      { kind: 'LINES', pct: '5', amount: null, lineIds: [6] },
    ]);
    expect(result.totals.map(text)).toEqual(['547800', '69600', '403200', '28800']);
    expect(text(result.shares.get(1) ?? new Decimal(0))).toBe('156600');
    const taken = [...result.shares.values()].reduce(
      (sum, share) => sum.plus(share),
      new Decimal(0),
    );
    expect(text(taken)).toBe('1049400');
    // Without the flag the same 10% falls on what remains: 497,640.
    const after = allocateReceiptDiscounts(note, [
      { kind: 'NOTE', pct: '10', amount: null, lineIds: [] },
      { kind: 'LINES', pct: '8', amount: null, lineIds: [1] },
      { kind: 'LINES', pct: '10', amount: null, lineIds: [2, 3, 4, 5] },
      { kind: 'LINES', pct: '5', amount: null, lineIds: [6] },
    ]);
    expect(text(after.totals[0] ?? new Decimal(0))).toBe('497640');
  });

  it('adds several line discounts on one line and ignores lines of other receipts', () => {
    const result = allocateReceiptDiscounts(lines, [
      { kind: 'LINES', pct: null, amount: '300', lineIds: [3] },
      { kind: 'LINES', pct: null, amount: '150', lineIds: [3, 1, 99] },
    ]);
    expect(shares(result)).toEqual(['1:37.5', '2:0', '3:412.5', '4:0']);
  });

  it('refuses a discount above its lines, naming it', () => {
    expect(() =>
      allocateReceiptDiscounts(lines, [
        { kind: 'LINES', pct: '60', amount: null, lineIds: [1] },
        { kind: 'LINES', pct: '60', amount: null, lineIds: [1] },
      ]),
    ).toThrow(ReceiptDiscountError);
    try {
      allocateReceiptDiscounts(lines, [
        { kind: 'NOTE', pct: null, amount: '6000.01', lineIds: [] },
      ]);
    } catch (error) {
      expect(error).toBeInstanceOf(ReceiptDiscountError);
      expect((error as ReceiptDiscountError).index).toBe(0);
      expect(text((error as ReceiptDiscountError).base)).toBe('6000');
    }
  });
});

describe('FIFO layers (ADR-0268)', () => {
  const layer = (day: number, seq: number, cost: string, qty: string, line = seq) => ({
    receivedAt: new Date(Date.UTC(2026, 10, day)),
    seq,
    unitCost: new Decimal(cost),
    qtyLeft: new Decimal(qty),
    sourceDocType: 'GR',
    sourceDocLineId: line,
  });

  it('takes the oldest layer first, whatever the order given', () => {
    const layers = [layer(5, 2, '1600', '100'), layer(1, 1, '1000', '100')];
    const out = takeFifo(layers, '120');
    expect(out.takes.map((t) => [t.index, t.qty.toFixed()])).toEqual([
      [1, '100'],
      [0, '20'],
    ]);
    expect(out.value.toFixed()).toBe('132000');
    expect(out.uncovered.toFixed()).toBe('0');
    expect(unitCostOfValue(out.value, '120').toFixed()).toBe('1100');
  });

  it('orders one instant by seq and skips empty layers', () => {
    const layers = [layer(1, 7, '3', '5'), layer(1, 3, '2', '0'), layer(1, 4, '1', '5')];
    const out = takeFifo(layers, '6');
    expect(out.takes.map((t) => t.index)).toEqual([2, 0]);
    expect(out.value.toFixed()).toBe('8');
  });

  it('takes a preferred line first and reports what no layer covers', () => {
    const layers = [
      layer(1, 1, '10', '5', 11),
      { ...layer(2, 2, '20', '5', 22), sourceDocType: 'TR' },
    ];
    const out = takeFifo(layers, '12', { docType: 'TR', docLineId: 22 });
    expect(out.takes.map((t) => t.index)).toEqual([1, 0]);
    expect(out.value.toFixed()).toBe('150');
    expect(out.uncovered.toFixed()).toBe('2');
    expect(layersValue(layers).toFixed()).toBe('150');
  });
});
