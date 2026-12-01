import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { ADMIN_ME, json, renderApp, signedIn } from '@/test/render-app';
import { REFRESH_STATE } from './report-fixtures';

const r = mn.reports.priceGain;

const REPORT = {
  from: '2026-11-01',
  to: '2026-11-30',
  more: false,
  rows: [
    {
      productId: 1,
      sku: '1001',
      name: 'Сүү 1л',
      qty: '150.000',
      oldCost: '1200.00',
      newCost: '1533.33',
      gain: '50000.00',
      soldQty: '170.000',
    },
  ],
  totals: { qty: '150.000', gain: '60000.00', loss: '-10000.00', net: '50000.00' },
};

const SALES = {
  data: [
    {
      date: '2026-11-10',
      docType: 'POS',
      docId: 20,
      docNumber: 'POS-1',
      sourceType: 'ADJ',
      sourceId: 30,
      sourceNumber: 'ADJ-1',
      sourceDate: '2026-10-01',
      newReceiptId: 10,
      newReceiptNumber: 'GR-2026-000010',
      newReceiptDate: '2026-11-01',
      qty: '100.000',
      oldCost: '1000.00',
      newCost: '1600.00',
      gain: '60000.00',
    },
  ],
};

describe('«Ашигт ажиллагаа → Хуучин үнийн ашиг» (ADR-0267)', () => {
  it('shows the gains and opens a product’s sales', async () => {
    const user = userEvent.setup();
    renderApp(
      '/reports/profit?by=priceGain&from=2026-11-01&to=2026-11-30',
      signedIn(ADMIN_ME, {
        'GET /api/v1/reports/refresh-state': () => json(REFRESH_STATE),
        'GET /api/v1/reports/price-gain': () => json(REPORT),
        'GET /api/v1/reports/price-gain/1/sales': () => json(SALES),
      }),
    );
    expect(await screen.findByText('60,000₮')).toBeInTheDocument();
    expect(screen.getByText('-10,000₮')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Сүү 1л' }));
    const sheet = await screen.findByRole('dialog');
    expect(await within(sheet).findByText('GR-2026-000010')).toBeInTheDocument();
    expect(within(sheet).getByText('ADJ-1')).toBeInTheDocument();
    expect(within(sheet).getByText(r.sales.title)).toBeInTheDocument();
  });
});
