import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { promiseChoices } from '@tugeel/shared/sales';
import { businessDate } from '@tugeel/shared/time';
import { describe, expect, it } from 'vitest';
import { calls, warehouses } from '@/test/inventory-fixtures';
import { ADMIN_ME, json, type Me, renderApp, signedIn } from '@/test/render-app';
import { totalOf, waitOf, warehouseRows } from './board-overview-api';

type Schemas = components['schemas'];

const LEAD: Me = {
  ...ADMIN_ME,
  permissions: ['sales.orders.read', 'sales.orders.manage', 'sales.boards.overview'],
};
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const pipeline = (
  id: number,
  name: string,
  fields: Partial<Schemas['SalesOverviewPipeline']> = {},
): Schemas['SalesOverviewPipeline'] => ({
  id,
  boardId: 1,
  boardName: 'Хөвсгөл',
  name,
  kind: 'SALES',
  waiting: 0,
  unconfirmed: 0,
  preparing: 0,
  ready: 0,
  late: 0,
  oldestAt: null,
  warehouses: [],
  ...fields,
});
const OVERVIEW: Schemas['SalesBoardOverview'] = {
  pipelines: [
    pipeline(10, 'Мөрөн борлуулалт', {
      waiting: 3,
      unconfirmed: 2,
      preparing: 32,
      ready: 9,
      oldestAt: hoursAgo(2),
      warehouses: [
        {
          warehouseId: 4,
          warehouseName: 'Бөөний',
          open: 12,
          picking: 5,
          late: 0,
          oldestAt: hoursAgo(2),
        },
      ],
    }),
    pipeline(11, 'Гэрээт борлуулалт', {
      waiting: 36,
      late: 1,
      oldestAt: hoursAgo(30),
      warehouses: [
        {
          warehouseId: 5,
          warehouseName: 'Гэрээт',
          open: 36,
          picking: 0,
          late: 1,
          oldestAt: hoursAgo(30),
        },
      ],
    }),
  ],
  next: [
    {
      id: 7,
      number: '20261222_0007',
      status: 'CONFIRMED',
      pipelineId: 11,
      pipelineName: 'Гэрээт борлуулалт',
      stageName: 'Бэлдэх захиалга',
      customerName: 'Номин дэлгүүр',
      deliveryDate: '2026-12-22',
      urgent: false,
      promisedAt: null,
      late: true,
      since: hoursAgo(30),
      parts: [{ warehouseId: 5, warehouseName: 'Гэрээт', status: 'OPEN', pickerName: null }],
    },
  ],
  watch: [],
};
const summary = (id: number, name: string): Schemas['SalesPipelineSummary'] => ({
  id,
  boardId: 1,
  name,
  position: id,
  visibility: 'PUBLIC',
  ownOrdersOnly: false,
  kind: 'SALES',
  archivedAt: null,
  createdAt: hoursAgo(1000),
  createdByName: null,
  canManage: false,
});
const routes = {
  'GET /api/v1/warehouses': warehouses,
  'GET /api/v1/sales-boards': () =>
    json([
      {
        id: 1,
        name: 'Хөвсгөл',
        branchId: null,
        position: 0,
        archivedAt: null,
        pipelines: [summary(10, 'Мөрөн борлуулалт'), summary(11, 'Гэрээт борлуулалт')],
      },
    ]),
  'GET /api/v1/sales-boards/overview': () => json(OVERVIEW),
  'GET /api/v1/sales-pipelines/11/cards': () => json([]),
};

describe('«Бэлтгэлийн хяналт» (ADR-0388)', () => {
  it('sets an order urgent and promises an hour from its row (ADR-0409)', async () => {
    const sent: unknown[] = [];
    const fetchMock = signedIn(LEAD, {
      ...routes,
      'PATCH /api/v1/sales-orders/7/priority': async (request: Request) => {
        sent.push(await request.json());
        return json({});
      },
    });
    renderApp('/sales/boards', fetchMock);
    const user = userEvent.setup();
    const { priority } = mn.sales;
    const flag = `${priority.menu}: 20261222_0007`;
    await user.click(await screen.findByRole('button', { name: flag }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: priority.urgent }));
    expect(await screen.findByText(priority.saved)).toBeVisible();
    await user.click(await screen.findByRole('button', { name: flag }));
    // Tomorrow's hours are offered at any time of the day.
    await user.click(
      await screen.findByRole('menuitemcheckbox', { name: priority.choices.TOMORROW_MORNING }),
    );
    await waitFor(() => expect(sent).toHaveLength(2));
    const tomorrow = promiseChoices(businessDate()).find(
      (choice) => choice.key === 'TOMORROW_MORNING',
    );
    expect(sent).toEqual([
      { urgent: true, promisedAt: null },
      { urgent: false, promisedAt: tomorrow?.at.toISOString() },
    ]);
  });

  it('opens first for its holder and leads to a board, narrowed to the slow warehouse', async () => {
    const fetchMock = signedIn(LEAD, routes);
    renderApp('/sales/boards', fetchMock);
    const user = userEvent.setup();
    expect(await screen.findByRole('heading', { name: mn.sales.overview.title })).toBeVisible();
    const tile = await screen.findByRole('button', {
      name: new RegExp(`^${mn.sales.overview.counts.waiting}`),
    });
    expect(tile).toHaveTextContent('39');
    expect(tile).toHaveTextContent('Гэрээт борлуулалт, 36');
    // The slowest warehouse stands first; its row opens its board with only its orders.
    const slow = screen.getByRole('table', { name: mn.sales.overview.warehouses });
    const [first] = within(slow).getAllByRole('button');
    expect(first).toHaveTextContent('Гэрээт');
    expect(within(slow).getByText('1 өдөр 6 ц')).toBeInTheDocument();
    if (first) await user.click(first);
    expect(await screen.findByRole('heading', { name: 'Гэрээт борлуулалт' })).toBeVisible();
    await waitFor(() =>
      expect(
        calls(fetchMock, 'GET', '/api/v1/sales-pipelines/11/cards').some(
          (request) => new URL(request.url).searchParams.get('warehouseId') === '5',
        ),
      ).toBe(true),
    );
    // And back to the overview from the board.
    const [back] = screen.getAllByRole('button', { name: mn.sales.overview.title });
    if (back) await user.click(back);
    expect(await screen.findByRole('heading', { name: mn.sales.overview.title })).toBeVisible();
  });

  it('is not offered, nor asked for, without its right', async () => {
    const fetchMock = signedIn({ ...LEAD, permissions: ['sales.orders.read'] }, routes);
    renderApp('/sales/boards?view=overview', fetchMock);
    expect(await screen.findByRole('heading', { name: 'Мөрөн борлуулалт' })).toBeVisible();
    expect(screen.queryByText(mn.sales.overview.title)).toBeNull();
    expect(calls(fetchMock, 'GET', '/api/v1/sales-boards/overview')).toHaveLength(0);
  });

  it('says which warehouse’s 80 mm printer does not answer (ADR-0410)', async () => {
    const printer = (
      warehouseId: number,
      warehouseName: string,
      fields: Partial<Schemas['WarehousePrinter']>,
    ): Schemas['WarehousePrinter'] => ({
      warehouseId,
      warehouseName,
      health: 'none',
      stationName: null,
      lastSeenAt: null,
      printedToday: 0,
      failedToday: 0,
      lastPrintedAt: null,
      ...fields,
    });
    const { overview } = mn.sales;
    const fetchMock = signedIn(LEAD, {
      ...routes,
      'GET /api/v1/printing/warehouses': () =>
        json([
          printer(4, 'Архины агуулах', { health: 'ok', stationName: 'Архи 80', printedToday: 31 }),
          printer(5, 'Ундааны агуулах', { health: 'offline', stationName: 'Ундаа 80' }),
          printer(6, 'Ахуйн агуулах', {}),
        ]),
    });
    renderApp('/sales/boards', fetchMock);
    const table = await screen.findByRole('table', { name: overview.printers });
    const [, first, second] = within(table).getAllByRole('row');
    expect(first).toHaveTextContent(`Архины агуулахАрхи 80${mn.printing.health.ok}`);
    expect(first).toHaveTextContent('31');
    expect(second).toHaveTextContent(mn.printing.health.offline);
    expect(screen.getByText(overview.printersBad.replace('{{count}}', '1'))).toBeInTheDocument();
    expect(
      screen.getByText(overview.printersMissing.replace('{{warehouses}}', 'Ахуйн агуулах')),
    ).toBeInTheDocument();
  });

  it('adds up the boards, sorts the warehouses and tells a wait', () => {
    expect(totalOf(OVERVIEW.pipelines, 'preparing')).toMatchObject({ total: 32, top: { id: 10 } });
    expect(totalOf([], 'late')).toEqual({ total: 0, top: null });
    expect(warehouseRows(OVERVIEW.pipelines).map((row) => row.warehouseId)).toEqual([5, 4]);
    const now = Date.parse('2026-12-23T10:00:00Z');
    expect(waitOf('2026-12-23T09:59:30Z', now)).toMatchObject({ unit: 'minutes', minutes: 0 });
    expect(waitOf('2026-12-23T08:30:00Z', now)).toMatchObject({ unit: 'hours', hours: 1 });
    expect(waitOf('2026-12-21T07:00:00Z', now)).toMatchObject({ unit: 'days', days: 2, hours: 3 });
  });
});
