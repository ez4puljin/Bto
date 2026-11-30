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
};

const page = (data: Schemas['ReorderRow'][]): Schemas['ReorderPage'] => ({
  data,
  nextCursor: null,
  total: data.length,
  counts: { OUT: 1, LOW: 3, OK: 40 },
  locations: [
    { id: 1, code: 'W1', name: 'Төв агуулах', kind: 'WHOLESALE' },
    { id: 2, code: 'S1', name: 'Супермаркет', kind: 'STORE' },
  ],
  salesFrom: '2026-08-01',
  salesTo: '2026-10-31',
  salesDays: 92,
  attentionDays: 12,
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

function api(queries: URLSearchParams[]) {
  return signedIn(undefined, {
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
});
