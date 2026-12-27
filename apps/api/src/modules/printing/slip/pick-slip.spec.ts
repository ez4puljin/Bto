import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Decimal } from '@tugeel/shared/money';
import {
  defaultDocumentLayout,
  type DocumentBlock,
  type DocumentLayout,
} from '@tugeel/shared/sales';
import type { BatchDetail, OrderDetail, OrderLine } from '../../sales';
import { labelPng } from '../label/label-render';
import { batchSlip, orderSlip, testSlip } from './pick-slip';
import { renderSlip, type SlipBlock } from './slip-render';

// A warehouse's picking slip (ADR-0410): its own lines alone, by the order's template, and drawn
// for the roll. Sample PNGs go to the repository's git-ignored tmp/slips/ for a person to look at.

const SAMPLES = join(__dirname, '../../../../../../tmp/slips');
const AT = new Date('2026-12-27T03:05:00Z');
const WAREHOUSE = { id: 1, name: 'Архины агуулах' };

const line = (
  id: number,
  warehouseId: number,
  name: string,
  qty: string,
  unit: string,
  base: string,
) =>
  ({
    id,
    warehouseId,
    productName: name,
    productSku: `10${id}007`,
    qty: new Decimal(qty),
    unitName: unit,
    qtyBase: new Decimal(base),
    baseUnitName: 'ш',
    qtyPicked: null,
    freeQtyBase: null,
  }) as unknown as OrderLine;

const ORDER = {
  id: 41,
  number: 'ЗХ-261227-0041',
  customerName: 'Мөрөн «Номин Од» хүнсний дэлгүүр',
  contactName: 'Болдоо',
  contactPhone: '99112233',
  fulfilment: 'DELIVERY',
  deliveryDate: '2026-12-28',
  addressText: '8-р баг, төв замын урд',
  paymentMethod: 'CREDIT',
  createdByName: 'Туршилт Борлуулагч',
  note: 'Өглөө 10 цагаас өмнө',
  lines: [
    line(1, 1, 'Архи «Туршилт» Алтан тариа 0.75л /6ш/ бэлгийн хайрцагтай', '4', 'хайрцаг', '24'),
    line(2, 2, 'Ундаа Туршилт 1.5л', '10', 'боодол', '60'),
    line(3, 1, 'Шар айраг Туршилт 0.5л лааз', '12', 'боодол', '288'),
  ],
} as unknown as OrderDetail;

const texts = (blocks: readonly SlipBlock[]) =>
  blocks
    .map((block) =>
      block.kind === 'text'
        ? block.text
        : block.kind === 'row'
          ? `${block.left} | ${block.right}`
          : '',
    )
    .filter(Boolean);

async function sample(name: string, blocks: readonly SlipBlock[], widthDots = 576) {
  const bitmap = await renderSlip(blocks, widthDots);
  mkdirSync(SAMPLES, { recursive: true });
  writeFileSync(join(SAMPLES, `${name}.png`), await labelPng(bitmap));
  return bitmap;
}

describe('picking slip (ADR-0410)', () => {
  it('holds one warehouse’s lines with the store and the warehouse on top', async () => {
    const blocks = orderSlip({ order: ORDER, warehouse: WAREHOUSE, layout: null, at: AT });
    const said = texts(blocks ?? []);
    expect(said[0]).toBe(ORDER.customerName);
    expect(said[1]).toContain(WAREHOUSE.name);
    expect(said.join('\n')).toContain('ЗХ-261227-0041');
    expect(said.join('\n')).toContain('Архи «Туршилт»');
    expect(said.join('\n')).toContain('Шар айраг Туршилт');
    expect(said.join('\n')).not.toContain('Ундаа');
    expect(said).toContain('101007 | 4 хайрцаг');
    // The order's facts and a line to write on stay off the roll (owner 2026-12-27).
    for (const off of ['2026-12-28', '8-р баг', 'Болдоо', 'Борлуулагч', '10 цагаас', 'Бэлдсэн']) {
      expect(said.join('\n')).not.toContain(off);
    }

    const bitmap = await sample('order', blocks ?? []);
    expect(bitmap.width).toBe(576);
    // Nothing is drawn over the paper's edges, and the text is there.
    const edges = [...Array(bitmap.height).keys()].flatMap((y) => [
      bitmap.grey[y * 576] ?? 0,
      bitmap.grey[y * 576 + 575] ?? 0,
    ]);
    expect(edges.every((value) => value === 255)).toBe(true);
    expect(bitmap.grey.filter((value) => value < 128).length).toBeGreaterThan(10_000);
    const narrow = await sample('order-58mm', blocks ?? [], 384);
    expect(narrow.width).toBe(384);
  });

  it('is nothing for a warehouse the order has no goods of', () => {
    expect(
      orderSlip({ order: ORDER, warehouse: { id: 9, name: 'Ахуй' }, layout: null, at: AT }),
    ).toBeNull();
  });

  it('follows the pipeline’s template: its columns and texts', () => {
    const pick = defaultDocumentLayout('PICK_LIST');
    const layout: DocumentLayout = {
      ...pick,
      blocks: pick.blocks.map((block): DocumentBlock =>
        block.type === 'LINES'
          ? {
              ...block,
              columns: block.columns.map((column) => ({
                ...column,
                on: column.key === 'NO' || (column.on && column.key !== 'SKU'),
              })),
            }
          : block,
      ),
    };
    const said = texts(
      orderSlip({ order: ORDER, warehouse: WAREHOUSE, layout, at: AT }) ?? [],
    ).join('\n');
    expect(said).toContain('1. Архи «Туршилт»');
    expect(said).toContain('2. Шар айраг');
    expect(said).not.toContain('101007');
  });

  it('draws a batch’s sheet with each product once and every orderer’s share', async () => {
    const batch = {
      id: 7,
      pipelineName: 'Орон нутаг',
      stageName: 'Бэлдэх захиалга',
      orders: [
        { id: 41, number: 'ЗХ-261227-0041', customerName: 'Номин Од', createdByName: null },
        { id: 42, number: 'ЗХ-261227-0042', customerName: 'Хөвсгөл хүнс', createdByName: 'Болдоо' },
      ],
      warehouses: [],
    } as unknown as BatchDetail;
    const warehouse = {
      warehouseId: 1,
      warehouseName: WAREHOUSE.name,
      orderIds: [41, 42],
      products: [
        {
          productId: 5,
          productName: 'Архи «Туршилт» Алтан тариа 0.75л',
          productSku: '101007',
          baseUnitName: 'ш',
          qtyBase: new Decimal('1236'),
          qtyPicked: null,
          shares: [
            { orderId: 41, qtyBase: new Decimal('36'), qtyPicked: null },
            { orderId: 42, qtyBase: new Decimal('1200'), qtyPicked: new Decimal('1000') },
          ],
        },
      ],
    } as unknown as BatchDetail['warehouses'][number];
    const blocks = batchSlip({ batch, warehouse, shelfOf: () => '', at: AT });
    const said = texts(blocks).join('\n');
    expect(said).toContain('101007 | 1,236 ш');
    expect(said).toContain('36 ш');
    expect(said).toContain('1,000 ш');
    // The signature at the foot stays, the products' own lines to write on do not.
    expect(said).not.toMatch(/Бэлдсэн: _{6}(?!_)/);
    await sample('batch', blocks);
  });

  it('says on the test slip whose lists come to the printer', async () => {
    const blocks = testSlip({ name: 'Архины агуулах 80 мм', warehouses: [WAREHOUSE] }, AT);
    expect(texts(blocks)).toContain(`• ${WAREHOUSE.name}`);
    await sample('test', blocks);
  });
});
