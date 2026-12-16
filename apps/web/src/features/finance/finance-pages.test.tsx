import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { ACCOUNTANT_ME, bodyOf, calls, list, UUID, WAREHOUSE_ME } from '@/test/inventory-fixtures';
import { findSidebar, json, problem, renderApp, signedIn } from '@/test/render-app';
import {
  BALANCE,
  CASH_BOX,
  COUNTER_ACCOUNT,
  INVOICE,
  INVOICE_ALLOCATED,
  INVOICE_ROW,
  LEDGER,
  OPEN_ITEMS,
  PAYMENT,
  PAYMENT_ROW,
} from './finance-fixtures';

const CUSTOMER_ROW = {
  id: 9,
  code: '1001',
  kind: 'COMPANY',
  name: 'Номин дэлгүүр',
  regNo: null,
  tin: null,
  phone: null,
  status: 'ACTIVE',
  creditHold: false,
  tinPending: false,
  address: null,
  hasGps: false,
  contact: null,
};

const routes = () => ({
  'GET /api/v1/invoices': () => json({ data: [INVOICE_ROW], nextCursor: null, total: 1 }),
  'GET /api/v1/invoices/11': () => json(INVOICE),
  'GET /api/v1/payments': () => json({ data: [PAYMENT_ROW], nextCursor: null, total: 1 }),
  'GET /api/v1/payments/21': () => json(PAYMENT),
  'GET /api/v1/money-accounts': () => json([CASH_BOX]),
  'GET /api/v1/money-accounts/1/book': () =>
    json({
      data: [{ ...PAYMENT_ROW, balanceAfter: '50000.00' }],
      nextCursor: null,
      opening: '0.00',
    }),
  'GET /api/v1/customer-balances': () => list([BALANCE]),
  'GET /api/v1/customer-balances/9': () => json(BALANCE),
  'GET /api/v1/customer-balances/9/open-items': () => json({ data: OPEN_ITEMS }),
  'GET /api/v1/customer-balances/9/counter-account': () => json(COUNTER_ACCOUNT),
  'GET /api/v1/customer-balances/9/ledger': () =>
    json({ data: LEDGER, nextCursor: null, opening: '0.00' }),
  'GET /api/v1/customers': () => list([CUSTOMER_ROW]),
  'GET /api/v1/users': () => list([]),
  'GET /api/v1/gl-accounts': () => json([]),
  'GET /api/v1/finance/attention': () =>
    json({ overdueAmount: '0.00', overdueCustomers: 0, openAmount: '100000.00', openInvoices: 1 }),
});

describe('finance pages (ADR-0060 #11)', () => {
  it('shows the «Санхүү» menu to the accountant and hides it from the warehouse', async () => {
    renderApp('/', signedIn(ACCOUNTANT_ME, routes()));
    const sidebar = within(await findSidebar());
    expect(sidebar.getByRole('button', { name: mn.nav.groups.finance })).toBeInTheDocument();
    expect(sidebar.getByRole('link', { name: mn.nav.payments })).toHaveAttribute(
      'href',
      '/finance/payments',
    );
    // No invoices in the menu (owner 2026-11-27).
    expect(sidebar.queryByRole('link', { name: mn.nav.invoices })).toBeNull();
    // The settings are the admin's.
    expect(sidebar.queryByRole('link', { name: mn.nav.financeSettings })).toBeNull();
  });

  it('keeps the menu from a warehouse worker', async () => {
    renderApp('/', signedIn(WAREHOUSE_ME, routes()));
    const sidebar = within(await findSidebar());
    expect(sidebar.queryByRole('button', { name: mn.nav.groups.finance })).toBeNull();
  });

  it('lists invoices, opens one in the panel and voids it with a reason', async () => {
    const user = userEvent.setup();
    const voided = {
      ...INVOICE,
      status: 'VOID' as const,
      openAmount: '0.00',
      voidReason: 'Давхар',
    };
    const fetchMock = signedIn(ACCOUNTANT_ME, {
      ...routes(),
      'POST /api/v1/invoices/11/void': () => json(voided),
    });
    renderApp('/finance/invoices', fetchMock);
    const row = await screen.findByRole('row', { name: /Н-20261016-0001/ });
    expect(within(row).getByText('Номин дэлгүүр')).toBeInTheDocument();
    // Lists show money with ₮ (ADR-0066).
    expect(within(row).getByText('150,000₮')).toBeInTheDocument();
    expect(within(row).getByText(mn.finance.settlements.PARTIAL)).toBeInTheDocument();
    await user.click(within(row).getByText('Н-20261016-0001'));
    const panel = within(
      await screen.findByRole('dialog', {
        name: mn.finance.invoices.panelTitle.replace('{{number}}', 'Н-20261016-0001'),
      }),
    );
    expect(panel.getByRole('link', { name: '20261016_0005' })).toHaveAttribute(
      'href',
      '/sales/boards?order=5',
    );
    expect(panel.getByText('Кока кола')).toBeInTheDocument();
    expect(panel.getByRole('link', { name: 'Т-20261016-0001' })).toHaveAttribute(
      'href',
      '/finance/payments?payment=21',
    );
    // No invoice to print (owner 2026-11-27).
    expect(panel.queryByRole('link', { name: mn.finance.actions.print })).toBeNull();
    await user.click(panel.getByRole('button', { name: mn.finance.actions.other }));
    await user.click(await screen.findByRole('menuitem', { name: mn.finance.actions.void }));
    const dialog = within(
      await screen.findByRole('dialog', { name: mn.finance.invoices.voidTitle }),
    );
    await user.type(dialog.getByLabelText(mn.finance.fields.reason), 'Давхар');
    await user.click(dialog.getByRole('button', { name: mn.finance.actions.void }));
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/invoices/11/void')).toHaveLength(1),
    );
    const request = calls(fetchMock, 'POST', '/api/v1/invoices/11/void')[0];
    expect(await bodyOf(request)).toEqual({ reason: 'Давхар' });
    expect(request?.headers.get('Idempotency-Key')).toMatch(UUID);
    expect(await screen.findByText(mn.finance.invoices.voided)).toBeInTheDocument();
  });

  it('records a customer payment without invoices and opens the voucher', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(ACCOUNTANT_ME, {
      ...routes(),
      'POST /api/v1/payments': () => json(PAYMENT, 201),
    });
    renderApp('/finance/payments?new=1', fetchMock);
    const dialog = within(
      await screen.findByRole('dialog', { name: mn.finance.payments.dialog.title }),
    );
    await user.type(dialog.getByLabelText(mn.finance.payments.dialog.customer), 'Номин');
    await user.click(await screen.findByRole('option', { name: /Номин дэлгүүр/ }));
    await user.type(dialog.getByLabelText(mn.finance.payments.dialog.amount), '50000');
    // No invoices to allocate to: the server settles the oldest debt first (owner 2026-11-27).
    expect(dialog.queryByRole('row', { name: /Н-20261016-0001/ })).toBeNull();
    await user.type(
      dialog.getByLabelText(mn.finance.payments.dialog.description),
      'Жолооч тушаасан',
    );
    await user.click(dialog.getByRole('button', { name: mn.finance.payments.dialog.submit }));
    await waitFor(() => expect(calls(fetchMock, 'POST', '/api/v1/payments')).toHaveLength(1));
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/payments')[0])).toEqual({
      kind: 'CUSTOMER_PAYMENT',
      moneyAccountId: 1,
      customerId: 9,
      glAccountId: null,
      amount: '50000',
      paidOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      description: 'Жолооч тушаасан',
      reference: null,
      counterpartyName: null,
      collectedBy: null,
      allocations: null,
    });
    // The voucher opens in the panel, named after its number (slow beside other suites: every
    // finance list is read again first).
    const panel = within(
      await screen.findByRole(
        'dialog',
        { name: mn.finance.payments.panelTitle.replace('{{number}}', 'Т-20261016-0001') },
        { timeout: 12_000 },
      ),
    );
    // No invoice block on the voucher: the company does not use invoices (owner, 2026-11-27).
    expect(panel.queryByRole('link', { name: 'Н-20261016-0001' })).toBeNull();
    expect(panel.getByText(/Жолооч Дорж/)).toBeInTheDocument();
  }, 30_000);

  it('deletes a voucher from its panel with a reason; the panel closes (ADR-0362)', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(ACCOUNTANT_ME, {
      ...routes(),
      'POST /api/v1/payments/21/delete': () =>
        json({ id: 21, number: 'Т-20261016-0001', archiveId: 4 }),
    });
    renderApp('/finance/payments?payment=21', fetchMock);
    const name = mn.finance.payments.panelTitle.replace('{{number}}', 'Т-20261016-0001');
    const panel = within(await screen.findByRole('dialog', { name }));
    await user.click(panel.getByRole('button', { name: mn.finance.actions.other }));
    // Voiding stays beside it.
    expect(await screen.findByRole('menuitem', { name: mn.finance.actions.void })).toBeVisible();
    await user.click(screen.getByRole('menuitem', { name: mn.finance.payments.delete }));
    const dialog = within(
      await screen.findByRole('dialog', { name: mn.finance.payments.deleteTitle }),
    );
    const submit = dialog.getByRole('button', { name: mn.finance.payments.delete });
    expect(submit).toBeDisabled();
    await user.type(dialog.getByLabelText(mn.finance.fields.reason), 'Давхар бичсэн');
    await user.click(submit);
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/payments/21/delete')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/payments/21/delete')[0])).toEqual({
      reason: 'Давхар бичсэн',
    });
    expect(
      await screen.findByText(mn.finance.payments.deleted.replace('{{number}}', 'Т-20261016-0001')),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog', { name })).toBeNull());
  });

  it('shows the cash book of the chosen account with the balance after each voucher', async () => {
    renderApp('/finance/cash', signedIn(ACCOUNTANT_ME, routes()));
    const accounts = within(
      await screen.findByRole('navigation', { name: mn.finance.cash.accounts }),
    );
    expect(
      await accounts.findByRole('link', { name: /Касс \(Оргил Бөөний төв\)/ }),
    ).toHaveAttribute('aria-current', 'page');
    const row = await screen.findByRole('row', { name: /Т-20261016-0001/ });
    expect(within(row).getAllByText('50,000')).toHaveLength(2);
    expect(within(row).getByRole('link', { name: 'Т-20261016-0001' })).toHaveAttribute(
      'href',
      '/finance/payments?payment=21',
    );
  });

  it('lists who owes what and opens a customer ledger with its balance card', async () => {
    const user = userEvent.setup();
    renderApp('/finance/customers', signedIn(ACCOUNTANT_ME, routes()));
    const row = await screen.findByRole('row', { name: /Номин дэлгүүр/ });
    // The balance (₮) and its not-due aging bucket (plain, under its own head) read the same.
    expect(within(row).getByText('100,000₮')).toBeInTheDocument();
    expect(within(row).getByText('100,000')).toBeInTheDocument();
    // One row of heads with a cell per column, so a narrow table's columns can leave (ADR-0201).
    expect(
      screen.getByRole('columnheader', { name: mn.finance.aging.NOT_DUE }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: mn.finance.balances.agingGroup })).toBeNull();
    await user.click(within(row).getByText('Номин дэлгүүр'));
    expect(await screen.findByRole('heading', { name: 'Номин дэлгүүр' })).toBeInTheDocument();
    const card = within(await screen.findByRole('region', { name: mn.finance.balances.card }));
    expect(card.getAllByText('100,000₮').length).toBeGreaterThan(0);
    expect(card.getByText('5,000,000₮')).toBeInTheDocument();
    const ledger = await screen.findByRole('row', { name: /Н-20261016-0001/ });
    // The debit and the balance after it read the same on the first entry.
    expect(within(ledger).getAllByText('150,000')).toHaveLength(2);
    // The invoice opens over the ledger, which stays (2026-11-16, the owner).
    await user.click(within(ledger).getByRole('button', { name: 'Н-20261016-0001' }));
    expect(
      await screen.findByRole('dialog', {
        name: mn.finance.invoices.panelTitle.replace('{{number}}', 'Н-20261016-0001'),
      }),
    ).toBeInTheDocument();
  });

  it('names a return «Буцаалт» on the ledger and opens the goods that came back (ADR-0364)', async () => {
    const user = userEvent.setup();
    const returned = {
      id: 3,
      entryDate: '2026-10-17',
      kind: 'CREDIT_NOTE' as const,
      docType: 'CREDIT_NOTE' as const,
      docId: 31,
      docNumber: 'К-20261017-0001',
      debit: '0.00',
      credit: '2600.00',
      balanceAfter: '97400.00',
      createdAt: '2026-10-17T03:00:00.000Z',
    };
    const line = {
      id: 1,
      lineNo: 1,
      invoiceLineId: 111,
      productId: 7,
      productSku: '9701',
      productName: 'Кола',
      productUnitId: 70,
      uomName: 'ш',
      qty: '2',
      factorSnapshot: '1',
      qtyBase: '2',
      unitPrice: '1300.00',
      subtotal: '2600.00',
      discountAmount: '0.00',
      total: '2600.00',
      vatAmount: '236.36',
      cityTaxAmount: '0.00',
    };
    const fetchMock = signedIn(ACCOUNTANT_ME, {
      ...routes(),
      'GET /api/v1/customer-balances/9/ledger': () =>
        json({ data: [returned, ...LEDGER], nextCursor: null, opening: '0.00' }),
      'GET /api/v1/credit-notes/31': () =>
        json({
          id: 31,
          number: 'К-20261017-0001',
          invoiceId: 11,
          invoiceNumber: 'Н-20261016-0001',
          customerId: 9,
          customerCode: '1001',
          customerName: 'Номин дэлгүүр',
          noteDate: '2026-10-17',
          reason: 'PR-2026-000009',
          warehouseId: null,
          warehouseName: null,
          binId: null,
          binCode: null,
          subtotal: '2600.00',
          discountTotal: '0.00',
          total: '2600.00',
          vatTotal: '236.36',
          cityTaxTotal: '0.00',
          allocatedAmount: '2600.00',
          journalEntryId: null,
          journalNumber: null,
          lineCount: 1,
          createdAt: '2026-10-17T03:00:00.000Z',
          createdByName: null,
          lines: [line],
        }),
    });
    renderApp('/finance/customers/9', fetchMock);
    const row = within(await screen.findByRole('row', { name: /К-20261017-0001/ }));
    expect(row.getByText('Буцаалт')).toBeInTheDocument();
    await user.click(row.getByRole('button', { name: 'К-20261017-0001' }));
    const panel = within(
      await screen.findByRole('dialog', {
        name: mn.finance.creditNote.panelTitle.replace('{{number}}', 'К-20261017-0001'),
      }),
    );
    expect(await panel.findByText('Кола')).toBeInTheDocument();
    expect(panel.getByText('PR-2026-000009')).toBeInTheDocument();
    expect(panel.getByText('1,300₮')).toBeInTheDocument();
    expect(panel.getAllByText('2,600₮').length).toBeGreaterThan(0);
  });

  it('shows the home tile of overdue receivables to the accountant', async () => {
    renderApp(
      '/',
      signedIn(ACCOUNTANT_ME, {
        ...routes(),
        'GET /api/v1/inventory/attention': () => problem('FORBIDDEN', 403),
        'GET /api/v1/finance/attention': () =>
          json({
            overdueAmount: '250000.00',
            overdueCustomers: 3,
            openAmount: '1.00',
            openInvoices: 1,
          }),
      }),
    );
    expect(
      await screen.findByRole('link', { name: `${mn.home.attention.overdueReceivables}: 3` }),
    ).toHaveAttribute('href', '/finance/customers?overdue=1');
  });

  it('pairs a payment remainder with invoices oldest due first on the customer ledger', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(ACCOUNTANT_ME, {
      ...routes(),
      'POST /api/v1/finance/allocations': () =>
        json(
          {
            id: 601,
            number: 'Х-20261020-0001',
            date: '2026-10-20',
            customerId: 9,
            amount: '80000.00',
            pairs: [],
          },
          201,
        ),
    });
    renderApp('/finance/customers/9', fetchMock);
    await user.click(await screen.findByRole('button', { name: mn.finance.allocations.action }));
    const dialog = within(
      await screen.findByRole('dialog', { name: mn.finance.allocations.title }),
    );
    // Two credits: nothing is chosen for the accountant, and nothing is sent without one.
    await dialog.findByRole('radio', { name: 'Т-20261020-0002' });
    await user.click(dialog.getByRole('button', { name: mn.finance.allocations.submit }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(mn.finance.allocations.chooseCredit);
    await user.click(dialog.getByRole('radio', { name: 'Т-20261020-0002' }));
    await user.click(dialog.getByRole('button', { name: mn.finance.allocations.oldestFirst }));
    // The older invoice (due 2026-10-31) is settled whole first, the rest goes on the next one.
    const amount = (number: string) =>
      dialog.getByLabelText(`${mn.finance.allocations.amount}: ${number}`);
    expect(amount('Н-20261001-0003')).toHaveValue('30,000');
    expect(amount('Н-20261016-0001')).toHaveValue('50,000');
    expect(calls(fetchMock, 'POST', '/api/v1/finance/allocations')).toHaveLength(0);
    // More than the invoice still owes is refused before sending.
    await user.clear(amount('Н-20261001-0003'));
    await user.click(amount('Н-20261001-0003'));
    await user.paste('35000');
    expect(await dialog.findByRole('alert')).toHaveTextContent(
      mn.finance.allocations.overDebit.replace('{{number}}', 'Н-20261001-0003'),
    );
    await user.clear(amount('Н-20261001-0003'));
    await user.click(amount('Н-20261001-0003'));
    await user.paste('30000');
    await user.click(dialog.getByRole('button', { name: mn.finance.allocations.submit }));
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/finance/allocations')).toHaveLength(1),
    );
    const request = calls(fetchMock, 'POST', '/api/v1/finance/allocations')[0];
    expect(await bodyOf(request)).toEqual({
      customerId: 9,
      date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      description: null,
      pairs: [
        { debitItemId: 502, creditItemId: 503, amount: '30000' },
        { debitItemId: 501, creditItemId: 503, amount: '50000' },
      ],
    });
    expect(request?.headers.get('Idempotency-Key')).toMatch(UUID);
    expect(
      await screen.findByText(mn.finance.allocations.done.replace('{{number}}', 'Х-20261020-0001')),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  }, 15_000);

  it('opens the allocation dialog from the address', async () => {
    renderApp('/finance/customers/9?allocate=1', signedIn(ACCOUNTANT_ME, routes()));
    const dialog = within(
      await screen.findByRole('dialog', { name: mn.finance.allocations.title }),
    );
    expect(await dialog.findByRole('row', { name: /К-20261018-0001/ })).toBeInTheDocument();
  });

  it('reverses an allocation from the invoice panel with a reason', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(ACCOUNTANT_ME, {
      ...routes(),
      'GET /api/v1/invoices/11': () => json(INVOICE_ALLOCATED),
      'POST /api/v1/finance/allocations/601/reverse': () =>
        json({ id: 602, number: 'Х-20261020-0002' }),
    });
    renderApp('/finance/invoices?invoice=11', fetchMock);
    const panel = within(
      await screen.findByRole('dialog', {
        name: mn.finance.invoices.panelTitle.replace('{{number}}', 'Н-20261016-0001'),
      }),
    );
    const row = within(await panel.findByRole('row', { name: /Х-20261020-0001/ }));
    expect(row.getByText(mn.finance.arKinds.ALLOCATION)).toBeInTheDocument();
    // A payment's own allocation is voided with its voucher, not from here.
    expect(
      panel.queryByRole('button', { name: `Т-20261016-0001: ${mn.common.actions}` }),
    ).toBeNull();
    await user.click(row.getByRole('button', { name: `Х-20261020-0001: ${mn.common.actions}` }));
    await user.click(await screen.findByRole('menuitem', { name: mn.finance.allocations.reverse }));
    const dialog = within(
      await screen.findByRole('dialog', { name: mn.finance.allocations.reverseTitle }),
    );
    await user.type(dialog.getByLabelText(mn.finance.fields.reason), 'Буруу тулгасан');
    await user.click(dialog.getByRole('button', { name: mn.finance.allocations.reverse }));
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/finance/allocations/601/reverse')).toHaveLength(1),
    );
    const request = calls(fetchMock, 'POST', '/api/v1/finance/allocations/601/reverse')[0];
    expect(await bodyOf(request)).toEqual({ reason: 'Буруу тулгасан' });
    expect(request?.headers.get('Idempotency-Key')).toMatch(UUID);
    expect(await screen.findByText(mn.finance.allocations.reversed)).toBeInTheDocument();
  }, 15_000);
});
