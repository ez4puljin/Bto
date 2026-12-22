import { overviewOf, type OverviewOrder } from './board-overview';

const TODAY = '2026-12-23';
const at = (text: string) => new Date(`${text}+08:00`);
const order = (id: number, fields: Partial<OverviewOrder> = {}): OverviewOrder => ({
  id,
  number: `20261223_${String(id).padStart(4, '0')}`,
  pipelineId: 1,
  stageId: 10,
  status: 'CONFIRMED',
  customerId: 1,
  deliveryDate: TODAY,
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
        order(3, { status: 'PICKING', deliveryDate: '2026-12-22' }),
        order(4, { status: 'PACKED', deliveryDate: '2026-12-20' }),
        order(5, { pipelineId: 99 }),
      ],
      [],
      TODAY,
    );
    expect(pipelines).toEqual([
      {
        id: 1,
        waiting: 2,
        unconfirmed: 1,
        preparing: 1,
        ready: 1,
        late: 1,
        oldestAt: at('2026-12-23T08:00:00'),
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
        order(2, { deliveryDate: '2026-12-22' }),
      ],
      [
        { orderId: 1, warehouseId: 7, status: 'PICKING' },
        { orderId: 1, warehouseId: 8, status: 'DONE' },
        { orderId: 2, warehouseId: 7, status: 'OPEN' },
      ],
      TODAY,
    );
    expect(pipelines[0]?.warehouses).toEqual([
      { warehouseId: 7, open: 1, picking: 1, late: 1, oldestAt: at('2026-12-22T18:00:00') },
    ]);
  });

  it('lists whom to prepare first by delivery day, then by the longest wait', () => {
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
      TODAY,
    );
    expect(nextIds).toEqual([3, 2, 1]);
    expect(watchIds).toEqual([4]);
  });
});
