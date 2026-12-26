import type { CardSort } from '@tugeel/shared/sales';
import { describe, expect, it } from 'vitest';
import { cardOf } from '@/test/sales-fixtures';
import type { OrderCard, StageCards } from './pipelines-api';
import { compareCards, withCardsMoved } from './stage-cards';

const column = (stageId: number, cards: OrderCard[], more = 0): StageCards => ({
  stageId,
  count: cards.length + more,
  total: String(cards.reduce((sum, card) => sum + Number(card.total ?? 0), 0)),
  cards,
});
const at = '2026-12-26T05:00:00.000Z';

describe('withCardsMoved: the columns the moment a move is answered (ADR-0404)', () => {
  const columns = [
    // Twelve more on the server than the board shows.
    column(1, [cardOf(13, { total: '300' }), cardOf(12), cardOf(11, { total: '100.50' })], 12),
    column(2, [cardOf(14, { total: '400' }), cardOf(10)]),
    column(3, [cardOf(9)]),
  ];

  it('puts the cards into their new column in its order, the counts and sums with them', () => {
    const [from, to, other] = withCardsMoved(columns, {
      orderIds: [11, 13],
      stageId: 2,
      changed: { status: 'CONFIRMED', stageEnteredAt: at },
      sort: 'NEWEST',
    });
    expect(from).toMatchObject({ count: 13, total: '0.00' });
    expect(from?.cards.map((card) => card.id)).toEqual([12]);
    expect(to).toMatchObject({ count: 4, total: '800.50' });
    expect(to?.cards.map((card) => card.id)).toEqual([14, 13, 11, 10]);
    expect(to?.cards[1]).toMatchObject({ status: 'CONFIRMED', stageEnteredAt: at });
    // Untouched columns stay the very same: their cards are not drawn again.
    expect(other).toBe(columns[2]);
  });

  it('takes a card off the board that went to another pipeline', () => {
    const moved = withCardsMoved(columns, {
      orderIds: [9],
      stageId: 77,
      changed: { stageEnteredAt: at },
      sort: 'NEWEST',
    });
    expect(moved.map((entry) => entry.count)).toEqual([15, 2, 0]);
  });

  it('changes nothing when the card is not there', () => {
    const change = { orderIds: [99], stageId: 2, changed: { stageEnteredAt: at } };
    expect(withCardsMoved(columns, { ...change, sort: 'NEWEST' })).toBe(columns);
    // Nor when it stands there already, as the server's own reading may have put it.
    expect(withCardsMoved(columns, { ...change, orderIds: [10], sort: 'NEWEST' })).toBe(columns);
  });
});

describe('compareCards: a column’s own order, as the server gives it', () => {
  const cards = [
    cardOf(1, { deliveryDate: '2026-12-28', total: '50', stageEnteredAt: '2026-12-26T03:00:00Z' }),
    cardOf(2, { deliveryDate: '2026-12-27', total: null, stageEnteredAt: '2026-12-26T01:00:00Z' }),
    cardOf(3, { deliveryDate: '2026-12-28', total: '900', stageEnteredAt: '2026-12-26T02:00:00Z' }),
    cardOf(4, { deliveryDate: '2026-12-29', total: '50', stageEnteredAt: '2026-12-26T01:00:00Z' }),
  ];
  it.each<[CardSort, number[]]>([
    ['NEWEST', [4, 3, 2, 1]],
    ['OLDEST', [1, 2, 3, 4]],
    ['DELIVERY', [2, 3, 1, 4]],
    // A draft without prices stands last.
    ['TOTAL', [3, 4, 1, 2]],
    ['WAITING', [4, 2, 3, 1]],
  ])('%s', (sort, ids) => {
    expect([...cards].sort(compareCards(sort)).map((card) => card.id)).toEqual(ids);
  });

  it('puts the urgent first in every sort, until they are sold (ADR-0409)', () => {
    const marked = [
      cardOf(1, { status: 'CONFIRMED', urgent: true }),
      cardOf(2, { status: 'INVOICED', urgent: true }),
      cardOf(3, { status: 'CONFIRMED' }),
    ];
    const ids = [...marked].sort(compareCards('NEWEST')).map((card) => card.id);
    expect(ids).toEqual([1, 3, 2]);
  });
});
