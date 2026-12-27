import type { components } from '@tugeel/api-client';
import { SYSTEM_ROLE_PERMISSIONS } from '@tugeel/shared/auth';
import { warehouses } from '@/test/inventory-fixtures';
import { ADMIN_ME, json, type Me, problem } from '@/test/render-app';

/**
 * Shared data of the sales boards' tests: the office, one board with two pipelines, a pipeline of
 * four stages (plain, reserving, picking, cancelling) with a card in three of them.
 */
type Schemas = components['schemas'];
export const STAMP = '2026-10-15T02:00:00.000Z';

export const OFFICE_ME: Me = {
  ...ADMIN_ME,
  id: 3,
  username: 'office',
  fullName: 'Оффис Сараа',
  permissions: [...SYSTEM_ROLE_PERMISSIONS.OFFICE],
  roles: [{ id: 2, code: 'OFFICE', name: null, isSystem: true }],
};

export const summary = (id: number, name: string): Schemas['SalesPipelineSummary'] => ({
  id,
  boardId: 1,
  name,
  position: id,
  visibility: 'PUBLIC',
  ownOrdersOnly: false,
  kind: 'SALES',
  archivedAt: null,
  createdAt: STAMP,
  createdByName: 'Админ',
  canManage: false,
});
export const TREE: Schemas['SalesBoard'][] = [
  {
    id: 1,
    name: 'Хөвсгөл',
    branchId: null,
    position: 0,
    archivedAt: null,
    pipelines: [summary(10, 'Бөөний борлуулалт'), summary(11, 'Орон нутаг')],
  },
];
export const stage = (
  id: number,
  name: string,
  fields: Partial<Schemas['SalesStage']> = {},
): Schemas['SalesStage'] => ({
  id,
  pipelineId: 10,
  name,
  position: id,
  action: 'NONE',
  printPickList: false,
  printDeliveryNote: false,
  ebarimt: false,
  ebarimtBuyer: 'CUSTOMER',
  cardSort: 'NEWEST',
  archivedAt: null,
  roles: { VIEW: [], EDIT: [], MOVE: [] },
  canView: true,
  canEdit: true,
  canMove: true,
  ...fields,
});
export const PIPELINE: Schemas['SalesPipeline'] = {
  id: 10,
  boardId: 1,
  name: 'Бөөний борлуулалт',
  position: 0,
  visibility: 'PUBLIC',
  ownOrdersOnly: false,
  transferWarehouseId: null,
  pickListTemplateId: null,
  deliveryNoteTemplateId: null,
  loadedStageId: null,
  printedStageId: null,
  pickingStageId: null,
  preparedStageId: null,
  keeperWarehouseId: null,
  kind: 'SALES',
  archivedAt: null,
  createdAt: STAMP,
  roles: { VIEW: [], MANAGE: [], ALL_ORDERS: [] },
  canManage: false,
  seesAll: true,
  stages: [
    stage(1, 'ХТ Захиалга'),
    stage(2, 'Нярав Хяналт', { action: 'CONFIRM', printPickList: true }),
    stage(3, 'Бэлдэх', { action: 'PICK', canMove: false }),
    stage(4, 'Цуцалсан', { action: 'CANCEL' }),
  ],
};
export const CARD: Schemas['SalesOrderCard'] = {
  id: 5,
  number: '20261015_0005',
  status: 'DRAFT',
  channel: 'ADMIN',
  customerId: 9,
  customerCode: '1001',
  customerName: 'Номин дэлгүүр',
  customerOverdue: null,
  fulfilment: 'DELIVERY',
  paymentMethod: 'CREDIT',
  deliveryDate: '2026-10-16',
  urgent: false,
  promisedAt: null,
  late: false,
  total: null,
  subtotal: null,
  discountTotal: null,
  lineCount: 1,
  createdByName: 'Оффис Сараа',
  note: null,
  autoReason: null,
  createdAt: STAMP,
  stageEnteredAt: STAMP,
  stock: 'RESERVED',
  picks: [],
  excluded: { count: 0, total: '0', lines: [] },
  loading: null,
  batchId: null,
  batchRest: [],
  preparedTotal: null,
};
export const CARDS: Schemas['SalesStageCards'][] = [
  { stageId: 1, count: 1, total: '0', cards: [CARD] },
  {
    stageId: 2,
    count: 1,
    total: '72000',
    cards: [
      {
        ...CARD,
        id: 6,
        number: '20261015_0006',
        status: 'CONFIRMED',
        paymentMethod: 'CASH',
        total: '72000',
      },
    ],
  },
  { stageId: 3, count: 0, total: '0', cards: [] },
  {
    stageId: 4,
    count: 1,
    total: '0',
    cards: [{ ...CARD, id: 7, number: '20261015_0007', status: 'CANCELLED' }],
  },
];
export const ORDER: Schemas['SalesOrderDetail'] = {
  id: 7,
  number: '20261015_0007',
  channel: 'ADMIN',
  status: 'CANCELLED',
  customerId: 9,
  customerCode: '1001',
  customerName: 'Номин дэлгүүр',
  customerOverdue: null,
  fulfilment: 'DELIVERY',
  deliveryDate: '2026-10-16',
  urgent: false,
  promisedAt: null,
  addressId: 50,
  addressText: 'Мөрөн, 3-р баг',
  addressLat: null,
  addressLng: null,
  contactName: null,
  contactPhone: null,
  paymentMethod: 'CASH',
  note: null,
  priceDate: null,
  subtotal: null,
  discountTotal: null,
  total: null,
  submittedAt: null,
  confirmedAt: null,
  cancelledAt: STAMP,
  cancelReason: 'Татгалзсан',
  boardId: 1,
  boardName: 'Хөвсгөл',
  pipelineId: 10,
  pipelineName: 'Бөөний борлуулалт',
  stageId: 4,
  stageName: 'Цуцалсан',
  stageEnteredAt: STAMP,
  pickedAt: null,
  deliveredAt: null,
  archivedAt: null,
  createdByName: 'Оффис Сараа',
  canEdit: true,
  createdAt: STAMP,
  updatedAt: STAMP,
  lines: [],
  events: [],
  picks: [],
  changes: [],
  excludedLines: [],
  loading: null,
  batchId: null,
  moves: [],
};

export const numberOf = (id: number) => `20261015_${String(id).padStart(4, '0')}`;

/** Another card of the board. */
export const cardOf = (
  id: number,
  fields: Partial<Schemas['SalesOrderCard']> = {},
): Schemas['SalesOrderCard'] => ({
  ...CARD,
  id,
  number: numberOf(id),
  // Not past, or every move would remind of it (owner 2026-12-08).
  deliveryDate: '2099-10-16',
  ...fields,
});

export const linePart: Schemas['SalesOrderPart'] = {
  productUnitId: 201,
  uomName: 'хайрцаг',
  basis: 'WAREHOUSE',
  qty: '1',
  factorSnapshot: '12',
  qtyBase: '12',
  listPrice: '12000',
  unitPrice: '12000',
  subtotal: '12000',
  discountAmount: '0',
  total: '12000',
  applied: [],
};

/** A line of an order's own page: a box of twelve. */
export const lineOf = (
  id: number,
  warehouseId: number,
  fields: Partial<Schemas['SalesOrderLine']> = {},
) =>
  ({
    id,
    lineNo: id,
    productId: 100 + id,
    productSku: `90${id}`,
    barcode: null,
    productName: `Цэвэр ус ${id}л`,
    productUnitId: 200 + id,
    unitName: 'хайрцаг',
    qty: '1',
    originalQty: '1',
    factorSnapshot: '12',
    qtyBase: '12',
    baseUnitName: 'ш',
    warehouseId,
    qtyApproved: '12',
    qtyBackordered: '0',
    qtyPicked: null,
    pickBinId: null,
    pickBinCode: null,
    qtyDelivered: null,
    subtotal: '12000',
    discountAmount: '0',
    total: '12000',
    parts: [linePart],
    ...fields,
  }) satisfies Schemas['SalesOrderLine'];

/** The whole order behind a card. */
export const orderOf = (card: Schemas['SalesOrderCard']): Schemas['SalesOrderDetail'] => ({
  ...ORDER,
  id: card.id,
  number: card.number,
  status: card.status,
  customerName: card.customerName,
  customerOverdue: card.customerOverdue,
  deliveryDate: card.deliveryDate,
  urgent: card.urgent,
  promisedAt: card.promisedAt,
  paymentMethod: card.paymentMethod,
  total: card.total,
  picks: card.picks.map((part) => ({
    orderId: card.id,
    pickerId: null,
    startedAt: null,
    doneAt: null,
    ...part,
  })),
  cancelledAt: null,
  cancelReason: null,
});

/** An order's part of a batch's product, still to be prepared. */
export const batchShare = (
  orderId: number,
  lineId: number,
  qtyBase: string,
  fields: Partial<Schemas['SalesBatchShare']> = {},
): Schemas['SalesBatchShare'] => ({
  orderId,
  lineId,
  qtyBase,
  qtyApproved: qtyBase,
  qtyPicked: null,
  qtyPickedBefore: null,
  qty: qtyBase,
  unitName: 'ш',
  freeQtyBase: null,
  ...fields,
});
export const batchProduct = (
  productId: number,
  productName: string,
  shares: Schemas['SalesBatchShare'][],
): Schemas['SalesBatchProduct'] => {
  const total = String(shares.reduce((sum, share) => sum + Number(share.qtyBase), 0));
  return {
    productId,
    productSku: `90${productId}`,
    productName,
    baseUnitName: 'ш',
    qtyBase: total,
    qtyApproved: total,
    qtyPicked: null,
    shares,
  };
};

export const ROW: Schemas['SalesOrderSummary'] = {
  id: 5,
  number: '20261015_0005',
  status: 'DRAFT',
  channel: 'ADMIN',
  customerId: 9,
  customerCode: '1001',
  customerName: 'Номин дэлгүүр',
  customerOverdue: null,
  fulfilment: 'DELIVERY',
  paymentMethod: 'CREDIT',
  deliveryDate: '2026-10-16',
  total: null,
  lineCount: 1,
  pipelineId: 10,
  pipelineName: 'Бөөний борлуулалт',
  stageId: 1,
  stageName: 'ХТ Захиалга',
  archivedAt: null,
  createdByName: 'Оффис Сараа',
  createdAt: STAMP,
};

/** The page's requests answered; `extra` answers more of them, or some of these its own way. */
export const boardRoutes = (
  extra: Record<string, (request: Request) => Response | Promise<Response>> = {},
) => ({
  'GET /api/v1/warehouses': warehouses,
  'GET /api/v1/sales-boards': () => json(TREE),
  'GET /api/v1/sales-boards/counts': () =>
    json([
      { pipelineId: 10, open: 2 },
      { pipelineId: 11, open: 0 },
    ]),
  'GET /api/v1/sales-pipelines/10': () => json(PIPELINE),
  'GET /api/v1/sales-pipelines/10/cards': () => json(CARDS),
  'GET /api/v1/sales-orders/7': () => json(ORDER),
  'GET /api/v1/sales-orders': () => json({ data: [ROW], nextCursor: null, total: 1 }),
  // What a printout reads, and what is told after a pick list's.
  'GET /api/v1/sales-orders/batch': (request: Request) =>
    json(
      (new URL(request.url).searchParams.get('ids') ?? '').split(',').map((text) => {
        const id = Number.parseInt(text, 10);
        return { ...ORDER, id, number: numberOf(id), status: 'CONFIRMED', total: '72000' };
      }),
    ),
  'POST /api/v1/sales-orders/pick-lists-printed': () => new Response(null, { status: 204 }),
  'GET /api/v1/printing/warehouses': () => json([]),
  ...extra,
});

/** What an order becomes in a stage of that action, when it is not there yet. */
const BECOMES: Partial<
  Record<Schemas['SalesStage']['action'], Schemas['SalesOrderCard']['status']>
> = { CONFIRM: 'CONFIRMED', SALE: 'INVOICED', TRANSFER: 'DELIVERED', CANCEL: 'CANCELLED' };

/**
 * A board that keeps its cards, as the server does: a move puts the card into the stage it names
 * and answers with the documents that stage prints.
 */
export function liveBoard(
  pipeline: Schemas['SalesPipeline'],
  columns: readonly Schemas['SalesStageCards'][],
) {
  let now = columns;
  const all = now.flatMap((column) => column.cards);
  const move = (id: number) => async (request: Request) => {
    const { stageId } = (await request.clone().json()) as Schemas['SalesOrderMoveRequest'];
    const to = pipeline.stages.find((entry) => entry.id === stageId);
    const card = now.flatMap((column) => column.cards).find((entry) => entry.id === id);
    if (!to || !card) return problem('NOT_FOUND', 404);
    // ADR-0129: a draft is confirmed on the way past the stage that does it.
    const onTheWay =
      card.status === 'DRAFT' &&
      pipeline.stages.some((entry) => entry.action === 'CONFIRM' && entry.position < to.position)
        ? 'CONFIRMED'
        : card.status;
    const moved = { ...card, status: BECOMES[to.action] ?? onTheWay };
    now = now.map((column) => {
      const others = column.cards.filter((entry) => entry.id !== id);
      const cards = column.stageId === to.id ? [moved, ...others] : others;
      return { ...column, cards, count: cards.length };
    });
    return json({
      order: { ...orderOf(moved), stageId: to.id, stageName: to.name },
      print: [
        ...(to.printPickList ? ['PICK_LIST'] : []),
        ...(to.printDeliveryNote ? ['DELIVERY_NOTE'] : []),
      ],
    });
  };
  return {
    /** What answers a card's move. */
    move,
    routes: {
      'GET /api/v1/sales-pipelines/10': () => json(pipeline),
      'GET /api/v1/sales-pipelines/10/cards': () => json(now),
      ...Object.fromEntries(
        all.map((card) => [`POST /api/v1/sales-orders/${card.id}/move`, move(card.id)] as const),
      ),
    },
    /** The numbers standing on a stage now. */
    on: (stageId: number) =>
      now.find((column) => column.stageId === stageId)?.cards.map((card) => card.number) ?? [],
  };
}
