import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { bodyOf, calls, list } from '@/test/inventory-fixtures';
import { stubPrinter } from '@/test/printer';
import { json, type Me, renderApp, signedIn } from '@/test/render-app';
import {
  boardRoutes,
  cardOf,
  numberOf,
  OFFICE_ME,
  orderOf,
  PIPELINE,
  ROW,
  stage,
  summary,
  TREE,
} from '@/test/sales-fixtures';

type Schemas = components['schemas'];
type Routes = Parameters<typeof boardRoutes>[0];
const { boards, batch: batchTexts, work } = mn.sales;

const HALL = 'Супермаркетын заал';
/** Beside the sales board 10: the transfer board 11, where the halls' own staff order. */
const HALLS: Schemas['SalesPipeline'] = {
  ...PIPELINE,
  id: 11,
  name: 'Агуулах → Заал',
  kind: 'TRANSFER',
  stages: [
    stage(1, 'Худалдагчийн захиалга'),
    stage(2, 'Бэлдсэн захиалга'),
    stage(3, 'Хөдөлгөөний баримт', { action: 'TRANSFER', printDeliveryNote: true }),
  ],
};
const ordered = (id: number, fields: Partial<Schemas['SalesOrderCard']> = {}) =>
  cardOf(id, {
    status: 'CONFIRMED',
    customerName: HALL,
    createdByName: 'Отгонбаяр',
    total: '10000',
    ...fields,
  });
const columns = (
  cards: Partial<Record<number, Schemas['SalesOrderCard'][]>>,
): Schemas['SalesStageCards'][] =>
  HALLS.stages.map(({ id }) => {
    const own = cards[id] ?? [];
    return { stageId: id, count: own.length, total: '0', cards: own };
  });
const DEBT = { amount: '250000', oldestDueDate: '2026-10-01' };
/** The first card's order: sent from the app «Зээл», which nobody pays by. */
const OPENED: Schemas['SalesOrderDetail'] = {
  ...orderOf(ordered(11)),
  pipelineId: 11,
  pipelineName: HALLS.name,
  stageId: 1,
  stageName: HALLS.stages[0]!.name,
};
const PAYMENT = mn.sales.order.paymentMethod;
/** No way of paying is named in what is shown. */
const expectNoPayment = (shown: HTMLElement) => {
  for (const name of [PAYMENT, ...Object.values(mn.sales.paymentMethods)]) {
    expect(shown).not.toHaveTextContent(name);
  }
};
const BOARD = columns({
  1: [ordered(12, { createdByName: 'Болормаа', customerOverdue: DEBT }), ordered(11)],
});

/** What the table shows of it: orders 11 and 12 waiting, a batch and an urgent order on their way. */
const waitingOf = (id: number, createdById: number, createdByName: string) => ({
  orderId: id,
  number: numberOf(id) ?? null,
  pipelineId: 11,
  urgent: false,
  late: false,
  promisedAt: null,
  createdById,
  createdByName,
  createdAt: '2026-12-28T01:00:00.000Z',
  note: null,
  unchosen: false,
  products: 3,
  warehouseIds: [1, 2],
});
const cellOf = (
  warehouseId: number,
  fields: Partial<Schemas['TransferCell']> = {},
): Schemas['TransferCell'] => ({
  warehouseId,
  status: 'OPEN',
  pickerNames: [],
  products: 4,
  short: 0,
  sent: false,
  doneAt: null,
  ...fields,
});
const DONE = { status: 'DONE', sent: true, doneAt: '2026-12-28T02:30:00.000Z' } as const;
const rowOf = (fields: Partial<Schemas['TransferRow']>): Schemas['TransferRow'] => ({
  batchId: null,
  pipelineId: 11,
  urgent: false,
  late: false,
  promisedAt: null,
  since: '2026-12-28T01:10:00.000Z',
  closedAt: null,
  orders: [],
  cells: [],
  canMove: true,
  finishStageId: null,
  ...fields,
});
const inRow = (id: number, createdById: number, createdByName: string) => ({
  id,
  number: numberOf(id) ?? null,
  status: 'CONFIRMED' as const,
  createdById,
  createdByName,
});
const TABLE: Schemas['TransferBoard'] = {
  halls: [
    { pipelineId: 11, name: 'Агуулах → Заал', canSend: true },
    { pipelineId: 12, name: 'Заалны архи', canSend: true },
  ],
  warehouses: [
    { id: 1, name: 'Төв агуулах' },
    { id: 2, name: 'Архины агуулах' },
    { id: 3, name: 'Усны агуулах' },
  ],
  waiting: [waitingOf(12, 7, 'Болормаа'), waitingOf(11, 8, 'Отгонбаяр')],
  open: [
    rowOf({
      urgent: true,
      orders: [inRow(21, 8, 'Отгонбаяр')],
      cells: [cellOf(1, { ...DONE, short: 1 }), cellOf(2)],
    }),
    rowOf({
      batchId: 77,
      orders: [inRow(31, 8, 'Отгонбаяр'), inRow(33, 7, 'Болормаа')],
      cells: [cellOf(1, { status: 'PICKING', pickerNames: ['Нярав Бат'] }), cellOf(2)],
    }),
    rowOf({
      batchId: 78,
      pipelineId: 12,
      orders: [inRow(41, 9, 'Сарангэрэл')],
      cells: [cellOf(2)],
    }),
  ],
  doneToday: [
    rowOf({
      batchId: 70,
      closedAt: '2026-12-28T03:00:00.000Z',
      orders: [inRow(5, 8, 'Отгонбаяр')],
      cells: [cellOf(1, DONE)],
    }),
  ],
};
const T = mn.sales.transferBoard;
const LEAD: Me = {
  ...OFFICE_ME,
  permissions: [...OFFICE_ME.permissions, 'sales.boards.overview'],
};
const paperOf = (over: Partial<Schemas['TransferPaper']>): Schemas['TransferPaper'] => ({
  id: 1,
  kind: 'PICK_LIST',
  orderId: 31,
  orderNumber: numberOf(31) ?? null,
  batchId: 77,
  orders: 2,
  pipelineId: 11,
  urgent: false,
  warehouseId: 2,
  warehouseName: 'Архины агуулах',
  hallName: 'Агуулах → Заал',
  orderedByName: null,
  target: 'WAREHOUSE',
  state: 'printed',
  closed: false,
  createdAt: '2026-12-28T01:10:00.000Z',
  printedAt: null,
  ...over,
});

/** A warehouse's part of an order. */
const part = (warehouseId: number, warehouseName: string, status: 'OPEN' | 'DONE') => ({
  warehouseId,
  warehouseName,
  status,
  pickerName: null,
});
const BATCH: Schemas['SalesBatch'] = {
  id: 77,
  pipelineId: 11,
  pipelineName: null,
  stageId: 3,
  stageName: null,
  createdByName: null,
  createdAt: '2026-12-26T06:00:00Z',
  dissolvedAt: null,
  orders: [],
  warehouses: [],
};
const BATCH_NAME = batchTexts.title.replace('{{id}}', '77');
const nextOfBatch = (stageName: string) =>
  boards.next.label.replace('{{stage}}', stageName).replace('{{name}}', BATCH_NAME);

async function openBoard(
  extra: Routes = {},
  search = '',
  me = OFFICE_ME,
  /** A sales board's cards stand on stages, a transfer board's orders on the table. */
  kind: Schemas['SalesPipeline']['kind'] = 'TRANSFER',
) {
  const fetchMock = signedIn(
    me,
    boardRoutes({
      'GET /api/v1/sales-boards': () =>
        json([
          {
            ...TREE[0]!,
            pipelines: [summary(10, PIPELINE.name), { ...summary(11, HALLS.name), kind }],
          },
        ]),
      'GET /api/v1/sales-pipelines/11': () => json({ ...HALLS, kind }),
      'GET /api/v1/sales-boards/transfers': () => json(TABLE),
      'GET /api/v1/sales-pipelines/11/cards': () => json(BOARD),
      'GET /api/v1/sales-pipelines/11/authors': () =>
        json([
          { id: 7, name: 'Болормаа', orders: 1 },
          { id: 8, name: 'Отгонбаяр', orders: 1 },
          { id: 9, name: 'Сарангэрэл', orders: 0 },
        ]),
      ...extra,
    }),
  );
  const { router } = renderApp(`/sales/boards?pipeline=11${search}`, fetchMock);
  await (kind === 'TRANSFER'
    ? search.includes('window=urgent')
      ? screen.findByRole('table', { name: T.windows.URGENT })
      : screen.findByRole('region', { name: T.waiting.title })
    : screen.findAllByRole('article'));
  const asked = (pipelineId: number) =>
    Object.fromEntries(
      new URL(
        calls(fetchMock, 'GET', `/api/v1/sales-pipelines/${pipelineId}/cards`).at(-1)?.url ??
          'http://none/',
      ).searchParams,
    );
  return { fetchMock, asked, router, user: userEvent.setup() };
}
const pill = () => screen.findByRole('combobox', { name: work.author });
const offered = (select: HTMLElement) =>
  within(select)
    .getAllByRole('option')
    .map((option) => option.textContent);

/** A window's tab of the transfer board. */
const windowTab = (window: 'LOAD' | 'URGENT') =>
  within(screen.getByRole('navigation', { name: T.windows.label })).getByRole('link', {
    name: new RegExp(`^${T.windows[window]}`),
  });
const rowName = (name: string) => T.openRow.replace('{{name}}', name);
const send = (count: number) => T.waiting.send.replace('{{count}}', String(count));
const cell = (name: string, warehouse: string, state: keyof typeof T.states) =>
  screen.getByRole('button', {
    name: T.openCell
      .replace('{{name}}', name)
      .replace('{{warehouse}}', warehouse)
      .replace('{{state}}', T.states[state]),
  });
/** A warehouse of a batch, as its sheet names it. */
const sheetOf = (warehouseId: number, warehouseName: string) => ({
  warehouseId,
  warehouseName,
  status: 'OPEN' as const,
  pickerNames: [],
  orderIds: [31, 33],
});

describe('a transfer board (owner 2026-12-26)', () => {
  it('is narrowed by who entered the orders, and another board is not', async () => {
    const { router, user } = await openBoard();
    const select = await pill();
    // Everybody with an unfinished order on the table, by name.
    expect(offered(select)).toEqual([
      work.allAuthors,
      'Болормаа (2)',
      'Отгонбаяр (2)',
      'Сарангэрэл (1)',
    ]);
    await user.selectOptions(select, 'Болормаа (2)');
    expect(router.state.location.search).toBe('?pipeline=11&a=7');
    expect(screen.getByRole('button', { name: rowName(BATCH_NAME) })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: send(1) })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: work.display }));
    await user.click(await screen.findByRole('menuitemradio', { name: work.views.LIST }));
    await waitFor(async () => expect(offered(await pill())).toContain('Сарангэрэл'));
    expect(await pill()).toHaveValue('7');

    const tabs = screen.getByRole('navigation', { name: work.boards });
    await user.click(within(tabs).getByRole('button', { name: new RegExp(PIPELINE.name) }));
    await waitFor(() => expect(router.state.location.search).toContain('pipeline=10'));
    expect(router.state.location.search).not.toContain('a=7');
    expect(screen.queryByRole('combobox', { name: work.author })).toBeNull();
  });

  it('says that it is narrowed when the chosen employee is not one of its own', async () => {
    const { user } = await openBoard({}, '&a=99');
    const select = await pill();
    expect(within(select).getByRole('option', { name: work.author })).toHaveProperty(
      'selected',
      true,
    );
    await user.click(screen.getByRole('button', { name: mn.common.clearFilters }));
    expect(await screen.findByRole('table', { name: T.windows.LOAD })).toBeInTheDocument();
  });

  it('is a table of the movements by warehouse, and nothing on it is dragged', async () => {
    const { fetchMock, user } = await openBoard();
    const table = screen.getByRole('table', { name: T.windows.LOAD });
    // A warehouse nobody takes goods from has no column.
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((head) => head.textContent),
    ).toEqual([T.column.LOAD, 'Төв агуулах', 'Архины агуулах']);
    expect(cell(BATCH_NAME, 'Төв агуулах', 'PICKING')).toHaveTextContent('Нярав Бат');
    expect(document.querySelector('[draggable=true]')).toBeNull();
    expect(screen.queryByRole('article')).toBeNull();
    expect(document.body).not.toHaveTextContent(HALL);
    expectNoPayment(table);
    // No stage is read, and no paper by those who do not oversee them.
    expect(calls(fetchMock, 'GET', '/api/v1/sales-pipelines/11/cards')).toHaveLength(0);
    expect(calls(fetchMock, 'GET', '/api/v1/printing/transfer-papers')).toHaveLength(0);
    // What ended today comes out on request.
    const ended = rowName(batchTexts.title.replace('{{id}}', '70'));
    expect(screen.queryByRole('button', { name: ended })).toBeNull();
    await user.click(screen.getByRole('button', { name: T.doneToday.replace('{{count}}', '1') }));
    expect(screen.getByRole('button', { name: ended })).toBeInTheDocument();
  });

  it('runs the main load and the urgent orders in windows of their own', async () => {
    window.localStorage.clear();
    const { router, user } = await openBoard();
    // The load's window: no urgent order, and what waits in the other one on its tab.
    expect(screen.queryByRole('button', { name: rowName(numberOf(21)) })).toBeNull();
    expect(windowTab('LOAD')).toHaveTextContent('5');
    expect(windowTab('LOAD')).toHaveAttribute('aria-current', 'page');
    expect(windowTab('URGENT')).toHaveTextContent('1');
    await user.click(
      screen.getByRole('checkbox', { name: T.waiting.tick.replace('{{number}}', numberOf(12)) }),
    );
    await user.click(windowTab('URGENT'));
    const table = await screen.findByRole('table', { name: T.windows.URGENT });
    expect(router.state.location.search).toContain('window=urgent');
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    const urgent = within(table).getByRole('row', { name: new RegExp(numberOf(21)) });
    expect(urgent).toHaveTextContent('Отгонбаяр');
    const moved = cell(numberOf(21), 'Төв агуулах', 'MOVED');
    expect(moved).toHaveTextContent('10:30');
    expect(moved).toHaveTextContent(T.short.replace('{{count}}', '1'));
    // Nothing is sent from here: an urgent order goes as it is ordered.
    expect(screen.queryByRole('region', { name: T.waiting.title })).toBeNull();
    // The other window opens beside this one.
    const apart = screen.getByRole('link', {
      name: T.windows.apart.replace('{{name}}', T.windows.LOAD),
    });
    expect(apart).toHaveAttribute('target', '_blank');
    expect(apart.getAttribute('href')).toContain('window=load');
    // What was left out of the load stays out.
    await user.click(windowTab('LOAD'));
    expect(await screen.findByRole('button', { name: send(1) })).toBeInTheDocument();
    window.localStorage.clear();
  });

  it('sends an urgent order left waiting from its own window, always to the warehouses', async () => {
    const { fetchMock, user } = await openBoard(
      {
        'GET /api/v1/sales-boards/transfers': () =>
          json({
            ...TABLE,
            waiting: [...TABLE.waiting, { ...waitingOf(13, 9, 'Сарангэрэл'), urgent: true }],
          }),
        'POST /api/v1/sales-boards/transfers/dispatch': () =>
          json({ batchIds: [], orderIds: [13] }),
      },
      '&window=urgent',
      LEAD,
    );
    expect(screen.getByRole('region', { name: T.waiting.urgentTitle })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: T.waiting.targets.LEAD })).toBeNull();
    await user.click(
      screen.getByRole('button', { name: T.waiting.sendUrgent.replace('{{count}}', '1') }),
    );
    const sent = () => calls(fetchMock, 'POST', '/api/v1/sales-boards/transfers/dispatch');
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(await bodyOf(sent()[0])).toEqual({ orderIds: [13], target: 'WAREHOUSE' });
  });

  it('shows every hall or one of them', async () => {
    const { user } = await openBoard();
    const theirs = rowName(batchTexts.title.replace('{{id}}', '78'));
    expect(screen.getByRole('button', { name: theirs })).toBeInTheDocument();
    const halls = screen.getByRole('tablist', { name: T.halls });
    await user.click(within(halls).getByRole('tab', { name: 'Агуулах → Заал' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: theirs })).toBeNull());
    await user.click(within(halls).getByRole('tab', { name: T.allHalls }));
    expect(await screen.findByRole('button', { name: theirs })).toBeInTheDocument();
  });

  it('sends the ticked orders to the warehouses’ printers with one press', async () => {
    const { fetchMock, user } = await openBoard({
      'POST /api/v1/sales-boards/transfers/dispatch': () => json({ batchIds: [80], orderIds: [] }),
    });
    const tick = (id: number) =>
      screen.getByRole('checkbox', { name: T.waiting.tick.replace('{{number}}', numberOf(id)) });
    expect(tick(11)).toBeChecked();
    await user.click(tick(12));
    await user.click(screen.getByRole('button', { name: send(1) }));
    const sent = () => calls(fetchMock, 'POST', '/api/v1/sales-boards/transfers/dispatch');
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(await bodyOf(sent()[0])).toEqual({ orderIds: [11], target: 'WAREHOUSE' });
    // The lead's own printer is for those who oversee the papers.
    expect(screen.queryByRole('tab', { name: T.waiting.targets.LEAD })).toBeNull();
    expect(await screen.findByText(T.waiting.sent.replace('{{count}}', '1'))).toBeInTheDocument();
  });

  it('prints the pick lists on the lead’s own A4 printer when that is chosen', async () => {
    const printer = stubPrinter();
    window.localStorage.clear();
    let sent = false;
    const mine = [
      paperOf({ id: 5, batchId: 80, warehouseId: 1, target: 'LEAD', state: 'lead' }),
      paperOf({ id: 6, batchId: 80, warehouseId: 2, target: 'LEAD', state: 'lead' }),
    ];
    const product = (id: number, name: string) => ({
      productId: id,
      productSku: String(id),
      productName: name,
      baseUnitName: 'ш',
      qtyBase: '6',
      qtyPicked: null,
      shares: [{ orderId: 11, lineId: id, qtyBase: '6', qtyPicked: null }],
    });
    const { fetchMock, user } = await openBoard(
      {
        'POST /api/v1/sales-boards/transfers/dispatch': () => {
          sent = true;
          return json({ batchIds: [80], orderIds: [] });
        },
        'GET /api/v1/printing/transfer-papers': () => json(sent ? mine : []),
        'POST /api/v1/printing/transfer-papers/take': () => json(mine),
        'GET /api/v1/sales-batches/80': () =>
          json({
            ...BATCH,
            id: 80,
            orders: [{ ...inRow(11, 8, 'Отгонбаяр'), customerName: HALL, total: null }],
            warehouses: [
              { ...sheetOf(1, 'Төв агуулах'), products: [product(1, 'Чихэр')] },
              { ...sheetOf(2, 'Архины агуулах'), products: [product(2, 'Дарс')] },
            ],
          }),
        'GET /api/v1/sales-batches/80/picks/1/info': () => json([]),
        'GET /api/v1/sales-batches/80/picks/2/info': () => json([]),
      },
      '',
      LEAD,
    );
    await user.click(screen.getByRole('tab', { name: T.waiting.targets.LEAD }));
    await user.click(screen.getByRole('button', { name: send(2) }));
    await waitFor(() => expect(printer.printed).toHaveLength(1));
    expect(printer.printed[0]?.text).toContain('Чихэр');
    expect(printer.printed[0]?.text).toContain('Дарс');
    expect(
      await bodyOf(calls(fetchMock, 'POST', '/api/v1/sales-boards/transfers/dispatch')[0]),
    ).toEqual({ orderIds: [12, 11], target: 'LEAD' });
    expect(
      await bodyOf(calls(fetchMock, 'POST', '/api/v1/printing/transfer-papers/take')[0]),
    ).toEqual({ ids: [5, 6] });
    window.localStorage.clear();
    printer.restore();
  });

  it('says where a paper did not come out, and prints it here', async () => {
    const { fetchMock, user } = await openBoard(
      {
        'GET /api/v1/printing/transfer-papers': () =>
          json([
            paperOf({ id: 9, state: 'no_printer' }),
            paperOf({ id: 8, orderId: 21, batchId: null, warehouseId: 2 }),
          ]),
        'POST /api/v1/printing/transfer-papers/take': () => json([]),
      },
      '',
      LEAD,
    );
    await waitFor(() => cell(BATCH_NAME, 'Архины агуулах', 'NOT_PRINTED'));
    expect(cell(BATCH_NAME, 'Архины агуулах', 'NOT_PRINTED')).toHaveTextContent(
      mn.sales.papers.states.no_printer,
    );
    // Seen from the urgent window too, by its count of papers.
    expect(windowTab('LOAD')).toHaveTextContent(T.windows.unprinted.replace('{{count}}', '1'));
    await user.click(windowTab('URGENT'));
    expect(cell(numberOf(21), 'Архины агуулах', 'PRINTED')).toBeInTheDocument();
    await user.click(windowTab('LOAD'));
    await user.click(
      screen.getByRole('button', {
        name: T.printHereLabel
          .replace('{{name}}', BATCH_NAME)
          .replace('{{warehouse}}', 'Архины агуулах'),
      }),
    );
    const taken = () => calls(fetchMock, 'POST', '/api/v1/printing/transfer-papers/take');
    await waitFor(() => expect(taken()).toHaveLength(1));
    expect(await bodyOf(taken()[0])).toEqual({ ids: [9] });
  });

  it('prints a batch’s movement document by the person who ordered', async () => {
    const printer = stubPrinter();
    const done = {
      ...TABLE,
      open: [
        rowOf({
          batchId: 77,
          orders: [inRow(31, 8, 'Отгонбаяр'), inRow(33, 7, 'Болормаа')],
          cells: [cellOf(1, DONE), cellOf(2)],
        }),
      ],
    };
    const { user } = await openBoard({
      'GET /api/v1/sales-boards/transfers': () => json(done),
      'GET /api/v1/sales-batches/77': () =>
        json({
          ...BATCH,
          orders: [inRow(31, 8, 'Отгонбаяр'), inRow(33, 7, 'Болормаа')].map((order) => ({
            ...order,
            customerName: HALL,
            total: null,
          })),
          warehouses: [
            {
              ...sheetOf(1, 'Төв агуулах'),
              status: 'DONE',
              products: [
                {
                  productId: 1,
                  productSku: '1',
                  productName: 'Чихэр',
                  baseUnitName: 'ш',
                  qtyBase: '10',
                  qtyPicked: '9',
                  shares: [
                    { orderId: 31, lineId: 1, qtyBase: '6', qtyPicked: '6' },
                    { orderId: 33, lineId: 2, qtyBase: '4', qtyPicked: '3' },
                  ],
                },
              ],
            },
          ],
        }),
      'GET /api/v1/sales-batches/77/picks/1/info': () => json([]),
    });
    await user.click(cell(BATCH_NAME, 'Төв агуулах', 'MOVED'));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Болормаа')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: T.cell.printMovement }));
    await waitFor(() => expect(printer.printed).toHaveLength(1));
    const text = printer.printed[0]?.text ?? '';
    expect(text).toContain(`${mn.sales.movementPaper.title} · ${BATCH_NAME}`);
    expect(text.indexOf('1. Отгонбаяр')).toBeGreaterThan(-1);
    expect(text.indexOf('2. Болормаа')).toBeGreaterThan(text.indexOf('1. Отгонбаяр'));
    expect(text).toContain(mn.sales.movementPaper.ordered.replace('{{qty}}', '4'));
    expect(text).not.toContain(HALL);
    printer.restore();
  });

  it('ends with one press what was ready before movements ended by themselves', async () => {
    const { fetchMock, user } = await openBoard({
      'GET /api/v1/sales-boards/transfers': () =>
        json({
          ...TABLE,
          open: [
            rowOf({
              batchId: 77,
              orders: [inRow(31, 8, 'Отгонбаяр')],
              cells: [cellOf(1, DONE)],
              finishStageId: 3,
            }),
          ],
        }),
      'POST /api/v1/sales-batches/77/move': () => json({ batch: BATCH, print: [], orderIds: [31] }),
    });
    await user.click(screen.getByRole('button', { name: `${T.finish}: ${BATCH_NAME}` }));
    const moves = () => calls(fetchMock, 'POST', '/api/v1/sales-batches/77/move');
    await waitFor(() => expect(moves()).toHaveLength(1));
    expect(await bodyOf(moves()[0])).toEqual({ stageId: 3 });
  });

  it('names the employee in its list and in the open order', async () => {
    const row = { ...ROW, id: 11, number: numberOf(11), pipelineId: 11, customerName: HALL };
    const { user } = await openBoard({
      'GET /api/v1/sales-orders': () => json({ data: [row], nextCursor: null, total: 1 }),
      'GET /api/v1/sales-orders/11': () =>
        json({
          ...orderOf(ordered(11)),
          pipelineId: 11,
          pipelineName: HALLS.name,
          stageId: 1,
          createdByName: row.createdByName,
        }),
    });
    await user.click(screen.getByRole('button', { name: work.display }));
    await user.click(await screen.findByRole('menuitemradio', { name: work.views.LIST }));
    const open = await screen.findByRole('button', { name: numberOf(11) });
    expect(screen.getByRole('columnheader', { name: work.columns.createdBy })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: work.columns.customer })).toBeNull();
    expect(screen.getByRole('cell', { name: 'Оффис Сараа' })).toBeInTheDocument();
    expect(screen.queryByText(HALL)).toBeNull();
    await user.click(open);
    const panel = await screen.findByRole('dialog', { name: numberOf(11) });
    const head = panel.querySelector<HTMLElement>('[data-slot=sheet-header]');
    expect(await within(head!).findByText('Оффис Сараа')).toBeInTheDocument();
    expect(head).not.toHaveTextContent(HALL);
  });

  it('says nothing of a payment in its list and among its filters', async () => {
    const { asked, router, user } = await openBoard(
      {
        'GET /api/v1/sales-orders': () =>
          json({ data: [{ ...ROW, pipelineId: 11 }], nextCursor: null, total: 1 }),
      },
      '&p=CREDIT',
    );
    await user.click(screen.getByRole('button', { name: work.display }));
    await user.click(await screen.findByRole('menuitemradio', { name: work.views.LIST }));
    await screen.findByRole('button', { name: ROW.number! });
    const { filters } = mn.sales;
    await user.click(screen.getByRole('button', { name: filters.menu }));
    await screen.findByRole('menuitem', { name: filters.fields.channel });
    expect(screen.queryByRole('menuitem', { name: filters.fields.payment })).toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('columnheader', { name: work.columns.total })).toBeInTheDocument();
    expectNoPayment(screen.getByRole('table'));
    await user.click(screen.getByRole('button', { name: mn.common.columns }));
    await screen.findByRole('menuitemcheckbox', { name: work.columns.total });
    expect(screen.queryByRole('menuitemcheckbox', { name: work.columns.payment })).toBeNull();
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: work.display }));
    await user.click(await screen.findByRole('menuitemradio', { name: work.views.BOARD }));
    const tabs = screen.getByRole('navigation', { name: work.boards });
    await user.click(within(tabs).getByRole('button', { name: new RegExp(PIPELINE.name) }));
    await waitFor(() => expect(router.state.location.search).toContain('pipeline=10'));
    await waitFor(() => expect(asked(10)).toEqual({ paymentMethod: 'CREDIT' }));
    expect(
      await screen.findByRole('button', {
        name: filters.clear.replace('{{name}}', filters.fields.payment),
      }),
    ).toBeInTheDocument();
  });

  it('makes the opened order urgent with one press, and says why when it cannot (ADR-0418)', async () => {
    let answer = () => json({ code: 'TRANSFER_SENT_ALREADY', status: 409, title: '' }, 409);
    const { fetchMock, user } = await openBoard({
      'GET /api/v1/sales-orders/11': () => json(OPENED),
      'PATCH /api/v1/sales-orders/11/priority': () => answer(),
    });
    const { priority } = mn.sales;
    await user.click(screen.getByRole('button', { name: numberOf(11) }));
    const panel = await screen.findByRole('dialog', { name: numberOf(11) });
    const button = await within(panel).findByRole('button', { name: priority.makeUrgent });
    await user.click(button);
    expect(await within(panel).findByRole('alert')).toBeVisible();
    answer = () => json({ ...OPENED, urgent: true });
    await user.click(button);
    expect(await screen.findByText(priority.madeUrgent)).toBeVisible();
    const sent = calls(fetchMock, 'PATCH', '/api/v1/sales-orders/11/priority');
    expect(await bodyOf(sent.at(-1))).toEqual({ urgent: true, promisedAt: null });
  });

  it('offers no such press for a batch’s order', async () => {
    const { user } = await openBoard({
      'GET /api/v1/sales-orders/11': () => json({ ...OPENED, batchId: 77 }),
    });
    await user.click(screen.getByRole('button', { name: numberOf(11) }));
    const panel = await screen.findByRole('dialog', { name: numberOf(11) });
    await within(panel).findByRole('region', { name: mn.sales.panel.stageSteps });
    expect(within(panel).queryByRole('button', { name: mn.sales.priority.makeUrgent })).toBeNull();
  });

  it('marks an order whose sender’s app did not ask how it goes', async () => {
    await openBoard({
      'GET /api/v1/sales-boards/transfers': () =>
        json({
          ...TABLE,
          waiting: [
            { ...waitingOf(12, 7, 'Болормаа'), unchosen: true },
            waitingOf(11, 8, 'Отгонбаяр'),
          ],
        }),
    });
    expect(screen.getAllByText(T.waiting.unchosen)).toHaveLength(1);
  });

  it('says and asks nothing of a payment in the open order, and saves it as it was', async () => {
    const { fetchMock, user } = await openBoard(
      {
        'GET /api/v1/sales-orders/11': () => json(OPENED),
        'PUT /api/v1/sales-orders/11': () => json({ ...OPENED, note: 'Өглөө' }),
        'PATCH /api/v1/sales-orders/11/party': () => json({ ...OPENED, fulfilment: 'PICKUP' }),
      },
      '',
      { ...OFFICE_ME, permissions: [...OFFICE_ME.permissions, 'sales.orders.party'] },
    );
    await user.click(screen.getByRole('button', { name: numberOf(11) }));
    const panel = await screen.findByRole('dialog', { name: numberOf(11) });
    // The order's place among the stages is drawn once its pipeline is known.
    await within(panel).findByRole('region', { name: mn.sales.panel.stageSteps });
    expect(panel).toHaveTextContent(mn.sales.order.fulfilment);
    expectNoPayment(panel);

    // Both of its cards are called «Захиалгын мэдээлэл»: who and when, then the rest.
    const editing = mn.common.editRecord.replace('{{name}}', mn.sales.order.header);
    const [party, header] = within(panel).getAllByRole('button', { name: editing });
    await user.click(party!);
    await user.selectOptions(within(panel).getByLabelText(mn.sales.order.fulfilment), 'PICKUP');
    expectNoPayment(panel);
    await user.click(within(panel).getByRole('button', { name: mn.common.save }));
    const sent = (method: string, path: string) =>
      calls(fetchMock, method, `/api/v1/sales-orders/11${path}`);
    await waitFor(() => expect(sent('PATCH', '/party')).toHaveLength(1));
    expect(await bodyOf(sent('PATCH', '/party')[0])).toMatchObject({ paymentMethod: 'CREDIT' });

    await user.click(header!);
    await user.type(within(panel).getByLabelText(mn.sales.order.note), 'Өглөө');
    expectNoPayment(panel);
    await user.click(within(panel).getByRole('button', { name: mn.common.save }));
    await waitFor(() => expect(sent('PUT', '')).toHaveLength(1));
    expect(await bodyOf(sent('PUT', '')[0])).toMatchObject({
      paymentMethod: 'CREDIT',
      note: 'Өглөө',
    });
  });

  it('asks how a new order is paid only when it goes to a sales board', async () => {
    const { fetchMock, user } = await openBoard({
      'GET /api/v1/customers': () => list([{ id: 9, code: '1001', name: HALL }]),
      'GET /api/v1/sales-orders/11': () => json(OPENED),
      'POST /api/v1/sales-orders': () => json(OPENED, 201),
    });
    await user.click(screen.getByRole('button', { name: mn.sales.orders.new }));
    const create = await screen.findByRole('dialog', { name: mn.sales.create.title });
    const pipeline = within(create).getByLabelText(mn.sales.order.pipeline);
    expect(pipeline).toHaveValue('11');
    expectNoPayment(create);
    await user.selectOptions(pipeline, '10');
    await user.selectOptions(within(create).getByLabelText(PAYMENT), 'CREDIT');
    await user.selectOptions(pipeline, '11');
    expectNoPayment(create);
    await user.click(await within(create).findByRole('button', { name: new RegExp(HALL) }));
    await user.click(within(create).getByRole('button', { name: mn.sales.create.create }));
    await waitFor(() => expect(calls(fetchMock, 'POST', '/api/v1/sales-orders')).toHaveLength(1));
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/sales-orders')[0])).toMatchObject({
      pipelineId: 11,
      paymentMethod: 'CASH',
    });
  });
});

// A sales board's filter (its warehouse, its priority) hides orders of a batch the same way.
describe('a batch’s card under a filter', () => {
  it('tells how many orders of a batch go along unseen', async () => {
    const printer = stubPrinter();
    const packed = { status: 'PACKED' as const, picks: [part(1, 'Төв агуулах', 'DONE')] };
    const cards = [31, 33].map((id) =>
      ordered(id, { ...packed, batchId: 77, batchRest: [packed, packed, packed] }),
    );
    const { fetchMock, user } = await openBoard(
      {
        'GET /api/v1/sales-pipelines/11/cards': () => json(columns({ 2: cards })),
        'POST /api/v1/sales-batches/77/move': () =>
          json({ batch: BATCH, print: ['DELIVERY_NOTE'], orderIds: [31, 32, 33, 34, 35] }),
      },
      '',
      OFFICE_ME,
      'SALES',
    );
    const shown = screen.getByRole('article', { name: BATCH_NAME });
    const all = batchTexts.orders.replace('{{count}}', '5');
    expect(within(shown).getByText(all)).toBeInTheDocument();
    expect(
      within(shown).getByText(batchTexts.hidden.replace('{{count}}', '3')),
    ).toBeInTheDocument();
    // The two orders' sum is not the batch's.
    expect(shown).not.toHaveTextContent('20,000₮');
    await user.click(
      within(shown).getByRole('button', { name: nextOfBatch('Хөдөлгөөний баримт') }),
    );
    const asked = await screen.findByRole('dialog', { name: boards.sell.TRANSFER.title });
    expect(within(asked).getByText(work.count.replace('{{count}}', '5'))).toBeInTheDocument();
    expect(
      within(asked).getByText(batchTexts.hiddenToo.replace('{{count}}', '3')),
    ).toBeInTheDocument();
    expect(asked).not.toHaveTextContent('₮');
    await user.click(
      within(asked).getByRole('button', { name: boards.sell.TRANSFER.confirmPrint }),
    );
    const moves = () => calls(fetchMock, 'POST', '/api/v1/sales-batches/77/move');
    await waitFor(() => expect(moves()).toHaveLength(1));
    expect(await bodyOf(moves()[0])).toEqual({ stageId: 3, fromStageId: 2 });
    await waitFor(() => expect(printer.printed).toHaveLength(1));
    printer.restore();
  });

  it('tells how far the whole batch is, whoever is chosen', async () => {
    const theirs = ordered(31, {
      status: 'PACKED',
      batchId: 77,
      picks: [part(1, 'Төв агуулах', 'DONE')],
      batchRest: [
        {
          status: 'PICKING',
          picks: [part(1, 'Төв агуулах', 'OPEN'), part(2, 'Архины агуулах', 'OPEN')],
        },
      ],
    });
    await openBoard(
      { 'GET /api/v1/sales-pipelines/11/cards': () => json(columns({ 2: [theirs] })) },
      '',
      { ...OFFICE_ME, permissions: [...OFFICE_ME.permissions, 'sales.orders.pick'] },
      'SALES',
    );
    const shown = within(screen.getByRole('article', { name: BATCH_NAME }));
    const warehouse = (name: string) => shown.getByText(name).closest('li');
    expect(warehouse('Төв агуулах')).toHaveTextContent(mn.sales.pick.card.PICKING);
    expect(warehouse('Архины агуулах')).toHaveTextContent(mn.sales.pick.card.OPEN);
    // There are counts to confirm, and the goods wait for them.
    expect(
      shown.getByRole('button', { name: `${batchTexts.edit.open}: ${BATCH_NAME}` }),
    ).toBeInTheDocument();
    const waits = boards.next.waits.replace('{{names}}', 'Төв агуулах, Архины агуулах');
    expect(
      shown.getByRole('button', { name: `${nextOfBatch('Хөдөлгөөний баримт')}. ${waits}` }),
    ).toBeDisabled();
  });

  it.each(['OPEN', 'DONE'] as const)(
    'takes a batch back only when nothing confirmed would open: an unseen part %s',
    async (status) => {
      const picking: Schemas['SalesPipeline'] = {
        ...HALLS,
        stages: HALLS.stages.map((entry) =>
          entry.id === 1 ? { ...entry, action: 'PICK' } : entry,
        ),
      };
      const theirs = ordered(31, {
        status: 'PICKING',
        batchId: 77,
        picks: [part(1, 'Төв агуулах', 'OPEN')],
        batchRest: [{ status: 'PICKING', picks: [part(1, 'Төв агуулах', status)] }],
      });
      const { user } = await openBoard(
        {
          'GET /api/v1/sales-pipelines/11': () => json({ ...picking, kind: 'SALES' }),
          'GET /api/v1/sales-pipelines/11/cards': () => json(columns({ 1: [theirs] })),
          'POST /api/v1/sales-batches/77/move': () =>
            json({ batch: BATCH, print: [], orderIds: [31, 32] }),
        },
        '',
        OFFICE_ME,
        'SALES',
      );
      await user.click(screen.getByRole('button', { name: nextOfBatch('Бэлдсэн захиалга') }));
      await screen.findByText(
        batchTexts.moved
          .replace('{{id}}', '77')
          .replace('{{count}}', '2')
          .replace('{{stage}}', 'Бэлдсэн захиалга'),
      );
      expect(screen.queryAllByRole('button', { name: boards.takeBack })).toHaveLength(
        status === 'OPEN' ? 1 : 0,
      );
    },
  );
});
