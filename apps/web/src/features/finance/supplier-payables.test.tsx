import { screen, waitFor, within } from '@testing-library/react';
import { addDays, businessDate as today, businessMonthStart } from '@tugeel/shared/time';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it, vi } from 'vitest';
import { ACCOUNTANT_ME, calls, list } from '@/test/inventory-fixtures';
import { choose } from '@/test/choose';
import { ADMIN_ME, findSidebar, json, renderApp, signedIn } from '@/test/render-app';
import type { PayableEntry, PayableOpenItem, SupplierBalance } from './api';
import { ACCOUNTS, CASH_BOX } from './finance-fixtures';

const STAMP = '2026-10-20T03:00:00.000Z';
const SUPPLIER: SupplierBalance = {
  supplierId: 5,
  code: '010',
  name: 'МСМ ХХК',
  status: 'ACTIVE',
  balance: '26400.00',
  oldestBillDate: '2026-10-18',
  latestBillDate: '2026-11-20',
  updatedAt: STAMP,
};
const isKh = (req: Request) => new URL(req.url).searchParams.get('site') === 'kharkhorin';
const emptyLedger = { data: [], nextCursor: null, opening: '0.00' };
const LISTED = {
  muronBalance: '26400.00',
  kharkhorinBalance: '0.00',
  ...SUPPLIER,
  categoryPath: 'Архи',
  segments: [{ id: 9, name: 'Том нийлүүлэгч' }],
};
const LEDGER: PayableEntry[] = [
  {
    id: 92,
    entryDate: '2026-10-20',
    kind: 'MANUAL',
    docType: 'JOURNAL',
    docId: 44,
    docNumber: 'Ж-20261020-0002',
    debit: '10000.00',
    credit: '0.00',
    balanceAfter: '26400.00',
    createdAt: STAMP,
    confirmedBy: null,
  },
  {
    id: 91,
    entryDate: '2026-10-18',
    kind: 'BILL',
    docType: 'RECEIPT',
    docId: 7,
    docNumber: 'GR-20261018-0001',
    debit: '0.00',
    credit: '36400.00',
    balanceAfter: '36400.00',
    createdAt: STAMP,
    confirmedBy: 'Б. Нягтлан',
  },
];
const item = (
  id: number,
  side: 'DEBIT' | 'CREDIT',
  kind: PayableOpenItem['kind'],
  number: string,
  date: string,
  open: string,
): PayableOpenItem => ({
  id,
  side,
  kind,
  documentType: kind === 'MANUAL' ? 'JOURNAL' : 'RECEIPT',
  documentId: id,
  number,
  itemDate: date,
  dueDate: date,
  amount: open,
  openAmount: open,
});
const OPEN_ITEMS: PayableOpenItem[] = [
  item(701, 'CREDIT', 'BILL', 'GR-20261018-0001', '2026-10-18', '6400.00'),
  item(702, 'CREDIT', 'BILL', 'GR-20261015-0004', '2026-10-15', '30000.00'),
  item(703, 'DEBIT', 'MANUAL', 'Ж-20261020-0002', '2026-10-20', '10000.00'),
];

const routes = () => ({
  'GET /api/v1/supplier-balances': () => list([LISTED]),
  'GET /api/v1/supplier-balances/5': (req: Request) =>
    json(isKh(req) ? { ...SUPPLIER, balance: '0.00' } : SUPPLIER),
  'GET /api/v1/supplier-balances/5/ledger': (req: Request) =>
    json(isKh(req) ? emptyLedger : { data: LEDGER, nextCursor: null, opening: '0.00' }),
  'GET /api/v1/supplier-balances/5/open-items': () => json({ data: OPEN_ITEMS }),
  'GET /api/v1/gl-accounts': () =>
    json([
      ...ACCOUNTS,
      {
        ...ACCOUNTS[0],
        id: 12,
        code: '310101',
        name: 'Дансны өглөг',
        kind: 'LIABILITY',
        role: 'AP',
      },
    ]),
  'GET /api/v1/money-accounts': () => json([CASH_BOX]),
  'GET /api/v1/journal-entries': () => json({ data: [], nextCursor: null }),
  'GET /api/v1/receipts': () =>
    list([
      {
        id: 8,
        number: 'GR-20261019-0002',
        supplierId: 5,
        supplierName: 'МСМ ХХК',
        supplierDocNo: null,
        supplierDocDate: '2026-10-19',
        status: 'POSTED',
        costingStatus: 'PENDING',
        paymentMethod: 'CREDIT',
        origin: 'MANUAL',
        originRef: null,
        lineCount: 2,
        netAmount: '5000.00',
        effectiveDate: '2026-10-19',
        createdAt: STAMP,
      },
    ]),
  'GET /api/v1/suppliers': () =>
    list([
      {
        id: 5,
        code: '010',
        name: 'МСМ ХХК',
        tin: null,
        phone: null,
        vatPayer: true,
        status: 'ACTIVE',
      },
    ]),
});

describe('supplier payables (F3, ADR-0091)', () => {
  it('links the supplier name to a new tab and keeps the original list open', async () => {
    const user = userEvent.setup();
    renderApp('/', signedIn(ACCOUNTANT_ME, routes()));
    const sidebar = within(await findSidebar());
    await user.click(sidebar.getByRole('link', { name: mn.nav.supplierBalances }));
    const row = await screen.findByRole('row', { name: /МСМ ХХК/ });
    expect(within(row).getByText('26,400₮')).toBeInTheDocument();
    const link = within(row).getByRole('link', { name: 'МСМ ХХК' });
    expect(link).toHaveAttribute('href', '/finance/suppliers/5');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener');
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    try {
      await user.click(link);
      expect(open).not.toHaveBeenCalled();
      expect(row).toBeInTheDocument();
    } finally {
      open.mockRestore();
    }
  });

  it('shows both balances on the same supplier row without selecting a site', async () => {
    const fetchMock = signedIn(ACCOUNTANT_ME, {
      ...routes(),
      'GET /api/v1/supplier-balances': () =>
        list([{ ...LISTED, balance: '35600.00', kharkhorinBalance: '9200.00' }]),
    });
    renderApp('/finance/suppliers?q=010', fetchMock);
    const row = await screen.findByRole('row', { name: /МСМ ХХК/ });
    expect(row).toHaveTextContent('26,400₮');
    expect(row).toHaveTextContent('9,200₮');
    expect(row).not.toHaveTextContent('35,600₮');
    expect(screen.queryByRole('button', { name: mn.brand.places.kharkhorin })).toBeNull();
    expect(within(row).getByRole('link')).toHaveAttribute('href', '/finance/suppliers/5');
    expect(
      new URL(calls(fetchMock, 'GET', '/api/v1/supplier-balances')[0]!.url).searchParams.get('q'),
    ).toBe('010');
  });

  it('shows two independent openings, movements, pending receipts and totals for one period', async () => {
    const fetchMock = signedIn(ACCOUNTANT_ME, {
      ...routes(),
      'GET /api/v1/supplier-balances/5': (req) =>
        json(isKh(req) ? { ...SUPPLIER, balance: '9200.00' } : SUPPLIER),
      'GET /api/v1/supplier-balances/5/ledger': (req) =>
        json(
          isKh(req)
            ? {
                data: [{ ...LEDGER[0], docNumber: 'KH-1234', debit: '800.00' }],
                nextCursor: null,
                opening: '10000.00',
              }
            : { data: LEDGER, nextCursor: null, opening: '0.00' },
        ),
      'GET /api/v1/receipts': () =>
        list([
          {
            id: 90,
            number: 'KH-PENDING',
            counterAccountCode: '310104',
            supplierDocDate: '2026-10-20',
            status: 'POSTED',
            costingStatus: 'PENDING',
          },
        ]),
    });
    renderApp('/finance/suppliers/5?from=2026-10-01&to=2026-10-31', fetchMock);
    expect(await screen.findByText('GR-20261018-0001')).toBeInTheDocument();
    expect(await screen.findByText('KH-1234')).toBeInTheDocument();
    const muron = screen.getByRole('region', { name: mn.brand.places.muron });
    const kh = screen.getByRole('region', { name: mn.brand.places.kharkhorin });
    expect(kh).toHaveTextContent('KH-PENDING');
    expect(muron).not.toHaveTextContent('KH-PENDING');
    expect(kh).not.toHaveTextContent('GR-20261018-0001');
    expect(kh).toHaveTextContent('9,200');
    expect(kh).toHaveTextContent('10,000');
    expect(muron).toHaveTextContent('26,400₮');
    expect(muron).not.toHaveTextContent('KH-1234');
    expect(screen.queryByRole('button', { name: mn.brand.places.muron })).toBeNull();
    const queries = calls(fetchMock, 'GET', '/api/v1/supplier-balances/5/ledger').map(
      (req) => new URL(req.url).searchParams,
    );
    expect(queries.map((q) => q.get('site')).sort()).toEqual(['kharkhorin', 'muron']);
    for (const query of queries) {
      expect(query.get('from')).toBe('2026-10-01');
      expect(query.get('to')).toBe('2026-10-31');
    }
  });

  it('titles the supplier tab with the name and links to its bills', async () => {
    renderApp('/finance/suppliers/5', signedIn(ACCOUNTANT_ME, routes()));
    expect(await screen.findByRole('heading', { name: 'МСМ ХХК' })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe(`МСМ ХХК · ${mn.app.name}`));
    const bill = await screen.findByRole('row', { name: /GR-20261018-0001/ });
    expect(within(bill).getByText(mn.finance.apKinds.BILL)).toBeInTheDocument();
    expect(within(bill).getByRole('link', { name: 'GR-20261018-0001' })).toHaveAttribute(
      'href',
      '/inventory/receipts/7',
    );
    expect(screen.getByText(mn.finance.payables.howToPayDirect)).toBeInTheDocument();
  });

  it('keeps the supplier and current balance above a page-length ledger', async () => {
    renderApp('/finance/suppliers/5', signedIn(ACCOUNTANT_ME, routes()));
    const row = await screen.findByRole('row', { name: /GR-20261018-0001/ });
    const card = row.closest<HTMLElement>('[data-slot="list-card"]')!;
    expect(card).not.toHaveClass('overflow-auto');
    const strip = within(card).getByText(SUPPLIER.name).closest('.sticky');
    expect(strip).toHaveTextContent(mn.finance.payables.owedNow);
    expect(strip).toHaveTextContent('26,400');
    expect(within(card).getAllByRole('columnheader')).toHaveLength(9);
  });

  it('nets the bill once across pages, retaining the link and the balance after an intervening payment', async () => {
    const bill = { ...LEDGER[1], contractDiscount: '3600.00', invoiceDiscount: '0.00' };
    const debit = {
      ...bill,
      id: 93,
      kind: 'RECOST',
      entryDate: '2026-10-21',
      debit: '3600.00',
      credit: '0.00',
    };
    renderApp(
      '/finance/suppliers/5',
      signedIn(ACCOUNTANT_ME, {
        ...routes(),
        'GET /api/v1/supplier-balances/5/ledger': (req) =>
          isKh(req)
            ? json(emptyLedger)
            : new URL(req.url).searchParams.has('cursor')
              ? json({ data: [bill], nextCursor: null, opening: '0.00' })
              : json({ data: [debit, LEDGER[0]], nextCursor: 'older', opening: '0.00' }),
      }),
    );
    const row = await screen.findByRole('row', { name: /GR-20261018-0001/ });
    expect(within(row).getByRole('link')).toHaveAttribute('href', '/inventory/receipts/7');
    expect(row).toHaveTextContent('36,400');
    expect(row).toHaveTextContent('3,600');
    expect(row).toHaveTextContent(mn.finance.contract.byContract);
    expect(row).toHaveTextContent('32,800');
    expect(screen.getByRole('row', { name: /20261020-0002/ })).toHaveTextContent('22,800');
    expect(
      screen.queryByRole('button', { name: mn.finance.contract.title }),
    ).not.toBeInTheDocument();
  });
  it('keeps the original gross when a later discount is outside the selected period', async () => {
    const bill = { ...LEDGER[1], contractDiscount: '3600.00' };
    renderApp(
      '/finance/suppliers/5',
      signedIn(ACCOUNTANT_ME, {
        ...routes(),
        'GET /api/v1/supplier-balances/5/ledger': (req) =>
          json(isKh(req) ? emptyLedger : { data: [bill], nextCursor: null, opening: '0.00' }),
      }),
    );
    const row = await screen.findByRole('row', { name: /GR-20261018-0001/ });
    expect(row).toHaveTextContent('36,400');
    expect(row).not.toHaveTextContent('40,000');
    expect(row).not.toHaveTextContent(mn.finance.contract.byContract);
  });

  it('shows the saved agreement preview without writing until the admin explicitly confirms', async () => {
    const user = userEvent.setup();
    const url = '/api/v1/supplier-balances/5/contract';
    const rules = {
      revision: 1,
      start: '2026-10-01',
      end: '',
      enabled: true,
      rate: '10',
      groups: [],
      products: [],
    };
    const preview = {
      revision: 1,
      token: 'a'.repeat(64),
      total: '3640.00',
      bills: [
        {
          date: '2026-10-18',
          number: 'GR-OLD',
          gross: '36400.00',
          discount: '3640.00',
          net: '32760.00',
        },
      ],
    };
    const fetchMock = signedIn(ADMIN_ME, {
      ...routes(),
      [`GET ${url}`]: () =>
        json({ items: [], history: [{ rules, savedAt: STAMP, savedBy: 1 }], bills: [] }),
      [`GET ${url}/backfill`]: () => json(preview),
      [`PUT ${url}/backfill`]: () => json(preview),
    });
    renderApp('/finance/suppliers/5', fetchMock);
    await user.click(await screen.findByRole('button', { name: mn.finance.contract.title }));
    await user.click(await screen.findByRole('button', { name: mn.finance.contract.backfill }));
    expect(await screen.findByText('GR-OLD')).toBeInTheDocument();
    expect(calls(fetchMock, 'PUT', url + '/backfill')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: mn.finance.contract.confirmPrior }));
    await waitFor(() => expect(calls(fetchMock, 'PUT', url + '/backfill')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText('GR-OLD')).not.toBeInTheDocument());
  });

  it('filters by category and segment and shows the owner’s columns', async () => {
    const fetchMock = signedIn(ACCOUNTANT_ME, {
      ...routes(),
      'GET /api/v1/supplier-categories': () =>
        json([
          {
            id: 4,
            parentId: null,
            name: 'Архи',
            path: 'Архи',
            active: true,
            sort: 0,
            supplierCount: 1,
          },
        ]),
      'GET /api/v1/segments': () =>
        list([
          {
            id: 9,
            entity: 'SUPPLIER',
            kind: 'RULES',
            name: 'Том нийлүүлэгч',
            description: null,
            definition: { match: 'ALL', groups: [] },
            appPosition: null,
            archivedAt: null,
            createdAt: STAMP,
            updatedAt: STAMP,
          },
        ]),
    });
    const { router } = renderApp('/finance/suppliers?category=4&segment=9&q=MC', fetchMock);
    const row = await screen.findByRole('row', { name: /МСМ ХХК/ });
    const user = userEvent.setup();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    try {
      await user.click(within(row).getByText('010'));
      expect(open).toHaveBeenCalledExactlyOnceWith('/finance/suppliers/5', '_blank', 'noopener');
      expect(router.state.location.pathname).toBe('/finance/suppliers');
      expect(router.state.location.search).toBe('?category=4&segment=9&q=MC');
      expect(screen.getByDisplayValue('MC')).toBeInTheDocument();
      expect(row).toBeInTheDocument();
    } finally {
      open.mockRestore();
    }
    expect(within(row).getByText('Архи')).toBeInTheDocument();
    expect(within(row).getByText('Том нийлүүлэгч')).toBeInTheDocument();
    expect(within(row).getByText('2026-11-20')).toBeInTheDocument();
    for (const site of ['muron', 'kharkhorin'] as const)
      expect(
        screen.getByRole('columnheader', {
          name: mn.brand.places[site] + ' · ' + mn.finance.payables.balance,
        }),
      ).toBeInTheDocument();
    for (const name of ['code', 'name', 'category', 'segment', 'latestBill'] as const) {
      expect(
        screen.getByRole('columnheader', { name: mn.finance.payables[name] }),
      ).toBeInTheDocument();
    }
    const request = calls(fetchMock, 'GET', '/api/v1/supplier-balances')[0];
    const query = new URL(request?.url ?? '').searchParams;
    expect(query.get('categoryId')).toBe('4');
    expect(query.get('segmentId')).toBe('9');
  });

  it('shows the supplier’s report for this month: confirmed receipts green, waiting ones apart', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(ACCOUNTANT_ME, routes());
    renderApp('/finance/suppliers/5', fetchMock);
    const bill = await screen.findByRole('row', { name: /GR-20261018-0001/ });
    expect(within(bill).getByText('Б. Нягтлан')).toBeInTheDocument();
    expect(bill).toHaveAttribute('data-confirmed', 'true');
    const waiting = screen.getByRole('row', { name: /GR-20261019-0002/ });
    expect(waiting).toHaveAttribute('data-pending', 'true');
    expect(within(waiting).getByText(mn.finance.payables.notConfirmed)).toBeInTheDocument();
    // Oldest first: the opening, the bill, the waiting receipt, the payment, the closing.
    const order = screen
      .getAllByRole('row')
      .map((row) => row.textContent ?? '')
      .filter((text) => /GR-|Ж-/.test(text));
    expect(order.map((text) => /GR-20261018|GR-20261019|Ж-/.exec(text)?.[0])).toEqual([
      'GR-20261018',
      'GR-20261019',
      'Ж-',
    ]);
    // This month by default; «Өмнөх сар» moves the period.
    const ledgerUrl = () =>
      new URL(calls(fetchMock, 'GET', '/api/v1/supplier-balances/5/ledger').at(-1)?.url ?? '');
    expect(ledgerUrl().searchParams.get('from')).toMatch(/^\d{4}-\d{2}-01$/);
    expect(screen.getByRole('button', { name: mn.finance.payables.thisMonth })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(screen.getByRole('button', { name: mn.finance.payables.previousMonth }));
    expect(
      await screen.findByRole('button', { name: mn.finance.payables.previousMonth, pressed: true }),
    ).toBeInTheDocument();
    await waitFor(() => expect(ledgerUrl().searchParams.get('to')).not.toBe(today()));
    const moved = ledgerUrl().searchParams;
    expect(moved.get('from')).toMatch(/^\d{4}-\d{2}-01$/);
    expect(moved.get('to')).toBe(addDays(businessMonthStart(), -1));
    await waitFor(() =>
      expect(
        screen.getAllByRole('columnheader', { name: mn.finance.payables.confirmedBy }),
      ).toHaveLength(2),
    );
    expect(
      screen.queryByRole('button', { name: mn.finance.allocations.action }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: mn.finance.payables.pendingReceipts })).toHaveAttribute(
      'href',
      '/inventory/receipts?supplierId=5&costing=pending',
    );
  });

  it('asks for the supplier of a manual line on the payables account', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(ACCOUNTANT_ME, routes());
    renderApp('/finance/journal?new=1', fetchMock);
    const dialog = within(
      await screen.findByRole('dialog', { name: mn.finance.journal.dialog.title }),
    );
    await user.type(
      dialog.getByLabelText(mn.finance.journal.dialog.descriptionField),
      'Нийлүүлэгчид төлөв',
    );
    await choose(user, dialog.getByLabelText(`${mn.finance.journal.dialog.account} 1`), /^310101/);
    await user.type(dialog.getByLabelText(`${mn.finance.journal.dialog.debit} 1`), '10000');
    await choose(user, dialog.getByLabelText(`${mn.finance.journal.dialog.account} 2`), /^100101/);
    await user.type(dialog.getByLabelText(`${mn.finance.journal.dialog.credit} 2`), '10000');
    await user.click(dialog.getByRole('button', { name: mn.finance.journal.dialog.submit }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(
      mn.finance.journal.dialog.lineDetailsMissing,
    );
    expect(calls(fetchMock, 'POST', '/api/v1/journal-entries')).toHaveLength(0);
    expect(dialog.getByLabelText(`${mn.finance.journal.dialog.supplier} 1`)).toBeInTheDocument();
  }, 15_000);
});
