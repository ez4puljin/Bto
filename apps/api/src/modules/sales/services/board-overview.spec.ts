import { overviewOf, type OverviewOrder } from './board-overview';

const TODAY = '2026-12-23';
const at = (text: string) => new Date(`${text}+08:00`);
const NOW = at('2026-12-23T12:00:00');
const order = (id: number, fields: Partial<OverviewOrder> = {}): OverviewOrder => ({
  id,
  number: `20261223_${String(id).padStart(4, '0')}`,
  pipelineId: 1,
  stageId: 10,
  status: 'CONFIRMED',
  customerId: 1,
  deliveryDate: TODAY,
  urgent: false,
  promisedAt: null,
  createdAt: at('2026-12-23T08:00:00'),
  confirmedAt: at('2026-12-23T09:00:00'),
  ...fields,
});

describe('overviewOf', () => {
  it('counts each board by the orders’ status and keeps a board without orders', () => {
    const { pipelines } = overviewOf(
      [1, 2],
      [
        order(1, { status: 'DRAFT', confirmedAt: null }),
        order(2),
        order(3, {
          status: 'PICKING',
          deliveryDate: '2026-12-22',
          confirmedAt: at('2026-12-22T11:00:00'),
        }),
        order(4, { status: 'PACKED', deliveryDate: '2026-12-20' }),
        order(5, { pipelineId: 99 }),
      ],
      [],
      NOW,
    );
    expect(pipelines).toEqual([
      {
        id: 1,
        waiting: 2,
        unconfirmed: 1,
        preparing: 1,
        ready: 1,
        late: 1,
        oldestAt: at('2026-12-22T11:00:00'),
        warehouses: [],
      },
      {
        id: 2,
        waiting: 0,
        unconfirmed: 0,
        preparing: 0,
        ready: 0,
        late: 0,
        oldestAt: null,
        warehouses: [],
      },
    ]);
  });

  it('counts a warehouse’s unfinished parts and since when the oldest waits', () => {
    const { pipelines } = overviewOf(
      [1],
      [
        order(1, { status: 'PICKING', confirmedAt: at('2026-12-22T18:00:00') }),
        order(2, { promisedAt: at('2026-12-23T11:00:00') }),
      ],
      [
        { orderId: 1, warehouseId: 7, status: 'PICKING' },
        { orderId: 1, warehouseId: 8, status: 'DONE' },
        { orderId: 2, warehouseId: 7, status: 'OPEN' },
      ],
      NOW,
    );
    expect(pipelines[0]?.warehouses).toEqual([
      { warehouseId: 7, open: 1, picking: 1, late: 1, oldestAt: at('2026-12-22T18:00:00') },
    ]);
  });

  it('lists whom to prepare first by when they are due, then by the longest wait', () => {
    const { nextIds, watchIds } = overviewOf(
      [1],
      [
        order(1, { deliveryDate: '2026-12-24', confirmedAt: at('2026-12-20T09:00:00') }),
        order(2),
        order(3, { confirmedAt: at('2026-12-23T07:00:00') }),
        order(4, { status: 'PICKING' }),
        order(5, { status: 'PACKED' }),
      ],
      [],
      NOW,
    );
    expect(nextIds).toEqual([3, 2, 1]);
    expect(watchIds).toEqual([4]);
  });

  it('puts the urgent first, then the promised hours before the rest', () => {
    const { nextIds } = overviewOf(
      [1],
      [
        order(1),
        order(2, { promisedAt: at('2026-12-23T18:00:00') }),
        order(3, { deliveryDate: '2026-12-30', urgent: true }),
        order(4, { promisedAt: at('2026-12-24T12:00:00') }),
      ],
      [],
      NOW,
    );
    expect(nextIds).toEqual([3, 2, 1, 4]);
  });

  it('does not count yesterday’s order late before its 24 hours, nor one for a later day', () => {
    const late = (fields: Partial<OverviewOrder>) =>
      overviewOf([1], [order(1, fields)], [], NOW).pipelines[0]?.late;
    expect(late({ deliveryDate: '2026-12-22', confirmedAt: at('2026-12-22T17:00:00') })).toBe(0);
    expect(late({ deliveryDate: '2026-12-22', confirmedAt: at('2026-12-22T11:00:00') })).toBe(1);
    expect(late({ deliveryDate: '2026-12-25', confirmedAt: at('2026-12-20T11:00:00') })).toBe(0);
    expect(late({ promisedAt: at('2026-12-23T11:59:00') })).toBe(1);
  });
});
