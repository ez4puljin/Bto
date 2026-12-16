import { screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ADMIN_ME, json, renderApp, signedIn } from '@/test/render-app';

it.each([
  { search: 'pr=2&dt=1', single: ['2'], multiple: [], locations: [] },
  { search: 'pr=2&pr=3&w=7&w=8&o=ADJ:14', single: [], multiple: ['2', '3'], locations: ['7', '8'] },
  { search: 'w=7&dt=1', single: [], multiple: [], locations: ['7'] },
  { search: 'dt=1', single: [], multiple: [], locations: [] },
])(
  'matches expanded items to the stock document selection ($search)',
  async ({ search, single, multiple, locations }) => {
    const queries: URLSearchParams[] = [];
    const amounts = { inValue: null, outValue: null, total: '0', net: '0' };
    renderApp(
      `/reports/stock-documents?from=2026-12-01&to=2026-12-16&${search}`,
      signedIn(ADMIN_ME, {
        'GET /api/v1/reports/book-options': () =>
          json({ warehouses: [], users: [], categories: [] }),
        'GET /api/v1/reports/stock-documents': (request) => {
          queries.push(new URL(request.url).searchParams);
          return json({
            rows: [
              {
                ...amounts,
                docType: 'ADJ',
                docId: 14,
                number: 'ADJ-14',
                date: '2026-12-07',
                inQty: '11',
                outQty: '0',
                freeInQty: '0',
              },
            ],
            totals: amounts,
            truncated: false,
          });
        },
        'GET /api/v1/reports/stock-documents/lines': (request) => {
          queries.push(new URL(request.url).searchParams);
          return json({
            data: [
              {
                productId: 2,
                sku: 'P-2',
                name: 'Soda',
                unit: 'pcs',
                warehouseId: 7,
                warehouseName: 'Store',
                qty: '11',
                freeInQty: '0',
                unitCost: null,
                value: null,
              },
            ],
          });
        },
      }),
    );
    const table = await screen.findByRole('table', {}, { timeout: 10000 });
    await waitFor(() => expect(table).toHaveTextContent('P-2'), {
      container: table,
      timeout: 10000,
    });
    expect(queries).toHaveLength(2);
    for (const params of queries) {
      expect(params.getAll('productId')).toEqual(single);
      expect(params.getAll('productIds')).toEqual(multiple);
      expect(params.getAll('warehouseIds')).toEqual(locations);
    }
  },
);
