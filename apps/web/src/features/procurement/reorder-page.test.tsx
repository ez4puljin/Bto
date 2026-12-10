import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json, renderApp, signedIn } from '@/test/render-app';

type Schemas = components['schemas'];
const R = mn.procurement.reorder;

const figures = (
  over: Partial<Schemas['ReorderLocationRow']> = {},
): Omit<Schemas['ReorderLocationRow'], 'warehouseId'> => ({
  onHand: '0',
  reserved: '0',
  available: '0',
  onTheWay: '0',
  minQty: null,
  monthlySales: '0',
  daysLeft: null,
  daysWithIncoming: null,
  status: 'OK',
  ...over,
});

const COLA: Schemas['ReorderRow'] = {
  productId: 11,
  sku: '1001',
  name: 'Кока кола 0.5л',
  baseUnitName: 'ш',
  homeWarehouseId: 1,
  mainSupplierId: 5,
  mainSupplierName: 'МСМ ХХК',
  ...figures({
    onHand: '12',
    reserved: '12',
    available: '0',
    onTheWay: '24',
    minQty: '30',
    monthlySales: '90',
    daysLeft: '0.0',
    status: 'OUT',
  }),
  locations: [
    {
      warehouseId: 1,
      ...figures({ onHand: '12', reserved: '12', minQty: '30', monthlySales: '60', status: 'OUT' }),
    },
    {
      warehouseId: 2,
      ...figures({ monthlySales: '30', daysLeft: '0.0', status: 'OUT' }),
    },
  ],
  suggestion: {
    target: '81',
    qty: '5',
    base: '60',
    unit: { id: 112, name: 'хайрцаг', factor: '12' },
    targetDays: 27,
    overMax: false,
  },
  skip: null,
  rate: { days: '90', stockedDays: 90, trend: '1', season: '1', factor: '1' },
  lead: { days: 5, samples: 0, cycleDays: 15, cycleSamples: 0, safetyDays: 7 },
  arrival: null,
};

const OPTIONS: Schemas['ReorderDecisionOptions'] = {
  productId: 11,
  sku: '1001',
  name: 'Кока кола 0.5л',
  mainSupplierId: 5,
  mainSupplierName: 'МСМ ХХК',
  homeWarehouseId: 1,
  units: [
    { id: 111, name: 'ш', factor: '1', isBase: true },
    { id: 112, name: 'хайрцаг', factor: '12', isBase: false },
  ],
  defaultUnitId: 112,
  suggestion: COLA.suggestion,
  orders: [
    {
      orderId: 70,
      orderNumber: 'PO-2026-000070',
      orderDate: '2026-11-30',
      status: 'PREPARING',
      line: { productUnitId: 111, qty: '6' },
      skipReason: null,
      canEdit: true,
    },
  ],
};

const page = (data: Schemas['ReorderRow'][]): Schemas['ReorderPage'] => ({
  data,
  nextCursor: null,
  total: data.length,
  counts: { OUT: 1, LOW: 3, OK: 40 },
  skipped: 0,
  locations: [
    { id: 1, code: 'W1', name: 'Төв агуулах', kind: 'WHOLESALE' },
    { id: 2, code: 'S1', name: 'Супермаркет', kind: 'STORE' },
  ],
  salesFrom: '2026-08-01',
  salesTo: '2026-10-31',
  salesDays: 90,
  recentFrom: '2026-10-04',
  attentionDays: 12,
  targetDays: 27,
  refreshedAt: '2026-11-30T04:00:00.000Z',
});

const WAREHOUSES = [
  { id: 1, code: 'W1', name: 'Төв агуулах', kind: 'WHOLESALE', status: 'ACTIVE' },
  { id: 2, code: 'S1', name: 'Супермаркет', kind: 'STORE', status: 'ACTIVE' },
  { id: 3, code: 'TR', name: 'Транзит', kind: 'TRANSIT', status: 'ACTIVE' },
].map((row) => ({
  ...row,
  branchId: 1,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
}));

const ALERTS: Schemas['ReorderAlerts'] = {
  counts: { MIN: 0, OUT: 1, LATE: 1, SURGE: 0, OVERSTOCK: 2, TRANSFER: 0, NO_SUPPLIER: 0, PLAN: 0 },
  total: 4,
  atMin: [],
  out: [],
  late: [
    {
      orderId: 70,
      orderNumber: 'PO-2026-000070',
      supplierId: 5,
      supplierName: 'МСМ ХХК',
      status: 'SENT',
      expectedAt: '2026-11-29T04:00:00.000Z',
    },
  ],
  surge: [],
  overstock: [],
  transfers: [],
  noSupplier: [],
  plan: null,
  computedAt: '2026-11-30T04:00:00.000Z',
};

const PREVIEW: Schemas['ReorderBulkPreview'] = {
  supplierId: 5,
  supplierName: 'МСМ ХХК',
  orders: [
    {
      orderId: 70,
      orderNumber: 'PO-2026-000070',
      orderDate: '2026-11-30',
      status: 'PREPARING',
      canEdit: true,
    },
  ],
  orderId: 70,
  money: null,
  items: [
    {
      productId: 11,
      sku: '1001',
      name: 'Кока кола 0.5л',
      status: 'OUT',
      daysLeft: '0.0',
      suggestion: COLA.suggestion,
      line: { productUnitId: 111, unitName: 'ш', qty: '6' },
      blocked: null,
      unitPrice: null,
    },
    {
      productId: 12,
      sku: '1002',
      name: 'Спрайт 0.5л',
      status: 'LOW',
      daysLeft: '4.0',
      suggestion: {
        target: '40',
        qty: '3',
        base: '36',
        unit: { id: 122, name: 'хайрцаг', factor: '12' },
        targetDays: 27,
        overMax: false,
      },
      line: null,
      blocked: null,
      unitPrice: null,
    },
  ],
};

function api(queries: URLSearchParams[], writes: { path: string; body: unknown }[] = []) {
  return signedIn(undefined, {
    'GET /api/v1/procurement/reorder/alerts': () => json(ALERTS),
    'GET /api/v1/procurement/reorder/alerts/count': () => json({ total: 4 }),
    'GET /api/v1/procurement/reorder/suppliers/5/bulk': () => json(PREVIEW),
    'PUT /api/v1/procurement/reorder/suppliers/5/bulk': async (request) => {
      writes.push({ path: new URL(request.url).pathname, body: await request.json() });
      return json({
        added: [12],
        replaced: [],
        skipped: [{ productId: 11, reason: 'EXISTS' }],
        refused: [],
      });
    },
    'GET /api/v1/procurement/reorder/products/11/orders': () => json(OPTIONS),
    'PUT /api/v1/procurement/reorder/products/11/line': async (request) => {
      writes.push({ path: new URL(request.url).pathname, body: await request.json() });
      return json({ applied: true, conflict: null, refused: null });
    },
    'GET /api/v1/procurement/reorder': (request) => {
      queries.push(new URL(request.url).searchParams);
      return json(page([COLA]));
    },
    'GET /api/v1/warehouses': () => json({ data: WAREHOUSES, nextCursor: null }),
    'GET /api/v1/categories': () => json({ data: [], nextCursor: null }),
    'GET /api/v1/procurement/supplier-candidates': () => json({ data: [], nextCursor: null }),
  });
}

describe('the reorder control window (ADR-0257)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('lists what needs attention, opens a row by location and narrows by the filters', async () => {
    const queries: URLSearchParams[] = [];
    renderApp('/procurement/reorder', api(queries));

    const link = await screen.findByRole('link', { name: /Кока кола 0\.5л/ });
    expect(link).toHaveAttribute('href', '/inventory/stock/11');
    const row = link.closest('tr') as HTMLElement;
    expect(within(row).getByText('МСМ ХХК')).toBeInTheDocument();
    expect(within(row).getByText('24 ш')).toBeInTheDocument();
    expect(within(row).getByText(R.statuses.OUT)).toBeInTheDocument();
    // The default view is «Анхаарах бараа», with each status's count in the picker.
    const status = screen.getByRole('combobox', { name: R.status });
    expect(status).toHaveValue('ATTENTION');
    expect(
      within(status).getByRole('option', { name: `${R.statuses.ATTENTION} (4)` }),
    ).toBeInTheDocument();
    expect(queries[0]?.get('status')).toBe('ATTENTION');
    expect(queries[0]?.has('warehouseId')).toBe(false);
    expect(screen.getByText(/Шинэчлэгдсэн: \d{2}:\d{2}:\d{2}/)).toBeInTheDocument();

    // A row opens one line per location under it.
    const user = userEvent.setup();
    expect(screen.queryByText('Супермаркет', { selector: 'td span' })).not.toBeInTheDocument();
    await user.click(
      within(row).getByRole('button', {
        name: R.expand.replace('{{name}}', COLA.name),
      }),
    );
    expect(screen.getByText('Төв агуулах', { selector: 'td span' })).toBeInTheDocument();
    expect(screen.getByText('Супермаркет', { selector: 'td span' })).toBeInTheDocument();

    // «Зөвхөн супермаркет» and a status go to the server.
    await user.click(screen.getByRole('checkbox', { name: R.storesOnly }));
    await waitFor(() => expect(queries.at(-1)?.get('storesOnly')).toBe('true'));
    await user.selectOptions(screen.getByRole('combobox', { name: R.status }), 'OUT');
    await waitFor(() => expect(queries.at(-1)?.get('status')).toBe('OUT'));
  });

  it('asks again every 15 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const queries: URLSearchParams[] = [];
    renderApp('/procurement/reorder', api(queries));
    await screen.findByRole('link', { name: /Кока кола 0\.5л/ });
    const before = queries.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    await waitFor(() => expect(queries.length).toBeGreaterThan(before));
  });

  it('orders the suggestion into an open order, replacing its line, through a refresh', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const queries: URLSearchParams[] = [];
    const writes: { path: string; body: unknown }[] = [];
    renderApp('/procurement/reorder', api(queries, writes));
    const link = await screen.findByRole('link', { name: /Кока кола 0\.5л/ });
    const row = link.closest('tr') as HTMLElement;
    // The suggestion in the default purchase unit.
    expect(within(row).getByText('5 хайрцаг')).toBeInTheDocument();
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    await user.click(
      within(row).getByRole('button', { name: R.actions.menu.replace('{{name}}', COLA.name) }),
    );
    await user.click(await screen.findByRole('menuitem', { name: R.actions.order }));
    const dialog = await screen.findByRole('dialog');
    const qty = await within(dialog).findByLabelText(mn.procurement.grid.qty);
    await waitFor(() => expect(qty).toHaveValue('5'));
    expect(within(dialog).getByLabelText(mn.procurement.grid.unit)).toHaveValue('112');
    expect(within(dialog).getByText(/6 ш/)).toBeInTheDocument();
    await user.clear(qty);
    await user.type(qty, '7');
    // The window refreshes meanwhile: the dialog and what was typed stay.
    const before = queries.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    await waitFor(() => expect(queries.length).toBeGreaterThan(before));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(within(screen.getByRole('dialog')).getByLabelText(mn.procurement.grid.qty)).toHaveValue(
      '7',
    );
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: R.actions.order }),
    );
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.body).toEqual({
      orderId: 70,
      productUnitId: 112,
      qty: '7',
      previousUnitId: 111,
      previousQty: '6',
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows the alerts, filters the window to a line and opens the late orders (ADR-0260)', async () => {
    const queries: URLSearchParams[] = [];
    renderApp('/procurement/reorder', api(queries));
    const A = R.alerts;
    const line = (kind: keyof typeof A.kinds, count: number) =>
      A.line.replace('{{label}}', A.kinds[kind]).replace('{{count}}', String(count));
    const over = await screen.findByRole('button', { name: line('OVERSTOCK', 2) });
    // The money alert is not offered without its figures.
    expect(screen.queryByRole('button', { name: new RegExp(A.kinds.PLAN) })).toBeNull();
    const user = userEvent.setup();
    await user.click(over);
    await waitFor(() => expect(queries.at(-1)?.get('alert')).toBe('OVERSTOCK'));
    expect(queries.at(-1)?.get('status')).toBe('ALL');
    await user.click(screen.getByRole('button', { name: line('LATE', 1) }));
    expect(await screen.findByRole('link', { name: 'PO-2026-000070' })).toHaveAttribute(
      'href',
      '/procurement/orders/70',
    );
  });

  it('adds a supplier’s suggestions in one request, leaving a line already there', async () => {
    const queries: URLSearchParams[] = [];
    const writes: { path: string; body: unknown }[] = [];
    renderApp('/procurement/reorder?supplier=5', api(queries, writes));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: R.bulk.button }));
    const dialog = await screen.findByRole('dialog');
    const sprite = await within(dialog).findByLabelText(
      R.bulk.qtyOf.replace('{{name}}', 'Спрайт 0.5л'),
    );
    await waitFor(() => expect(sprite).toHaveValue('3'));
    // COLA is in the order already: shown with its quantity, kept unless replaced.
    expect(within(dialog).getByText('6 ш')).toBeInTheDocument();
    expect(within(dialog).getByText(R.bulk.keeps)).toBeInTheDocument();
    await user.clear(sprite);
    await user.type(sprite, '4');
    await user.click(
      within(dialog).getByRole('button', { name: R.bulk.submit.replace('{{count}}', '2') }),
    );
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.body).toEqual({
      orderId: 70,
      replace: false,
      lines: [
        { productId: 11, productUnitId: 112, qty: '5', previousUnitId: 111, previousQty: '6' },
        { productId: 12, productUnitId: 122, qty: '4', previousUnitId: null, previousQty: null },
      ],
    });
    expect(
      await within(dialog).findByText(R.bulk.added.replace('{{count}}', '1'), { exact: false }),
    ).toBeInTheDocument();
  });
});
