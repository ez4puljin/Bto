import type { OrderCard } from './pipelines-api';

// «Ачилтаар бэлдэх» (ADR-0280): the board's batches, apart from the components.

export const BATCH_DRAG_TYPE = 'application/x-tugeel-batch';
const PICKING: readonly OrderCard['status'][] = ['CONFIRMED', 'PICKING', 'PACKED'];

/** The board's column split: single cards and batches, each batch where its first card stands. */
export type ColumnItem =
  { kind: 'card'; card: OrderCard } | { kind: 'batch'; id: number; cards: OrderCard[] };

export function columnItems(cards: readonly OrderCard[]): ColumnItem[] {
  const items: ColumnItem[] = [];
  const batches = new Map<number, OrderCard[]>();
  for (const card of cards) {
    if (card.batchId === null) {
      items.push({ kind: 'card', card });
      continue;
    }
    const group = batches.get(card.batchId);
    if (group) {
      group.push(card);
      continue;
    }
    const fresh = [card];
    batches.set(card.batchId, fresh);
    items.push({ kind: 'batch', id: card.batchId, cards: fresh });
  }
  return items;
}

/** A warehouse's progress over the batch's orders: done when every order's part there is. */
export function warehouseProgress(cards: readonly OrderCard[]) {
  const byWarehouse = new Map<
    number,
    { name: string; statuses: OrderCard['picks'][number]['status'][]; pickers: Set<string> }
  >();
  for (const card of cards) {
    if (!PICKING.includes(card.status)) continue;
    for (const part of card.picks) {
      const entry = byWarehouse.get(part.warehouseId) ?? {
        name: part.warehouseName,
        statuses: [],
        pickers: new Set<string>(),
      };
      entry.statuses.push(part.status);
      if (part.pickerName) entry.pickers.add(part.pickerName);
      byWarehouse.set(part.warehouseId, entry);
    }
  }
  return [...byWarehouse.entries()].map(([warehouseId, entry]) => ({
    warehouseId,
    name: entry.name,
    pickers: [...entry.pickers].join(', '),
    status: entry.statuses.every((status) => status === 'DONE')
      ? ('DONE' as const)
      : entry.statuses.every((status) => status === 'OPEN')
        ? ('OPEN' as const)
        : ('PICKING' as const),
  }));
}
