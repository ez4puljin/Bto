import { Decimal } from '@tugeel/shared/money';
import { reprintOf } from './reprint';
import type { OrderDetail, OrderLine } from './sales-order-query.service';

const d = (value: string | number) => new Decimal(value);

/** A box of 20 at 20,000 (1,000 a piece), ordered as `boxes` boxes. */
const line = (id: number, boxes: number, fields: Partial<OrderLine> = {}): OrderLine =>
  ({
    id,
    lineNo: id,
    productId: id,
    productSku: `S${id}`,
    productName: `P${id}`,
    productUnitId: 100 + id,
    expiryBarcode: null,
    unitName: 'хайрцаг',
    qty: d(boxes),
    originalQty: d(boxes),
    factorSnapshot: d(20),
    qtyBase: d(boxes * 20),
    baseUnitName: 'ш',
    warehouseId: 1,
    qtyApproved: d(boxes * 20),
    qtyBackordered: d(0),
    qtyPicked: null,
    pickBinId: null,
    pickBinCode: null,
    qtyDelivered: null,
    subtotal: d(boxes * 20_000),
    discountAmount: d(0),
    total: d(boxes * 20_000),
    freeQtyBase: null,
    parts: [
      {
        productUnitId: 100 + id,
        uomName: 'хайрцаг',
        basis: 'WHOLESALE',
        qty: d(boxes),
        factorSnapshot: d(20),
        qtyBase: d(boxes * 20),
        listPrice: d(20_000),
        unitPrice: d(20_000),
        subtotal: d(boxes * 20_000),
        discountAmount: d(0),
        total: d(boxes * 20_000),
        applied: [],
      },
    ],
    ...fields,
  }) as OrderLine;

const order = (lines: OrderLine[]): OrderDetail =>
  ({
    id: 1,
    number: '20261207_0054',
    lines,
    subtotal: d(0),
    discountTotal: d(0),
    total: d(0),
  }) as unknown as OrderDetail;

describe('reprintOf (ADR-0313)', () => {
  it('prices every line at its prepared quantity and leaves out what nothing was prepared for', () => {
    const document = reprintOf(
      order([
        // Two boxes ordered, 24 pieces prepared: one box and four pieces at the piece price.
        line(1, 2, { qtyPicked: d(24) }),
        // Prepared as zero, and never prepared: both off the document.
        line(2, 1, { qtyPicked: d(0) }),
        line(3, 1),
        // Sold before the counts were kept: what left.
        line(4, 1, { qtyDelivered: d(20) }),
      ]),
      new Map([[1, 901]]),
    );
    expect(document.lines.map((row) => row.id)).toEqual([1, 4]);
    const [first, second] = document.lines;
    expect(first?.qtyBase.toFixed()).toBe('24');
    expect(first?.unitName).toBe('ш');
    expect(first?.total?.toFixed(0)).toBe('24000');
    expect(
      first?.parts.map((part) => [part.productUnitId, part.qty.toFixed(), part.total.toFixed(0)]),
    ).toEqual([
      [101, '1', '20000'],
      [901, '4', '4000'],
    ]);
    expect(second?.total?.toFixed(0)).toBe('20000');
    expect(document.total?.toFixed(0)).toBe('44000');
    expect(document.subtotal?.toFixed(0)).toBe('44000');
    expect(document.discountTotal?.toFixed(0)).toBe('0');
  });

  it('more than ordered is billed per piece, and nothing prepared leaves no line', () => {
    const more = reprintOf(order([line(1, 1, { qtyPicked: d(25) })]), new Map());
    expect(more.total?.toFixed(0)).toBe('25000');
    const none = reprintOf(order([line(1, 1), line(2, 3, { qtyPicked: d(0) })]), new Map());
    expect(none.lines).toEqual([]);
    expect(none.total).toBeNull();
  });
});
