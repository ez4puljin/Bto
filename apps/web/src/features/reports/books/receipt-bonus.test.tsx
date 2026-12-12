import { screen, waitFor } from '@testing-library/react';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { ADMIN_ME, json, renderApp, signedIn } from '@/test/render-app';

const period = 'from=2026-12-01&to=2026-12-12';
const options = () => json({ warehouses: [], users: [], categories: [] });
const receipt = {
  docType: 'GR',
  docId: 1,
  date: '2026-12-01',
  warehouseId: 1,
  warehouseName: 'Store',
  inQty: '12.375',
  freeInQty: '2.125',
  outQty: '0',
};
const product = { productId: 2, sku: 'P-2', name: 'Rice', unit: 'kg' };
const bonus = mn.reports.books.columns.freeInQty;

/** The first load mounts the app, then fetches the report, then its expanded detail. */
async function expandedRows() {
  const table = await screen.findByRole('table', {}, { timeout: 10_000 });
  await waitFor(
    () => expect(screen.queryAllByText(bonus, { selector: 'tbody td' })).toHaveLength(2),
    { container: table, timeout: 10_000 },
  );
  return Array.from(table.querySelectorAll<HTMLTableRowElement>('tbody tr'), (row) =>
    Array.from(row.cells, (cell) => cell.textContent),
  );
}

describe('supplier bonuses in stock reports', () => {
  it.each([true, false])(
    'splits summary and receipt without changing balances (costs %s)',
    async (costs) => {
      const totals = {
        openingValue: costs ? '100' : null,
        inValue: costs ? '500' : null,
        outValue: costs ? '0' : null,
        closingValue: costs ? '600' : null,
      };
      renderApp(
        `/reports/stock-balance?${period}&o=2:`,
        signedIn(ADMIN_ME, {
          'GET /api/v1/reports/book-options': options,
          'GET /api/v1/reports/stock-balance': () =>
            json({
              rows: [
                {
                  ...product,
                  ...totals,
                  ...receipt,
                  openingQty: '1',
                  closingQty: '13.375',
                  warehouseId: null,
                },
              ],
              totals,
              truncated: false,
            }),
          'GET /api/v1/reports/stock-balance/lines': () =>
            json({
              rows: [{ ...receipt, balanceQty: '13.375', value: totals.inValue }],
              truncated: false,
            }),
        }),
      );
      const rows = await expandedRows();
      for (const index of [0, 2]) {
        expect(rows[index]).toContain('10.25');
        expect(rows[index]).toContain('13.375');
        expect(rows[index]).not.toContain('12.375');
        expect(rows[index + 1]).toEqual([bonus, '2.125', '']);
      }
      for (const label of screen.getAllByText(bonus)) {
        expect(label).toHaveAttribute('colspan', costs ? '5' : '4');
      }
    },
  );

  it('splits a document containing a bonus-only item, leaving other items unmarked', async () => {
    renderApp(
      `/reports/stock-documents?${period}&o=GR:1`,
      signedIn(ADMIN_ME, {
        'GET /api/v1/reports/book-options': options,
        'GET /api/v1/reports/stock-documents': () =>
          json({
            rows: [
              {
                ...receipt,
                number: 'GR-1',
                total: '500',
                net: '500',
                inValue: null,
                outValue: null,
              },
            ],
            totals: { total: '500', net: '500', inValue: null, outValue: null },
            truncated: false,
          }),
        'GET /api/v1/reports/stock-documents/lines': () =>
          json({
            data: [
              { ...product, warehouseName: 'Store', qty: '10.25', freeInQty: '0.000' },
              {
                ...product,
                productId: 3,
                sku: 'P-3',
                name: 'Flour',
                warehouseName: 'Store',
                qty: '2.125',
                freeInQty: '2.125',
              },
            ],
          }),
      }),
    );
    const rows = await expandedRows();
    expect(rows[0]).toContain('10.25');
    expect(rows[1]).toEqual([bonus, '2.125', '']);
    expect(rows[2]).toContain('10.25');
    expect(rows[3]?.[0]).toContain('Flour');
    expect(rows[3]?.[2]).toBe('');
    expect(rows[4]).toEqual([bonus, '2.125', '']);
  });

  it('labels unit cost as the average over all units and shows the receipt value once in detail', async () => {
    renderApp(
      `/reports/stock-documents?${period}&o=GR:1&p=0`,
      signedIn(ADMIN_ME, {
        'GET /api/v1/reports/book-options': options,
        'GET /api/v1/reports/stock-documents': () =>
          json({
            rows: [
              {
                ...receipt,
                inQty: '12',
                freeInQty: '2',
                number: 'GR-1',
                total: '600',
                net: '600',
                inValue: '600',
                outValue: '0',
              },
            ],
            totals: { total: '600', net: '600', inValue: '600', outValue: '0' },
            truncated: false,
          }),
        'GET /api/v1/reports/stock-documents/lines': () =>
          json({
            data: [
              {
                ...product,
                warehouseName: 'Store',
                qty: '12',
                freeInQty: '2',
                unitCost: '50',
                value: '600',
              },
            ],
          }),
      }),
    );
    const rows = await expandedRows();
    expect(rows[2]?.[0]).toContain(mn.reports.books.table.unitWithBonus.replace('{{cost}}', '50'));
    expect(rows[2]?.slice(2)).toEqual(['10', '600', '', '']);
    expect(rows[3]).toEqual([bonus, '2', '']);
  });
});
