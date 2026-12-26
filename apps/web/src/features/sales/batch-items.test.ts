import { NO_SHELF_CODE } from '@tugeel/shared/inventory';
import { describe, expect, it } from 'vitest';
import { hiddenOrders, inSheetOrder, shelfCodeOf, warehouseProgress } from './batch-items';
import type { OrderCard } from './pipelines-api';

const part = (warehouseId: number, status: 'OPEN' | 'PICKING' | 'DONE') => ({
  warehouseId,
  warehouseName: `W${String(warehouseId)}`,
  status,
  pickerName: null,
});
const card = (status: OrderCard['status'], picks: OrderCard['picks']) =>
  ({ status, picks }) as OrderCard;

describe('warehouseProgress', () => {
  it('joins the orders by warehouse', () => {
    const rows = warehouseProgress([
      card('PICKING', [part(1, 'DONE'), part(2, 'OPEN')]),
      card('PICKING', [part(1, 'DONE'), part(2, 'DONE')]),
    ]);
    expect(rows.map((row) => [row.warehouseId, row.status])).toEqual([
      [1, 'DONE'],
      [2, 'PICKING'],
    ]);
  });

  it('keeps the warehouses once the goods were moved, so their sheets still print', () => {
    const rows = warehouseProgress([card('DELIVERED', [part(1, 'DONE'), part(2, 'DONE')])]);
    expect(rows.map((row) => row.warehouseId)).toEqual([1, 2]);
  });
});

describe('hiddenOrders', () => {
  it('are those of the batch that a filter leaves out, and count in how far it is', () => {
    const batchRest = [card('PICKING', [part(1, 'OPEN'), part(2, 'OPEN')])];
    const shown = [{ ...card('PACKED', [part(1, 'DONE')]), batchRest }];
    expect(hiddenOrders(shown)).toBe(batchRest);
    const whole = [...shown, ...hiddenOrders(shown)];
    expect(warehouseProgress(whole).map((row) => [row.warehouseId, row.status])).toEqual([
      [1, 'PICKING'],
      [2, 'OPEN'],
    ]);
    expect(hiddenOrders([])).toEqual([]);
  });
});

describe('the order of a picking sheet', () => {
  const product = (productId: number, productName: string) => ({ productId, productName });
  const names = (products: { productName: string }[]) => products.map((entry) => entry.productName);

  it('goes by shelf, then by name: Latin names first, whatever the PC speaks', () => {
    const products = [
      product(1, 'Чихэр'),
      product(2, 'Zero Cola 1.5л'),
      product(3, 'Архи 0.5л'),
      product(4, 'Coca-Cola 0.5л'),
      product(5, 'Өргөст хэмх'),
      product(6, 'Ус 1л'),
    ];
    expect(names(inSheetOrder(products, () => ''))).toEqual([
      'Coca-Cola 0.5л',
      'Zero Cola 1.5л',
      'Архи 0.5л',
      'Өргөст хэмх',
      'Ус 1л',
      'Чихэр',
    ]);
    // Those that stand on a shelf come first, walked shelf by shelf.
    const shelves = new Map([
      [1, 'A-01'],
      [4, 'B-02'],
      [6, 'A-01'],
    ]);
    expect(names(inSheetOrder(products, (id) => shelves.get(id) ?? ''))).toEqual([
      'Ус 1л',
      'Чихэр',
      'Coca-Cola 0.5л',
      'Zero Cola 1.5л',
      'Архи 0.5л',
      'Өргөст хэмх',
    ]);
  });

  it('keeps a product in its place when its stock runs out', () => {
    const products = [product(1, 'Боов'), product(2, 'Айраг'), product(3, 'Гурил')];
    const inStock = names(inSheetOrder(products, () => NO_SHELF_CODE));
    expect(inStock).toEqual(['Айраг', 'Боов', 'Гурил']);
    // «Гурил» sold out since the sheet was printed: no shelf is proposed for it any more.
    expect(names(inSheetOrder(products, (id) => (id === 3 ? '' : NO_SHELF_CODE)))).toEqual(inStock);
  });

  it('tells products of one name apart by their ids and leaves its input alone', () => {
    const products = [product(9, 'Ус'), product(4, 'Ус')];
    expect(inSheetOrder(products, () => '').map((entry) => entry.productId)).toEqual([4, 9]);
    expect(products.map((entry) => entry.productId)).toEqual([9, 4]);
  });

  it('reads the code of the proposed shelf', () => {
    const infos = [
      {
        productId: 1,
        proposedBinId: 7,
        bins: [
          { id: 6, code: 'A-01', onHand: '1' },
          { id: 7, code: 'B-02', onHand: '9' },
        ],
      },
      { productId: 2, proposedBinId: null, bins: [] },
    ];
    expect([1, 2, 3].map((id) => shelfCodeOf(infos, id))).toEqual(['B-02', '', '']);
  });
});
