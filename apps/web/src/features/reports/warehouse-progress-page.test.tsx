import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it, vi } from 'vitest';
import { ADMIN_ME, findSidebar, json, renderApp, signedIn, WORKER_ME } from '@/test/render-app';

type Schemas = components['schemas'];

// jsdom has no canvas; the chart's own numbers are read by the eye on the page.
vi.mock('@/components/chart/echart', () => ({ EChart: () => null }));

const text = mn.reports.warehouseProgress;
const PATH = '/api/v1/reports/warehouse-progress';

const figure = (sales: string, previous: string | null) => ({
  sales,
  comparable: previous === null ? null : sales,
  previous,
});
const DRINK = { id: 11, name: 'Ус', parentId: 1, parentName: 'Ундаа' };
const BEER = { id: 12, name: 'Пиво', parentId: 1, parentName: 'Ундаа' };
const SWEET = { id: 2, name: 'Чихэр', parentId: null, parentName: null };

const VIEW: Schemas['WarehouseProgress'] = {
  at: '2026-12-28T06:30:00.000Z',
  period: 'WEEK',
  from: '2026-12-22',
  to: '2026-12-23',
  since: '2026-12-07',
  comparison: {
    currentFrom: '2026-12-22',
    from: '2026-12-15',
    to: '2026-12-16',
    until: '14:30',
  },
  filter: { warehouse: null, supplier: null, rep: null, customer: null, category: null },
  totals: { ...figure('1500.00', '1000.00'), orders: 12, customers: 7 },
  points: ['2026-12-22', '2026-12-23'],
  warehouses: [
    {
      ...figure('1000.00', '500.00'),
      id: 4,
      name: 'Төв агуулах',
      orders: 8,
      customers: 5,
      sold: ['600.00', '400.00'],
      previousSold: ['300.00', '200.00'],
      categories: [{ ...figure('1000.00', '500.00'), ...DRINK }],
    },
    {
      ...figure('500.00', '500.00'),
      id: 7,
      name: 'Хойд агуулах',
      orders: 4,
      customers: 3,
      sold: ['500.00', '0.00'],
      previousSold: ['0.00', '500.00'],
      categories: [{ ...figure('500.00', '500.00'), ...SWEET }],
    },
  ],
  categories: [
    { ...figure('700.00', '300.00'), ...DRINK },
    { ...figure('300.00', '200.00'), ...BEER },
    { ...figure('500.00', '500.00'), ...SWEET },
  ],
  suppliers: [
    { ...figure('900.00', '300.00'), id: 21, name: 'Өссөн ХХК' },
    { ...figure('600.00', '650.00'), id: 22, name: 'Буурсан ХХК' },
    { ...figure('0.00', '50.00'), id: 23, name: 'Зогссон ХХК' },
  ],
  reps: [
    {
      ...figure('1200.00', '1000.00'),
      userId: 31,
      app: false,
      name: 'Ану Дорж',
      position: 'Борлуулалтын төлөөлөгч',
      orders: 9,
      customers: 6,
    },
    {
      ...figure('300.00', '0.00'),
      userId: null,
      app: true,
      name: null,
      position: null,
      orders: 3,
      customers: 2,
    },
  ],
  customers: [
    { ...figure('1500.00', '900.00'), id: 41, name: 'Тэнгэр дэлгүүр', orders: 11 },
    { ...figure('0.00', '100.00'), id: 42, name: 'Нуур дэлгүүр', orders: 0 },
  ],
  products: [],
};
const REPORT: Schemas['WarehouseProgress'] = {
  ...VIEW,
  filter: { ...VIEW.filter, supplier: { id: 21, name: 'Өссөн ХХК' } },
  suppliers: [VIEW.suppliers[0]!],
  products: [
    { ...figure('900.00', '300.00'), id: 51, sku: '1001', name: 'Рашаан', unit: 'ш', qty: '9.000' },
  ],
};

/** Answers with `view` and keeps what each call asked for. */
function api(view: Schemas['WarehouseProgress']) {
  const asked: string[] = [];
  const fetch = signedIn(ADMIN_ME, {
    [`GET ${PATH}`]: (request: Request) => {
      asked.push(new URL(request.url).search);
      return json(view);
    },
  });
  return { asked, fetch };
}
const list = (name: string) => within(screen.getByRole('list', { name }));
const names = (name: string) =>
  list(name)
    .getAllByRole('link')
    .map((link) => link.textContent);

describe('«Агуулахын борлуулалтын биелэлт» (ADR-0427)', () => {
  it('shows the week against the week before by warehouse, category, supplier, rep and customer', async () => {
    const { asked, fetch } = api(VIEW);
    renderApp('/inventory/sales-progress', fetch);
    await screen.findByRole('list', { name: text.suppliersUp });
    expect(asked).toEqual(['?period=WEEK']);
    expect(screen.getByText('150%')).toBeInTheDocument();
    expect(
      screen.getByText(
        '2026.12.22 – 2026.12.23 борлуулалтыг 2026.12.15 – 2026.12.16 (14:30 цаг хүртэлх) үетэй харьцуулсан.',
      ),
    ).toBeInTheDocument();
    // The largest rise and the largest fall first, each in its own list.
    expect(names(text.suppliersUp)).toEqual(['Өссөн ХХК']);
    expect(names(text.suppliersDown)).toEqual(['Буурсан ХХК', 'Зогссон ХХК']);
    expect(list(text.suppliersDown).getByText(text.stopped)).toBeInTheDocument();
    expect(names(text.suppliersTop)).toEqual(['Өссөн ХХК', 'Буурсан ХХК']);
    expect(names(text.customersTop)).toEqual(['Тэнгэр дэлгүүр']);
    expect(names(text.customersDown)).toEqual(['Нуур дэлгүүр']);
    expect(list(text.reps).getByText('Борлуулалтын төлөөлөгч · 9 баримт')).toBeInTheDocument();
    // The customers' app is a row of its own, with no person behind it to open.
    expect(list(text.reps).getByText(text.app)).toBeInTheDocument();
    expect(names(text.reps)).toEqual(['Ану Дорж']);
    expect(list(text.suppliersUp).getByRole('link', { name: 'Өссөн ХХК' })).toHaveAttribute(
      'href',
      '/inventory/sales-progress/report?s=21',
    );
  });

  it('opens a category group and narrows the page to one warehouse', async () => {
    const user = userEvent.setup();
    const { asked, fetch } = api(VIEW);
    const { router } = renderApp('/inventory/sales-progress', fetch);
    await screen.findByRole('list', { name: text.categories });
    expect(list(text.categories).queryByRole('link', { name: 'Пиво' })).toBeNull();
    await user.click(
      screen.getByRole('button', { name: text.openGroup.replace('{{name}}', 'Ундаа') }),
    );
    expect(list(text.categories).getByRole('link', { name: 'Пиво' })).toHaveAttribute(
      'href',
      '/inventory/sales-progress/report?cat=12',
    );
    await user.click(screen.getByRole('button', { name: 'Хойд агуулах' }));
    await waitFor(() => expect(asked.at(-1)).toBe('?period=WEEK&warehouseId=7'));
    expect(router.state.location.search).toBe('?w=7');
    await user.click(await screen.findByRole('button', { name: text.clearWarehouse }));
    expect(router.state.location.search).toBe('');
  });

  it('leaves out what grew and fell while Bto has no earlier days, and says since when it has', async () => {
    const plain = { comparable: null, previous: null };
    const { fetch } = api({
      ...VIEW,
      period: 'MONTH',
      comparison: null,
      totals: { ...VIEW.totals, ...plain },
      warehouses: VIEW.warehouses.map((row) => ({
        ...row,
        ...plain,
        previousSold: [null, null],
        categories: row.categories.map((category) => ({ ...category, ...plain })),
      })),
      categories: VIEW.categories.map((row) => ({ ...row, ...plain })),
      suppliers: VIEW.suppliers.map((row) => ({ ...row, ...plain })),
      reps: VIEW.reps.map((row) => ({ ...row, ...plain })),
      customers: VIEW.customers.map((row) => ({ ...row, ...plain })),
    });
    renderApp('/inventory/sales-progress?period=MONTH', fetch);
    expect(
      await screen.findByText(text.noComparison.replace('{{since}}', '2026.12.07')),
    ).toBeInTheDocument();
    expect(screen.getByRole('list', { name: text.suppliersTop })).toBeInTheDocument();
    expect(screen.queryByText(text.suppliersDown)).toBeNull();
    expect(screen.queryByText(text.fulfilment)).toBeNull();
  });

  it('opens a supplier’s report with its products and the way to the documents', async () => {
    const user = userEvent.setup();
    const { asked, fetch } = api(REPORT);
    const { router } = renderApp('/inventory/sales-progress/report?s=21&w=4', fetch);
    expect(await screen.findByRole('heading', { level: 1, name: 'Өссөн ХХК' })).toBeInTheDocument();
    expect(asked).toEqual(['?period=WEEK&products=true&warehouseId=4&supplierId=21']);
    expect(names(text.productsTop)).toEqual(['Рашаан']);
    expect(screen.queryByText(text.suppliersTop)).toBeNull();
    expect(screen.getByRole('link', { name: text.report.documents })).toHaveAttribute(
      'href',
      '/reports/product-sales?from=2026-12-22&to=2026-12-23&src=WHOLESALE&w=4&br=21',
    );
    // A rep of the report is this supplier's sales by that rep.
    expect(list(text.reps).getByRole('link', { name: 'Ану Дорж' })).toHaveAttribute(
      'href',
      '/inventory/sales-progress/report?w=4&s=21&rep=31',
    );
    await user.click(
      screen.getByRole('button', { name: text.report.clear.replace('{{name}}', '…') }),
    );
    expect(router.state.location.search).toBe('?s=21');
  });

  it('goes back to the page from a report of nothing', async () => {
    const { router } = renderApp('/inventory/sales-progress/report', api(VIEW).fetch);
    await waitFor(() => expect(router.state.location.pathname).toBe('/inventory/sales-progress'));
  });

  it.each([
    ['who may see the reports', ADMIN_ME.permissions, true],
    ['nobody else', ['inventory.issues.manage' as const], false],
  ])('is in the menu «Агуулах» for %s', async (_who, permissions, there) => {
    renderApp('/inventory/stock', signedIn({ ...WORKER_ME, permissions: [...permissions] }));
    const menu = within(await findSidebar());
    expect(menu.getByRole('link', { name: mn.nav.stock })).toBeInTheDocument();
    const link = menu.queryByRole('link', { name: mn.nav.warehouseProgress });
    if (there) expect(link).toHaveAttribute('href', '/inventory/sales-progress');
    else expect(link).toBeNull();
  });
});
