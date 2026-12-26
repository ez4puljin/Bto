import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { calls } from '@/test/inventory-fixtures';
import { ADMIN_ME, json, renderApp, signedIn } from '@/test/render-app';
import { doneTime, movementsPrintHref } from './product-movements';

const text = mn.inventory.counts.sheet;
const types = mn.reports.books.docTypes;
const base = {
  warehouseId: 1,
  warehouseName: 'Заал',
  partyName: null,
  freeInQty: '0',
  value: null,
};
const REPORT = {
  from: '2026-12-01',
  to: '2026-12-15',
  sku: '103069',
  name: 'Harbin',
  unit: 'ш',
  openingQty: '0',
  closingQty: '57',
  truncated: false,
  rows: [
    {
      ...base,
      date: '2026-12-07',
      doneAt: '2026-12-07T01:05:00.000Z',
      docType: 'TR',
      docId: 1,
      docNumber: 'TR-1',
      inQty: '21',
      outQty: '0',
      balanceQty: '21',
    },
    {
      ...base,
      date: '2026-12-10',
      doneAt: '2026-12-10T10:30:00.000Z',
      docType: 'POS',
      docId: 2,
      docNumber: 'K2-1',
      inQty: '0',
      outQty: '12',
      balanceQty: '9',
    },
    {
      ...base,
      date: '2026-12-15',
      doneAt: '2026-12-26T08:42:00.000Z',
      docType: 'ST',
      docId: 4,
      docNumber: 'ST-1',
      inQty: '48',
      outQty: '0',
      balanceQty: '57',
    },
  ],
};
const ROW = {
  lineId: 9,
  productId: 2,
  sku: '103069',
  name: 'Harbin',
  unitName: 'ш',
  listed: true,
  supplierId: null,
  supplierName: null,
  expectedQty: '9',
  countedQty: '57',
  pendingQty: '0',
  differenceQty: '48',
  salePrice: '5050.00',
  differenceAmount: '242400.00',
  reason: null,
  corrected: false,
  movedDuring: '0',
  movedAfter: '0',
  counters: [{ userId: 21, name: 'Нараа', qty: '57' }],
  belongs: true,
  homeWarehouseName: null,
};
const COUNT = {
  id: 5,
  warehouseId: 1,
  warehouseName: 'Заал',
  status: 'APPROVED',
  number: 'ST-1',
  note: null,
  scopeMode: 'ALL',
  scopeLabel: null,
  showStock: false,
  requireVideo: false,
  balanceDate: '2026-12-15',
  startedAt: '2026-12-15T23:30:00.000Z',
  postedAt: '2026-12-26T08:42:00.000Z',
  effectiveDate: '2026-12-15',
  lines: 1,
  counted: 1,
  participants: 0,
  unmarked: 0,
  scopeIds: [],
  uncounted: 'LEAVE',
  startedByName: 'Админ Бат',
  surplus: { accountCode: null, party: null, charged: false },
  shortage: { accountCode: null, party: null, charged: false },
  different: 1,
  uncountedLines: 0,
  sessions: [],
  recountAt: null,
  recountLeft: 0,
  shares: null,
};
const TOTALS = {
  lines: 1,
  counted: 1,
  uncounted: 0,
  unlisted: 0,
  foreign: 0,
  matched: 0,
  different: 1,
  surplusLines: 1,
  surplusQty: '48',
  surplusAmount: '242400.00',
  shortageLines: 0,
  shortageQty: '0',
  shortageAmount: '0.00',
  netQty: '48',
  netAmount: '242400.00',
  unpriced: 0,
};
const server = () =>
  signedIn(ADMIN_ME, {
    'GET /api/v1/stock-counts/5': () => json(COUNT),
    'GET /api/v1/stock-counts/5/sheet': () =>
      json({
        priceDate: '2026-12-15',
        totals: TOTALS,
        suppliers: [],
        rows: [ROW],
        truncated: false,
      }),
    'GET /api/v1/stock-counts/5/lines/9/entries': () =>
      json([
        {
          id: 1,
          createdAt: '2026-12-16T01:17:00.000Z',
          userName: 'Нараа',
          enteredQty: '57',
          unitName: 'ш',
          qtyBase: '57',
          voided: false,
          sent: true,
          correction: false,
          videoUrl: null,
        },
      ]),
    'GET /api/v1/reports/stock-balance/lines': () => json(REPORT),
  });

afterEach(() => vi.restoreAllMocks());

describe('«Барааны тайлан» of a count', () => {
  it('shows when each movement was done, narrows by kind and prints what is shown', async () => {
    const user = userEvent.setup();
    renderApp('/inventory/counts/5', server());
    await user.click(await screen.findByRole('cell', { name: '103069' }));
    const dialog = within(await screen.findByRole('dialog'));
    const table = within((await dialog.findAllByRole('table'))[0] as HTMLElement);
    expect(await table.findByRole('cell', { name: '09:05' })).toBeInTheDocument();
    expect(table.getByRole('cell', { name: '18:30' })).toBeInTheDocument();
    // Posted on the 26th, counted on the 15th: the hour alone would mislead.
    expect(table.getByRole('cell', { name: '2026-12-26 16:42' })).toBeInTheDocument();
    expect(dialog.getByText(text.movements.otherDay)).toBeInTheDocument();

    await user.selectOptions(dialog.getByLabelText(text.movements.type), 'POS');
    expect(table.queryByText(`${types.TR} TR-1`)).toBeNull();
    expect(table.getByText(`${types.POS} K2-1`)).toBeInTheDocument();
    expect(dialog.queryByText(text.movements.otherDay)).toBeNull();
    // The closing balance stays the product's own, over every movement.
    expect(table.getByRole('cell', { name: '57' })).toBeInTheDocument();
    const print = dialog.getByRole('link', { name: text.print });
    expect(print.getAttribute('href')).toContain('/inventory/product-movements/print?productId=2');
    expect(print.getAttribute('href')).toContain('type=POS');
  });

  it('prints the movements without who counted', async () => {
    vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const fetchMock = server();
    renderApp(
      '/inventory/product-movements/print?productId=2&from=2026-12-01&to=2026-12-15&warehouseId=1',
      fetchMock,
    );
    expect(await screen.findByText('103069 · Harbin')).toBeInTheDocument();
    expect(screen.getByText(`${types.ST} ST-1`)).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '2026-12-26 16:42' })).toBeInTheDocument();
    expect(screen.queryByText(mn.inventory.counts.line.entries)).toBeNull();
    expect(screen.queryByText('Нараа')).toBeNull();
    expect(calls(fetchMock, 'GET', '/api/v1/stock-counts/5/lines/9/entries')).toHaveLength(0);
  });

  it('writes the hour alone on the own day, Ulaanbaatar time', () => {
    expect(doneTime({ date: '2026-12-16', doneAt: '2026-12-15T16:30:00.000Z' })).toBe('00:30');
    expect(doneTime({ date: '2026-12-15', doneAt: '2026-12-15T16:30:00.000Z' })).toBe(
      '2026-12-16 00:30',
    );
    expect(movementsPrintHref({ productId: 2, from: '2026-12-01', to: '2026-12-15' }, true)).toBe(
      '/inventory/product-movements/print?productId=2&from=2026-12-01&to=2026-12-15&pdf=1',
    );
  });
});
