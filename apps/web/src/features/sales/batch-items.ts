import type { BatchPickInfo } from './batches-api';
import type { OrderCard } from './pipelines-api';

/** The sheet's order, the server's slips' too (ADR-0410). */
export { inSheetOrder } from '@tugeel/shared/inventory';

// «Ачилтаар бэлдэх» (ADR-0280): the board's batches, apart from the components.

export const BATCH_DRAG_TYPE = 'application/x-tugeel-batch';

/** The board's column split: single cards and batches, each batch where its first card stands. */
export type ColumnItem =
  { kind: 'card'; card: OrderCard } | { kind: 'batch'; id: number; cards: OrderCard[] };

/** What was split before: a column read again without a change keeps its cards and its split. */
const splits = new WeakMap<readonly OrderCard[], ColumnItem[]>();

export function columnItems(cards: readonly OrderCard[]): ColumnItem[] {
  const known = splits.get(cards);
  if (known) return known;
  const items = split(cards);
  splits.set(cards, items);
  return items;
}

function split(cards: readonly OrderCard[]): ColumnItem[] {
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

const NO_ORDERS: OrderCard['batchRest'] = [];

/** The orders of a batch that the board does not show, a filter leaving them out. */
export const hiddenOrders = (shown: readonly OrderCard[]) => shown[0]?.batchRest ?? NO_ORDERS;

/**
 * A warehouse's progress over the batch's orders: done when every order's part there is. The rows
 * stay once the goods were moved or sold: the warehouses' sheets are printed there too (owner
 * 2026-12-23).
 */
export function warehouseProgress(orders: readonly Pick<OrderCard, 'picks'>[]) {
  const byWarehouse = new Map<
    number,
    { name: string; statuses: OrderCard['picks'][number]['status'][]; pickers: Set<string> }
  >();
  for (const order of orders) {
    for (const part of order.picks) {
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

/** The code of the shelf proposed for a product in a warehouse; empty when it has none. */
export function shelfCodeOf(infos: readonly BatchPickInfo[], productId: number): string {
  const info = infos.find((entry) => entry.productId === productId);
  return info?.bins.find((bin) => bin.id === info.proposedBinId)?.code ?? '';
}
