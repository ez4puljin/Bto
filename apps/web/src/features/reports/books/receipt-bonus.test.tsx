import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
async function reportRows(bonusCount: number, detailSku?: string) {
  const table = await screen.findByRole('table', {}, { timeout: 10_000 });
  await waitFor(
    () => {
      if (detailSku) expect(table).toHaveTextContent(detailSku);
      expect(screen.queryAllByText(bonus, { selector: 'tbody td' })).toHaveLength(bonusCount);
    },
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
        `/reports/stock-balance?${period}&by=product&o=2:`,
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
      const rows = await reportRows(2);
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
    const rows = await reportRows(1, 'P-3');
    expect(rows[0]).toContain('10.25');
    expect(rows[1]).toContain('10.25');
    expect(rows[2]?.[0]).toContain('Flour');
    expect(rows[2]?.[2]).toBe('');
    expect(rows[3]).toEqual([bonus, '2.125', '']);
  });

  it('moves the bonus between the receipt and its item when collapsed and reopened', async () => {
    const user = userEvent.setup();
    renderApp(
      `/reports/stock-documents?${period}&o=GR:1&p=0`,
      signedIn(ADMIN_ME, {
        'GET /api/v1/reports/book-options': options,
        'GET /api/v1/reports/stock-documents': () =>
          json({
            rows: [
              {
                ...receipt,
                inQty: '6510',
                freeInQty: '210',
                number: 'GR-1',
                total: '325500',
                net: '325500',
                inValue: '325500',
                outValue: '0',
              },
            ],
            totals: { total: '325500', net: '325500', inValue: '325500', outValue: '0' },
            truncated: false,
          }),
        'GET /api/v1/reports/stock-documents/lines': () =>
          json({
            data: [
              {
                ...product,
                sku: '208237',
                warehouseName: 'Store',
                qty: '6510',
                freeInQty: '210',
                unitCost: '50',
                value: '325500',
              },
            ],
          }),
      }),
    );
    const expanded = await reportRows(1, '208237');
    expect(expanded[0]).toContain('6,300');
    expect(expanded[1]?.[0]).toContain('208237');
    expect(expanded[1]?.[0]).toContain(
      mn.reports.books.table.unitWithBonus.replace('{{cost}}', '50'),
    );
    expect(expanded[1]?.slice(2)).toEqual(['6,300', '325,500', '', '', '']);
    expect(expanded[2]).toEqual([bonus, '210', '']);

    await user.click(screen.getByRole('button', { name: /GR-1/, expanded: true }));
    await waitFor(() => expect(screen.queryByText('208237')).not.toBeInTheDocument());
    const collapsed = await reportRows(1);
    expect(collapsed[0]).toContain('6,300');
    expect(collapsed[1]).toEqual([bonus, '210', '']);

    await user.click(screen.getByRole('button', { name: /GR-1/, expanded: false }));
    expect(await reportRows(1, '208237')).toEqual(expanded);
  });
});
