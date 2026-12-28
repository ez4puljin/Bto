import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { expect, it } from 'vitest';
import { ADMIN_ME, json, renderApp, signedIn } from '@/test/render-app';
import type { LedgerLine } from './book-api';

const labels = mn.reports.ledger.table;
const party = {
  partyId: '7',
  kind: 'SUPPLIER' as const,
  refId: 7,
  code: 'SUP-7',
  name: 'Supplier',
};
const plain: LedgerLine = {
  lineId: 20,
  entryId: 10,
  entryNumber: 'J-10',
  entryDate: '2026-12-10',
  entryDescription: 'GR-10',
  system: 'BTO',
  sourceDocType: 'GOODS_RECEIPT',
  sourceDocId: '10',
  sourceDocNo: 'GR-10',
  documentId: 10,
  documentNumber: 'GR-10',
  lineDescription: null,
  memo: 'Delivery',
  orderNumber: null,
  debit: '0.00',
  credit: '3826800.00',
  balanceAfter: '-125058070.00',
  counters: ['D:150101'],
  discount: null,
  party,
  creator: null,
};
/** A receipt with a discount and corrections: the api gives one line at what it came to. */
const discounted: LedgerLine = {
  ...plain,
  lineId: 21,
  entryId: 11,
  entryDate: '2026-12-24',
  sourceDocId: '11',
  sourceDocNo: 'GR-11',
  documentNumber: 'GR-11',
  memo: 'Second',
  credit: '2835480.00',
  balanceAfter: '-127893550.00',
  discount: '991320.00',
};

async function report(lines: LedgerLine[]) {
  const totals = {
    opening: '-121231270.00',
    debit: '0.00',
    credit: '6662280.00',
    closing: '-127893550.00',
  };
  const row = { ...totals, accountId: 3, code: '310101', control: 'PAYABLE', name: 'AP', party };
  renderApp(
    '/reports/party-ledger?from=2026-12-01&to=2026-12-16&dt=1',
    signedIn(ADMIN_ME, {
      'GET /api/v1/reports/book-options': () =>
        json({ warehouses: [], users: [], customerCategories: [] }),
      'GET /api/v1/finance/reports/ledger/accounts': () => json({ data: [] }),
      'GET /api/v1/finance/reports/ledger': () => json({ ...totals, kind: 'PARTY', data: [row] }),
      'GET /api/v1/finance/reports/ledger/lines': () =>
        json({ data: lines, truncated: false, opening: totals.opening }),
    }),
  );
  await screen.findAllByText(/^GR-/, {}, { timeout: 10_000 });
}

it('shows a receipt with and without a discount as the same one row, at its final amount', async () => {
  await report([plain, discounted]);
  const rowOf = (text: string) => screen.getByText(text).closest('tr')!;
  const cells = (row: HTMLTableRowElement) => [...row.cells].map((cell) => cell.textContent);
  expect(cells(rowOf('GR-10'))).toEqual([
    '2026-12-10',
    'GR-10 · Delivery',
    'дт:150101',
    '',
    '3,826,800.00',
    '',
    '125,058,070.00',
  ]);
  const discount = labels.discountTaken.replace('{{amount}}', '991,320.00');
  expect(cells(rowOf('GR-11'))).toEqual([
    '2026-12-24',
    `GR-11 · Second · ${discount}`,
    'дт:150101',
    '',
    '2,835,480.00',
    '',
    '127,893,550.00',
  ]);
  // Neither opens to more rows: the discounts and the corrections are on the receipt's page.
  for (const number of ['GR-10', 'GR-11']) {
    expect(within(rowOf(number)).queryByRole('button')).toBeNull();
    expect(rowOf(number)).toHaveAttribute('role', 'button');
    expect(rowOf(number)).toHaveAttribute('data-row', 'detail');
  }
});

it('opens the receipt itself from its row', async () => {
  const user = userEvent.setup();
  await report([discounted]);
  await user.click(screen.getByText('GR-11'));
  const page = await screen.findByRole('link', { name: mn.reports.prompt.peekOpenPage });
  expect(page).toHaveAttribute('href', '/inventory/receipts/11');
});
