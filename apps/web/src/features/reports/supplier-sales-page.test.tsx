import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { json, renderApp, signedIn } from '@/test/render-app';
import type { SupplierSalesProduct, SupplierSalesReport } from './api';

const product = (over: Partial<SupplierSalesProduct>): SupplierSalesProduct => ({
  productId: 11,
  sku: '210097',
  name: 'Хаан Чипс',
  unit: 'ш',
  creatorId: null,
  creatorName: null,
  app: false,
  qty: '5.000',
  sales: '10000.00',
  ...over,
});

const REPORT: SupplierSalesReport = {
  from: '2026-12-01',
  to: '2026-12-21',
  supplier: { id: 149, name: 'Милко ХХК' },
  reps: [{ id: 55, name: 'Милко ХТ' }],
  repDocuments: [],
  repDocumentsTotal: '0.00',
  repProducts: [product({ name: 'Сүү' })],
  repProductsTotals: { qty: '5.000', sales: '10000.00' },
  otherProducts: [
    product({ creatorId: 7, creatorName: 'Ганбат' }),
    product({ productId: 12, sku: '210098', name: 'Тараг', app: true }),
  ],
  otherProductsTotals: { qty: '10.000', sales: '20000.00' },
  moves: [],
  movesTotals: { qty: '0.000', sales: '0.00' },
  truncated: false,
};

const open = (tab: string) =>
  renderApp(
    `/reports/supplier-sales?from=2026-12-01&to=2026-12-21&tab=${tab}`,
    signedIn(undefined, { 'GET /api/v1/reports/supplier-sales': () => json(REPORT) }),
  );

const paramsOf = (name: string) => {
  const url = new URL(
    screen.getByRole('link', { name }).getAttribute('href') ?? '',
    'http://localhost',
  );
  expect(url.pathname).toBe('/reports/product-sales');
  return Object.fromEntries(url.searchParams);
};

const PERIOD = { from: '2026-12-01', to: '2026-12-21', src: 'WHOLESALE', dt: '1' };

describe('supplier sales rows', () => {
  it("opens a product's sales by the same order author", async () => {
    open('otherProducts');
    await screen.findByRole('link', { name: 'Хаан Чипс' });
    expect(paramsOf('Хаан Чипс')).toEqual({
      ...PERIOD,
      pr: '11',
      prn: '210097 - Хаан Чипс',
      rep: '7',
    });
    // The customer app is no user the report can be asked for: grouped by author instead.
    expect(paramsOf('Тараг')).toEqual({ ...PERIOD, pr: '12', prn: '210098 - Тараг', by: 'user' });
  });

  it("opens the rep's product on a click anywhere on its row", async () => {
    open('repProducts');
    await screen.findByRole('link', { name: 'Сүү' });
    expect(paramsOf('Сүү')).toMatchObject({ rep: '55' });
    await userEvent.click(screen.getByText('210097'));
    await waitFor(() =>
      expect(screen.getAllByText(mn.nav.reportsProductSales).length).toBeGreaterThan(0),
    );
    expect(screen.queryByText(mn.reports.supplierSales.tabs.moves)).not.toBeInTheDocument();
  });
});
