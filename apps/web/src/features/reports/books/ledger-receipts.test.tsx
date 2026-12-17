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
const gross: LedgerLine = {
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
  party,
  creator: null,
};
const discount: LedgerLine = {
  ...gross,
  lineId: 21,
  debit: '991320.00',
  credit: '0.00',
  balanceAfter: '-124066750.00',
  lineDescription: mn.finance.stockBooks.purchaseDiscount,
  counters: ['C:520202'],
};

async function report(lines: LedgerLine[]) {
  const totals = {
    opening: '-121231270.00',
    debit: '991320.00',
    credit: '3826800.00',
    closing: '-124066750.00',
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
  return screen.findByText(/GR-10/, {}, { timeout: 10000 });
}

it('shows the payable after discount once, expands the original postings and keeps the closing balance', async () => {
  const user = userEvent.setup();
  const title = await report([gross, discount]);
  const parent = within(title.closest('tr')!);
  expect(title).toHaveTextContent('Delivery');
  expect(parent.getByText('2,835,480.00 ₮')).toBeInTheDocument();
  expect(parent.getByText('124,066,750.00')).toBeInTheDocument();
  const toggle = parent.getByRole('button');
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByText(labels.receiptGross)).toBeNull();
  const total = screen.getByRole('table').querySelector('tbody tr:last-child')!;
  const original = total.textContent;
  await user.click(toggle);
  expect(
    within(screen.getByText(labels.receiptGross).closest('tr')!).getByText('3,826,800.00'),
  ).toBeInTheDocument();
  const child = within(screen.getByText(mn.finance.stockBooks.purchaseDiscount).closest('tr')!);
  expect(child.getByText('991,320.00')).toBeInTheDocument();
  expect(child.getByText('124,066,750.00')).toBeInTheDocument();
  expect(total.textContent).toBe(original);
  await user.click(toggle);
  expect(screen.queryByText(labels.receiptGross)).toBeNull();
  expect(total.textContent).toBe(original);
});

it('keeps the number beside the memo and never pairs a different receipt with the same memo', async () => {
  await report([gross, { ...discount, sourceDocId: '11', sourceDocNo: 'GR-11' }]);
  expect(screen.getByText(/GR-10/)).toHaveTextContent('Delivery');
  expect(screen.getByText(/GR-11/)).toBeInTheDocument();
  expect(screen.queryByText(labels.receiptNet)).toBeNull();
});

it('links a later discount revision to its receipt and keeps the revision number in the breakdown', async () => {
  const user = userEvent.setup();
  const label = await report([
    gross,
    {
      ...discount,
      entryId: 15,
      sourceDocType: 'RECEIPT_RECOST',
      sourceDocId: '10:2',
      sourceDocNo: 'GR-10/2',
    },
  ]);
  expect(screen.getByText('2,835,480.00 ₮')).toBeInTheDocument();
  await user.click(label);
  expect(screen.getByText(/GR-10\/2/)).toHaveTextContent(mn.finance.stockBooks.purchaseDiscount);
});

it('retains a fully discounted receipt with a zero net amount', async () => {
  await report([gross, { ...discount, debit: gross.credit, balanceAfter: '-121231270.00' }]);
  expect(screen.getByText('0 ₮')).toBeInTheDocument();
});
