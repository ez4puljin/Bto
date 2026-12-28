import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { beforeEach, expect, it, vi } from 'vitest';
import { ADMIN_ME, json, problem, renderApp, signedIn } from '@/test/render-app';
import type { LedgerLine } from './book-api';

const labels = mn.reports.ledger.table;
const party = {
  partyId: '7',
  kind: 'SUPPLIER' as const,
  refId: 7,
  code: '10607',
  name: 'Supplier & Co',
};
const plain: LedgerLine = {
  lineId: 30,
  entryId: 12,
  entryNumber: 'J-12',
  entryDate: '2026-12-11',
  entryDescription: 'GR-12',
  system: 'BTO',
  sourceDocType: 'GOODS_RECEIPT',
  sourceDocId: '12',
  sourceDocNo: 'GR-12',
  documentId: 12,
  documentNumber: 'GR-12',
  lineDescription: null,
  memo: 'Second',
  orderNumber: null,
  debit: '0.00',
  credit: '6159200.00',
  balanceAfter: '-8994680.00',
  counters: ['D:150101', 'D:610101'],
  party,
  creator: null,
};
const gross: LedgerLine = {
  ...plain,
  lineId: 20,
  entryId: 10,
  entryDate: '2026-12-10',
  sourceDocId: '10',
  sourceDocNo: 'GR-10',
  memo: 'Delivery',
  credit: '3826800.00',
  balanceAfter: '-3826800.00',
};
const discount: LedgerLine = {
  ...gross,
  lineId: 21,
  debit: '991320.00',
  credit: '0.00',
  balanceAfter: '-2835480.00',
  lineDescription: mn.finance.stockBooks.purchaseDiscount,
  counters: ['C:520202'],
};
const totals = {
  opening: '0.00',
  debit: '991320.00',
  credit: '9986000.00',
  closing: '-8994680.00',
};

const saved: { blob: Blob; name: string }[] = [];
vi.mock('@/lib/download', () => ({
  saveBlob: (blob: Blob, name: string) => saved.push({ blob, name }),
}));

beforeEach(() => {
  saved.length = 0;
});

async function openReport(lines: () => Response | Promise<Response>) {
  const row = { ...totals, accountId: 3, code: '310101', control: 'PAYABLE', name: 'AP', party };
  renderApp(
    '/reports/party-ledger?from=2026-12-01&to=2026-12-28&dt=1&sn=Supplier',
    signedIn(ADMIN_ME, {
      'GET /api/v1/reports/book-options': () =>
        json({ warehouses: [], users: [], customerCategories: [] }),
      'GET /api/v1/finance/reports/ledger/accounts': () => json({ data: [] }),
      'GET /api/v1/finance/reports/ledger': () => json({ ...totals, kind: 'PARTY', data: [row] }),
      'GET /api/v1/finance/reports/ledger/lines': lines,
    }),
  );
  await screen.findByText('310101', {}, { timeout: 10_000 });
  return screen.getByRole('button', { name: mn.reports.common.excel });
}

const answer = () => json({ data: [gross, discount, plain], truncated: false, opening: '0.00' });

/** The sheet's cells by their address: an amount as its number, a text as it reads. */
async function sheetOf(blob: Blob) {
  const text = new TextDecoder().decode(await blob.arrayBuffer());
  const xml = /<worksheet[\s\S]*<\/worksheet>/.exec(text)?.[0] ?? '';
  const sheet = new DOMParser().parseFromString(xml, 'application/xml');
  const cells = new Map<string, string>();
  for (const cell of sheet.querySelectorAll('c')) {
    if (cell.textContent) cells.set(cell.getAttribute('r') ?? '', cell.textContent);
  }
  const merges = [...sheet.querySelectorAll('mergeCell')].map((m) => m.getAttribute('ref'));
  return { cells, merges };
}

it('writes the paper as it stands on screen, a closed receipt closed and an open one open', async () => {
  const user = userEvent.setup();
  const button = await openReport(answer);
  const receipt = await screen.findByText(/GR-10/);
  await user.click(button);
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]?.name).toBe('avlaga-oglog-2026-12-01-2026-12-28.xlsx');
  const closed = await sheetOf(saved[0]!.blob);
  const at = (ref: string) => closed.cells.get(ref);
  expect(at('A1')).toBe(mn.reports.ledger.titles.PARTY);
  expect(at('G2')).toBe('2026-12-01 – 2026-12-28');
  expect(at('A4')).toContain('Supplier');
  // The head in two rows: code and name down both, each pair of amounts under its group.
  expect([at('A6'), at('B6'), at('C6'), at('E6'), at('G6')]).toEqual([
    labels.code,
    labels.name,
    labels.opening,
    labels.turnover,
    labels.closing,
  ]);
  expect([at('C7'), at('H7')]).toEqual([labels.debit, labels.credit]);
  expect(closed.merges).toEqual(expect.arrayContaining(['A1:H1', 'A6:A7', 'B6:B7', 'C6:D6']));
  // The account, its party, then the lines.
  expect([at('A8'), at('B8'), at('C8'), at('E8'), at('F8'), at('H8')]).toEqual([
    '310101',
    'AP',
    '0',
    '991320.00',
    '9986000.00',
    '8994680.00',
  ]);
  expect([at('A9'), at('B9')]).toEqual(['10607', 'Supplier & Co']);
  expect(at('A10')).toBe('2026-12-10 · GR-10 · Delivery');
  expect(at('C10')).toBe(`${labels.receiptNet} 2,835,480.00 ₮`);
  expect([at('E10'), at('F10'), at('H10')]).toEqual(['991320.00', '3826800.00', '2835480.00']);
  expect(at('A11')).toBe('2026-12-11 · GR-12 · Second');
  expect(at('C11')).toContain('150101');
  expect(closed.merges).toEqual(expect.arrayContaining(['A10:B10', 'C10:D10', 'A11:B11']));
  expect(at('A12')).toBe(mn.reports.prompt.total);
  expect(at('F12')).toBe('9986000.00');

  await user.click(receipt);
  await user.click(button);
  await waitFor(() => expect(saved).toHaveLength(2));
  const opened = await sheetOf(saved[1]!.blob);
  expect(opened.cells.get('A11')).toBe(labels.receiptGross);
  expect(opened.cells.get('A12')).toBe(mn.finance.stockBooks.purchaseDiscount);
  expect(opened.cells.get('A13')).toBe('2026-12-11 · GR-12 · Second');
});

it('waits for the open rows to be read before it writes the file', async () => {
  const user = userEvent.setup();
  let release: (response: Response) => void = () => undefined;
  const button = await openReport(() => new Promise((resolve) => (release = resolve)));
  await user.click(button);
  expect(await screen.findByText(mn.reports.prompt.excelWaiting)).toBeInTheDocument();
  expect(button).toBeDisabled();
  expect(saved).toHaveLength(0);
  release(answer());
  await waitFor(() => expect(saved).toHaveLength(1));
  const sheet = await sheetOf(saved[0]!.blob);
  expect(sheet.cells.get('A11')).toBe('2026-12-11 · GR-12 · Second');
  expect(button).toBeEnabled();
});

it('gives no file when the detail of a row could not be read', async () => {
  const user = userEvent.setup();
  const button = await openReport(() => problem('INTERNAL', 500));
  await screen.findByRole('alert');
  await user.click(button);
  expect(await screen.findByText(mn.reports.prompt.excelFailed)).toBeInTheDocument();
  expect(saved).toHaveLength(0);
});
