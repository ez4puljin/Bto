import {
  isUrgentNow,
  orderDueAt,
  type OrderStatus,
  type PickStatus,
  PREPARED_FOR_STATUSES,
} from '@tugeel/shared/sales';

/** How many orders each of the two work lists of the overview shows. */
export const OVERVIEW_ORDERS = 10;

/** Entered or reserved, no warehouse has begun it yet. */
export const WAITING_STATUSES: readonly OrderStatus[] = [
  'DRAFT',
  'SUBMITTED',
  'APPROVAL_PENDING',
  'CONFIRMED',
];

/** What the overview counts: every order from its entry until it is sold, moved or cancelled. */
export const OVERVIEW_STATUSES = PREPARED_FOR_STATUSES;

/** An unfinished order as the overview reads it. */
export interface OverviewOrder {
  id: number;
  number: string | null;
  pipelineId: number;
  stageId: number;
  status: OrderStatus;
  customerId: number;
  /** YYYY-MM-DD, the Ulaanbaatar day the goods are expected. */
  deliveryDate: string;
  urgent: boolean;
  promisedAt: Date | null;
  createdAt: Date;
  confirmedAt: Date | null;
}

/** A warehouse's part of an unfinished order (ADR-0126 #2). */
export interface OverviewPart {
  orderId: number;
  warehouseId: number;
  status: PickStatus;
}

/** A warehouse's unfinished goods on one board. */
export interface WarehouseLoad {
  warehouseId: number;
  /** Parts nobody has taken. */
  open: number;
  /** Parts a keeper is picking. */
  picking: number;
  /** Of both: parts of late orders. */
  late: number;
  /** When the longest-waiting of those orders was confirmed. */
  oldestAt: Date;
}

/** One board's (pipeline's) numbers. */
export interface PipelineLoad {
  id: number;
  waiting: number;
  /** Of the waiting ones: not confirmed yet, so nothing is reserved and no keeper sees them. */
  unconfirmed: number;
  preparing: number;
  ready: number;
  /** Waiting or being prepared after they were due (`orderDueAt`, ADR-0409). */
  late: number;
  /** Since when the longest-waiting unprepared order waits; null when there is none. */
  oldestAt: Date | null;
  warehouses: WarehouseLoad[];
}

export interface BoardOverview {
  pipelines: PipelineLoad[];
  /** Whom to prepare first: the urgent, then the soonest due, then the longest wait. */
  nextIds: number[];
  /** Being prepared, the ones to look after first in the same order. */
  watchIds: number[];
}

/** Since when an order waits for its goods: its confirmation, or its entry while unconfirmed. */
export function waitingSince(order: Pick<OverviewOrder, 'confirmedAt' | 'createdAt'>): Date {
  return order.confirmedAt ?? order.createdAt;
}

const earlier = (a: Date | null, b: Date): Date => (a === null || b < a ? b : a);

/** What the order of the work is decided by (ADR-0409). */
type Ranked = Pick<
  OverviewOrder,
  'id' | 'status' | 'urgent' | 'promisedAt' | 'deliveryDate' | 'createdAt' | 'confirmedAt'
>;

/**
 * The order the work is done in (ADR-0409), the lead's lists and the keepers' alike: the urgent
 * ones, then by when they are due, then by how long they wait.
 */
export function byUrgency(a: Ranked, b: Ranked): number {
  const urgent = isUrgentNow(a);
  if (urgent !== isUrgentNow(b)) return urgent ? -1 : 1;
  return (
    orderDueAt(a).getTime() - orderDueAt(b).getTime() ||
    waitingSince(a).getTime() - waitingSince(b).getTime() ||
    a.id - b.id
  );
}

/** Not prepared by the time it was due. */
export function isLate(order: Omit<Ranked, 'id' | 'urgent'>, now: Date): boolean {
  return (
    order.status !== 'PACKED' && OVERVIEW_STATUSES.includes(order.status) && orderDueAt(order) < now
  );
}

/**
 * The numbers of the lead's overview (ADR-0388), by the orders' own status rather than by the
 * stage their card sits on: boards name and order their stages as they like, and a card moved to
 * «Бэлдсэн» early still has a warehouse to wait for.
 */
export function overviewOf(
  pipelineIds: readonly number[],
  orders: readonly OverviewOrder[],
  parts: readonly OverviewPart[],
  now: Date,
): BoardOverview {
  const loads = new Map<number, PipelineLoad>(
    pipelineIds.map((id) => [
      id,
      {
        id,
        waiting: 0,
        unconfirmed: 0,
        preparing: 0,
        ready: 0,
        late: 0,
        oldestAt: null,
        warehouses: [],
      },
    ]),
  );
  const byId = new Map<number, OverviewOrder>();
  for (const order of orders) {
    const load = loads.get(order.pipelineId);
    if (!load) continue;
    byId.set(order.id, order);
    if (order.status === 'PACKED') {
      load.ready += 1;
      continue;
    }
    if (order.status === 'PICKING') load.preparing += 1;
    else {
      load.waiting += 1;
      if (order.status !== 'CONFIRMED') load.unconfirmed += 1;
    }
    if (isLate(order, now)) load.late += 1;
    load.oldestAt = earlier(load.oldestAt, waitingSince(order));
  }
  for (const part of parts) {
    const order = byId.get(part.orderId);
    if (!order || part.status === 'DONE') continue;
    const load = loads.get(order.pipelineId);
    if (!load) continue;
    let warehouse = load.warehouses.find((entry) => entry.warehouseId === part.warehouseId);
    if (!warehouse) {
      warehouse = {
        warehouseId: part.warehouseId,
        open: 0,
        picking: 0,
        late: 0,
        oldestAt: waitingSince(order),
      };
      load.warehouses.push(warehouse);
    }
    if (part.status === 'OPEN') warehouse.open += 1;
    else warehouse.picking += 1;
    if (isLate(order, now)) warehouse.late += 1;
    warehouse.oldestAt = earlier(warehouse.oldestAt, waitingSince(order));
  }
  const known = [...byId.values()].sort(byUrgency);
  const idsOf = (keep: (order: OverviewOrder) => boolean) =>
    known
      .filter(keep)
      .slice(0, OVERVIEW_ORDERS)
      .map((order) => order.id);
  return {
    pipelines: [...loads.values()],
    nextIds: idsOf((order) => WAITING_STATUSES.includes(order.status)),
    watchIds: idsOf((order) => order.status === 'PICKING'),
  };
}
