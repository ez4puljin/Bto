import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { beforeEach, expect, it, vi } from 'vitest';
import { ADMIN_ME, json, renderApp, signedIn } from '@/test/render-app';
import type { ProductSalesData } from './book-api';

const books = mn.reports.books;

const doc = (id: number, customerId: number | null): ProductSalesData['docs'][number] => ({
  kind: customerId === null ? 'POS_SALE' : 'INVOICE',
  id,
  number: `D-${id}`,
  date: '2026-12-10',
  invoiceId: customerId === null ? null : id,
  customerId,
  userId: null,
  app: false,
  source: customerId === null ? 'POS' : 'WHOLESALE',
  tenders: [],
});
const product = (id: number, brandId: number): ProductSalesData['products'][number] => ({
  id,
  sku: `S${id}`,
  name: `Product ${id}`,
  unit: 'pcs',
  categoryId: null,
  brandId,
  segmentIds: [],
});
/** Two stores and the till; product 3 is another supplier's. */
const DATA: ProductSalesData = {
  from: '2026-12-01',
  to: '2026-12-28',
  margins: false,
  lines: {
    doc: [0, 0, 0, 1, 2],
    product: [0, 1, 2, 0, 0],
    warehouse: [1, 1, 1, 1, 2],
    qty: ['10', '5', '7', '40', '1'],
    sales: ['10000.00', '5000.00', '7000.00', '40000.00', '1000.00'],
    returns: ['0', '0', '0', '0', '0'],
    gross: ['11000.00', '5500.00', '7700.00', '44000.00', '1100.00'],
    cost: [],
  },
  docs: [doc(1, 5), doc(2, 6), doc(3, null)],
  products: [product(1, 50), product(2, 50), product(3, 51)],
  customers: [
    { id: 5, name: 'Store A', categoryId: 9 },
    { id: 6, name: 'Store B', categoryId: 8 },
  ],
  names: {
    warehouses: [],
    categories: [],
    brands: [
      { id: 50, name: 'Supplier X' },
      { id: 51, name: 'Supplier Y' },
    ],
    segments: [],
    users: [],
  },
  payments: [],
  truncated: false,
};
const group = (id: number, name: string) => ({ id, code: null, name, parentId: null });

const saved: { blob: Blob; name: string }[] = [];
vi.mock('@/lib/download', () => ({
  saveBlob: (blob: Blob, name: string) => saved.push({ blob, name }),
}));
beforeEach(() => {
  saved.length = 0;
});

async function open(query: string) {
  renderApp(
    `/reports/product-sales?from=2026-12-01&to=2026-12-28&dt=0&br=50&by=customer${query}`,
    signedIn(ADMIN_ME, {
      'GET /api/v1/reports/book-options': () =>
        json({
          warehouses: [],
          categories: [],
          customerCategories: [group(8, 'City'), group(9, 'Country')],
          users: [],
          brands: [],
          segments: [],
        }),
      'GET /api/v1/reports/product-sales/data': () => json(DATA),
    }),
  );
  await screen.findByText('Store B', {}, { timeout: 10_000 });
}

/** The table's rows as their cells' texts. */
const rows = () =>
  within(screen.getByRole('table'))
    .getAllByRole('row')
    .map((row) => [...row.querySelectorAll('td')].map((cell) => cell.textContent.trim()))
    .filter((row) => row.length > 0);

/** The file's sheets, each a list of its cells by address. */
async function sheetsOf(blob: Blob) {
  const text = new TextDecoder().decode(await blob.arrayBuffer());
  return [...text.matchAll(/<worksheet[\s\S]*?<\/worksheet>/g)].map(([xml]) => {
    const sheet = new DOMParser().parseFromString(xml, 'application/xml');
    return {
      folds: sheet.querySelectorAll('row[outlineLevel]').length,
      cells: new Map(
        [...sheet.querySelectorAll('c')].map((c) => [c.getAttribute('r'), c.textContent]),
      ),
    };
  });
}

it('lists each customer’s products of the chosen supplier, the largest customer first', async () => {
  await open('');
  expect(rows()).toEqual([
    ['Store B', '40', '', '44,000.00', '40,000.00', '0'],
    ['S1', 'Product 1', 'pcs', '40', '1,000.00', '44,000.00', '40,000.00', ''],
    ['Store A', '15', '', '16,500.00', '15,000.00', '0'],
    ['S1', 'Product 1', 'pcs', '10', '1,000.00', '11,000.00', '10,000.00', ''],
    ['S2', 'Product 2', 'pcs', '5', '1,000.00', '5,500.00', '5,000.00', ''],
    [books.noGroup.customer, '1', '', '1,100.00', '1,000.00', '0'],
    ['S1', 'Product 1', 'pcs', '1', '1,000.00', '1,100.00', '1,000.00', ''],
    [mn.reports.prompt.total, '56', '', '61,600.00', '56,000.00', '0'],
  ]);
});

it('shows the customers’ sums alone, a customer’s products on a click, and writes both sheets', async () => {
  const user = userEvent.setup();
  await open('&sum=1&ov=customerCategory');
  expect(rows().map((row) => row[0])).toEqual([
    'City',
    'Store B',
    'Country',
    'Store A',
    books.noGroup.customerCategory,
    books.noGroup.customer,
    mn.reports.prompt.total,
  ]);
  await user.click(screen.getByText('Store A'));
  expect(rows().map((row) => row[0])).toEqual(expect.arrayContaining(['S1', 'S2']));
  expect(rows()).toHaveLength(9);

  await user.click(screen.getByRole('button', { name: mn.reports.common.excel }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]?.name).toBe('borluulalt-baraagaar-2026-12-01-2026-12-28.xlsx');
  const [summary, products] = await sheetsOf(saved[0]!.blob);
  const at = (ref: string) => summary?.cells.get(ref);
  expect([at('A6'), at('B6'), at('C6'), at('D6')]).toEqual([
    books.columns.customer,
    books.columns.products,
    books.columns.qty,
    books.columns.gross,
  ]);
  expect([at('A8'), at('B8'), at('C8'), at('D8')]).toEqual(['Store B', '1', '40', '44000.00']);
  expect([at('A13'), at('C13'), at('D13')]).toEqual([mn.reports.prompt.total, '56', '61600.00']);
  // Every product stands in the second sheet, folded under its customer.
  expect(products?.folds).toBe(4);
  expect([...(products?.cells.values() ?? [])]).toEqual(expect.arrayContaining(['Product 2']));
});
