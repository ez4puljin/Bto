import { Decimal } from '@tugeel/shared/money';
import type { BatchDetail, BatchWarehouse, OrderLine } from '../../sales';
import { batchMovementSlip, movementSlip } from './movement-slip';
import { renderSlip } from './slip-render';

// «Хөдөлгөөний баримт» of a warehouse's prepared part (ADR-0411).

const line = (id: number, warehouseId: number, ordered: string, picked: string | null) =>
  ({
    id,
    warehouseId,
    productName: `Туршилт бараа ${id}`,
    qtyBase: new Decimal(ordered),
    qtyPicked: picked === null ? null : new Decimal(picked),
    baseUnitName: 'ш',
  }) as unknown as OrderLine;

const ORDER = {
  id: 42,
  number: '20261227_0042',
  urgent: true,
  createdByName: 'Туршилт Худалдагч',
  note: null,
  lines: [
    line(1, 1, '24', '24'),
    line(2, 1, '48', '36'),
    line(3, 1, '6', '0'),
    line(4, 2, '5', '5'),
  ],
};
const INPUT = {
  order: ORDER,
  warehouse: { id: 1, name: 'Архины агуулах' },
  hallName: 'Үндсэн заал',
  at: new Date('2026-12-27T03:05:00Z'),
};
const BARS = { kind: 'barcode', text: '20261227_0042' };

describe('movement slip (ADR-0411)', () => {
  it('says what the warehouse prepared, with the door lock’s barcode', async () => {
    const blocks = movementSlip(INPUT) ?? [];
    const rows = blocks.flatMap((block) =>
      block.kind === 'row' ? [[block.left, block.right]] : [],
    );
    // The shorted line says what was ordered; nothing prepared and another warehouse's are left out.
    expect(rows).toEqual([
      ['', '24 ш'],
      ['Захиалсан тоо: 48', '36 ш'],
    ]);
    expect(blocks).toContainEqual(BARS);
    const said = blocks.flatMap((block) => (block.kind === 'text' ? [block.text] : []));
    expect(said).toContain('ЯАРАЛТАЙ');
    expect(said).toContain('Архины агуулах → Үндсэн заал');
    const plain = movementSlip({ ...INPUT, order: { ...ORDER, urgent: false } }) ?? [];
    expect(plain.some((block) => block.kind === 'text' && block.text === 'ЯАРАЛТАЙ')).toBe(false);
    expect((await renderSlip(blocks)).width).toBe(576);
  });

  it('draws whole-dot bars, on the narrow paper too', async () => {
    for (const width of [576, 384]) {
      const { grey, height } = await renderSlip([{ kind: 'barcode', text: BARS.text }], width);
      const middle = [
        ...grey.subarray(Math.floor(height / 2) * width, (Math.floor(height / 2) + 1) * width),
      ];
      expect(new Set(middle)).toEqual(new Set([0, 255]));
      // A quiet zone at both sides.
      expect(
        middle
          .slice(0, 8)
          .concat(middle.slice(-8))
          .every((dot) => dot === 255),
      ).toBe(true);
    }
  });

  it('is nothing when the warehouse prepared nothing', () => {
    expect(
      movementSlip({ ...INPUT, order: { ...ORDER, lines: [line(3, 1, '6', '0')] } }),
    ).toBeNull();
  });

  it('puts a batch’s goods under who ordered them, on one paper (ADR-0413)', async () => {
    const orders = [
      [1, 'Туршилт Оюунчимэг'],
      [2, 'Туршилт Болор'],
    ].map(([id, createdByName]) => ({
      id: Number(id),
      number: `20261227_000${id}`,
      createdById: Number(id) + 10,
      createdByName: String(createdByName),
    }));
    const product = (productId: number, shares: [number, string, string][]) => ({
      productId,
      productName: `Туршилт бараа ${productId}`,
      baseUnitName: 'ш',
      shares: shares.map(([orderId, qtyBase, qtyPicked]) => ({
        orderId,
        qtyBase: new Decimal(qtyBase),
        qtyPicked: new Decimal(qtyPicked),
      })),
    });
    const paper = (products: ReturnType<typeof product>[]) =>
      batchMovementSlip({
        batch: { id: 37, orders } as unknown as BatchDetail,
        warehouse: { warehouseName: 'Архины агуулах', products } as unknown as BatchWarehouse,
        hallName: 'Үндсэн заал',
        at: INPUT.at,
      });
    const blocks =
      paper([
        product(5, [
          [1, '6', '6'],
          [2, '4', '3'],
        ]),
        product(6, [
          [1, '2', '0'],
          [2, '1', '1'],
        ]),
      ]) ?? [];
    const said = blocks.flatMap((block) => (block.kind === 'text' ? [block.text] : []));
    expect(said[0]).toBe('Хөдөлгөөний баримт · Ачилт №37');
    expect(said.filter((text) => /^\d+\. /.test(text))).toEqual([
      '1. Туршилт Оюунчимэг',
      '1. Туршилт бараа 5',
      '2. Туршилт Болор',
      '1. Туршилт бараа 5',
      '2. Туршилт бараа 6',
    ]);
    expect(blocks).toContainEqual({
      kind: 'row',
      left: 'Захиалсан тоо: 4',
      right: '3 ш',
      px: 14.3,
    });
    expect(blocks).toContainEqual({ kind: 'barcode', text: '20261227_0001' });
    expect((await renderSlip(blocks)).width).toBe(576);
    expect(paper([product(5, [[1, '6', '0']])])).toBeNull();
  });
});
