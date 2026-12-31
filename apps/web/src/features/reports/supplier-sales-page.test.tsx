import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { json, renderApp, signedIn } from '@/test/render-app';
import type { SupplierSalesPdf, SupplierSalesProduct, SupplierSalesReport } from './api';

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
  repDocumentsQty: '0.000',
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

const PDF: SupplierSalesPdf = {
  id: 1,
  downloadedAt: '2026-12-22T02:30:00.000Z',
  userId: 7,
  userName: 'Энхтуяа',
  from: '2026-12-07',
  to: '2026-12-22',
  tab: 'moves',
  byProduct: true,
  supplierId: 149,
  supplierName: 'Милко ХХК',
  repUserId: null,
  repNames: ['Милко ХТ'],
};

const open = (tab: string, report = REPORT) =>
  renderApp(
    `/reports/supplier-sales?from=2026-12-01&to=2026-12-21&tab=${tab}`,
    signedIn(undefined, {
      'GET /api/v1/reports/supplier-sales': () => json(report),
      'GET /api/v1/reports/supplier-sales/pdfs': () => json({ data: [PDF], nextCursor: null }),
    }),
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

  it('sums the rows of a product into one', async () => {
    open('otherProducts', {
      ...REPORT,
      otherProducts: [
        product({ creatorId: 7, creatorName: 'Ганбат' }),
        product({ creatorId: 8, creatorName: 'Дорж', qty: '1200.000', sales: '2500.00' }),
      ],
      otherProductsTotals: { qty: '1205.000', sales: '12500.00' },
    });
    expect(await screen.findAllByRole('link', { name: 'Хаан Чипс' })).toHaveLength(2);
    await userEvent.click(screen.getByText(mn.reports.supplierSales.rows.byProduct));
    // The product's row and the total under it.
    expect(await screen.findAllByText('1,205')).toHaveLength(2);
    expect(paramsOf('Хаан Чипс')).toMatchObject({ pr: '11', by: 'user' });
  });

  it('ends each view with its whole count and amount', async () => {
    open('repDocuments', {
      ...REPORT,
      repDocuments: [
        {
          kind: 'INVOICE',
          id: 1,
          number: 'Б-1',
          date: '2026-12-21',
          orderId: 5,
          orderNumber: 'З-5',
          customerId: 3,
          customerName: 'Дэлгүүр',
          lines: 2,
          qty: '1500.000',
          sales: '110000.00',
        },
        {
          kind: 'CREDIT_NOTE',
          id: 2,
          number: 'Б-2',
          date: '2026-12-21',
          orderId: 5,
          orderNumber: 'З-5',
          customerId: 3,
          customerName: 'Дэлгүүр',
          lines: 1,
          qty: '-1.000',
          sales: '-1100.00',
        },
      ],
      repDocumentsTotal: '108900.00',
      repDocumentsQty: '1499.000',
    });
    const total = (await screen.findByText('Нийт 2 баримт')).closest('tr');
    expect(
      within(total ?? document.body)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['Нийт 2 баримт', '', '', '', '3', '1,499', '108,900', '']);
  });

  it('ends the moves with the count and the amount, and names what has no price', async () => {
    const move = {
      transferId: 4,
      number: 'TR-4',
      date: '2026-12-20',
      sourceWarehouse: 'Агуулах',
      destWarehouse: 'Үндсэн заал',
      productId: 11,
      sku: '210097',
      name: 'Хаан Чипс',
      unit: 'ш',
      qty: '6.000',
      unitPrice: '1600.00',
      amount: '9600.00',
    };
    open('moves', {
      ...REPORT,
      moves: [
        move,
        { ...move, productId: 12, name: 'Тараг', qty: '4.000', unitPrice: null, amount: null },
      ],
      movesTotals: { qty: '10.000', sales: '9600.00' },
    });
    const total = (await screen.findByText('Нийт 2 мөр')).closest('tr');
    expect(
      within(total ?? document.body)
        .getAllByRole('cell')
        .map((cell) => cell.textContent)
        .slice(-4),
    ).toEqual(['10', '', '9,600', '']);
    expect(screen.getByText(/^1 барааны агуулахын үнэ тавигдаагүй/)).toBeInTheDocument();
  });

  it('shows who downloaded a PDF with which conditions, and opens the report with them', async () => {
    open('repProducts');
    await userEvent.click(
      await screen.findByRole('button', { name: mn.reports.supplierSales.history.open }),
    );
    expect(await screen.findByText('Энхтуяа')).toBeInTheDocument();
    expect(screen.getByText('Милко ХХК · Милко ХТ')).toBeInTheDocument();
    const href = screen.getByRole('link', { name: /2026-12-22 10:30/ }).getAttribute('href') ?? '';
    expect(Object.fromEntries(new URL(href, 'http://localhost').searchParams)).toEqual({
      from: '2026-12-07',
      to: '2026-12-22',
      supplier: '149',
      tab: 'moves',
      sum: '1',
    });
  });
});
