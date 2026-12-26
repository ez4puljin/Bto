import { Decimal } from '@tugeel/shared/money';
import { type CardSort, isUrgentNow, type OrderStatus } from '@tugeel/shared/sales';
import type { OrderCard, StageCards } from './pipelines-api';

// The board's columns as they stand the moment a move is done, before the server's cards are read
// again (ADR-0404).

const byTime = (a: OrderCard, b: OrderCard) =>
  Date.parse(a.stageEnteredAt) - Date.parse(b.stageEnteredAt);

/**
 * The server's own order of a column (`sales-order-query.service.ts`): the urgent first (ADR-0409),
 * then the column's sort; newest first on a tie.
 */
export function compareCards(sort: CardSort): (a: OrderCard, b: OrderCard) => number {
  const inSort = compareIn(sort);
  return (a, b) => Number(isUrgentNow(b)) - Number(isUrgentNow(a)) || inSort(a, b);
}

function compareIn(sort: CardSort): (a: OrderCard, b: OrderCard) => number {
  const newest = (a: OrderCard, b: OrderCard) => b.id - a.id;
  switch (sort) {
    case 'OLDEST':
      return (a, b) => a.id - b.id;
    case 'DELIVERY':
      return (a, b) => a.deliveryDate.localeCompare(b.deliveryDate) || newest(a, b);
    case 'TOTAL':
      return (a, b) => {
        if (a.total === null || b.total === null) {
          return (a.total === null ? 1 : 0) - (b.total === null ? 1 : 0) || newest(a, b);
        }
        return new Decimal(b.total).cmp(a.total) || newest(a, b);
      };
    case 'WAITING':
      return (a, b) => byTime(a, b) || newest(a, b);
    case 'NEWEST':
      return newest;
  }
}

export interface CardMove {
  orderIds: readonly number[];
  /** The stage the cards went to; not among the columns when it is another pipeline's. */
  stageId: number;
  /** What the move changed on them. */
  changed: { status?: OrderStatus; stageEnteredAt: string };
  sort: CardSort;
}

/**
 * The columns with the moved cards taken out of their stages and put into the new one, counts and
 * totals with them. The very same array when none of the cards is on the board.
 */
export function withCardsMoved(columns: StageCards[], move: CardMove): StageCards[] {
  const ids = new Set(move.orderIds);
  const moved = columns.flatMap((column) =>
    column.stageId === move.stageId ? [] : column.cards.filter((card) => ids.has(card.id)),
  );
  if (moved.length === 0) return columns;
  const sum = (cards: readonly OrderCard[]) =>
    cards.reduce((total, card) => total.plus(card.total ?? 0), new Decimal(0));
  return columns.map((column) => {
    if (column.stageId === move.stageId) {
      return {
        ...column,
        count: column.count + moved.length,
        total: new Decimal(column.total).plus(sum(moved)).toFixed(2),
        cards: [...column.cards, ...moved.map((card) => ({ ...card, ...move.changed }))].sort(
          compareCards(move.sort),
        ),
      };
    }
    const leaving = column.cards.filter((card) => ids.has(card.id));
    if (leaving.length === 0) return column;
    return {
      ...column,
      count: column.count - leaving.length,
      total: new Decimal(column.total).minus(sum(leaving)).toFixed(2),
      cards: column.cards.filter((card) => !ids.has(card.id)),
    };
  });
}
