import { describe, expect, it } from 'vitest';
import { warehouseProgress } from './batch-items';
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
