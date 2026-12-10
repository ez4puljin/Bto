import { screen } from '@testing-library/react';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { ADMIN_ME, json, renderApp, signedIn } from '@/test/render-app';

const s = mn.inventory.stockOuts;

const ROW = {
  warehouseId: 3,
  warehouseName: 'Үндсэн заал',
  warehouseKind: 'STORE',
  productId: 10,
  sku: 'A1',
  name: 'Сүү 1л',
  unit: 'ш',
  outAt: '2026-12-08T02:00:00.000Z',
  backAt: null,
  outDocType: 'POS',
  hoursOut: 53,
  minQty: '3',
  orderedQty: '6',
  homeOnHand: '24',
};

const REPORT = {
  view: 'current',
  days: 30,
  at: '2026-12-10T07:00:00.000Z',
  nextOffset: null,
  rows: [ROW],
  locations: [
    { warehouseId: 3, warehouseName: 'Үндсэн заал', warehouseKind: 'STORE', count: 1 },
    { warehouseId: 1, warehouseName: 'Төв агуулах', warehouseKind: 'WHOLESALE', count: 0 },
  ],
};

describe('«Агуулах → Тасарсан бараа» (ADR-0334)', () => {
  it('shows since when and how long a location has been out', async () => {
    renderApp(
      '/inventory/stock-outs',
      signedIn(ADMIN_ME, { 'GET /api/v1/reports/stock-outs': () => json(REPORT) }),
    );
    expect(await screen.findByText('Сүү 1л')).toBeInTheDocument();
    expect(screen.getByText('2 өдөр 5 цаг')).toBeInTheDocument();
    expect(screen.getByText('2026-12-08 10:00')).toBeInTheDocument();
    expect(screen.getByText(mn.inventory.movements.docTypes.POS)).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Үндсэн заал (1)' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: s.views.history })).toBeInTheDocument();
  });
});
