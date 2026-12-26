import { NO_SHELF_CODE } from '@tugeel/shared/inventory';
import type { BatchPickInfo } from './batches-api';
import type { OrderCard } from './pipelines-api';

// «Ачилтаар бэлдэх» (ADR-0280): the board's batches, apart from the components.

export const BATCH_DRAG_TYPE = 'application/x-tugeel-batch';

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

/** How many of a batch's orders the board does not show, a filter leaving them out. */
export const hiddenOrders = (shown: readonly OrderCard[]) =>
  Math.max(0, (shown[0]?.batchOrders ?? 0) - shown.length);

/**
 * A warehouse's progress over the batch's orders: done when every order's part there is. The rows
 * stay once the goods were moved or sold: the warehouses' sheets are printed there too (owner
 * 2026-12-23).
 */
export function warehouseProgress(cards: readonly OrderCard[]) {
  const byWarehouse = new Map<
    number,
    { name: string; statuses: OrderCard['picks'][number]['status'][]; pickers: Set<string> }
  >();
  for (const card of cards) {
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

/** The code of the shelf proposed for a product in a warehouse; empty when it has none. */
export function shelfCodeOf(infos: readonly BatchPickInfo[], productId: number): string {
  const info = infos.find((entry) => entry.productId === productId);
  return info?.bins.find((bin) => bin.id === info.proposedBinId)?.code ?? '';
}

/**
 * Named, not the reader's own: Chrome has no Mongolian collation and falls back on its own
 * language, so a sheet printed on one PC ran in another order than the window on the next.
 */
const SHEET_COLLATOR = new Intl.Collator('en');

/**
 * A warehouse's products as its picking sheet lists them: shelf by shelf, then those without one,
 * by name — on paper and in «Бараа засах» alike, where the counts are typed down the sheet (owner
 * 2026-12-26). The common «Тавиургүй» is no place to walk to: goods there stand with those that
 * have no shelf, so stock running out between the print and the typing moves nothing.
 */
export function inSheetOrder<T extends { productId: number; productName: string }>(
  products: readonly T[],
  shelfOf: (productId: number) => string,
): T[] {
  const placed = products.map((product) => {
    const shelf = shelfOf(product.productId);
    return { product, shelf: shelf === NO_SHELF_CODE ? '' : shelf };
  });
  return placed
    .sort(
      (a, b) =>
        (a.shelf === '' ? 1 : 0) - (b.shelf === '' ? 1 : 0) ||
        SHEET_COLLATOR.compare(a.shelf, b.shelf) ||
        SHEET_COLLATOR.compare(a.product.productName, b.product.productName) ||
        a.product.productId - b.product.productId,
    )
    .map(({ product }) => product);
}
