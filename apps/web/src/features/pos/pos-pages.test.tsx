import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { CASH_BOX } from '@/features/finance/finance-fixtures';
import { ACCOUNTANT_ME, bodyOf, calls, list, UUID, WAREHOUSE_ME } from '@/test/inventory-fixtures';
import { findSidebar, json, renderApp, signedIn } from '@/test/render-app';
import {
  CASHIER,
  HANDED_OVER,
  JUICE,
  JUICE_SUMMARY,
  NODE,
  POS_SETTINGS,
  QUICK_GROUPS,
  SALE,
  SALE_ROW,
  SALES_SUMMARY,
  SHIFT,
  TILL,
  VOID,
  VOID_ROW,
} from './pos-fixtures';

const routes = () => ({
  'GET /api/v1/pos/settings': () => json(POS_SETTINGS),
  'GET /api/v1/pos/edge-nodes': () => json([NODE]),
  'GET /api/v1/pos/tills': () => json([TILL]),
  'GET /api/v1/pos/cashiers': () => json([CASHIER]),
  'GET /api/v1/pos/shifts': () => list([SHIFT]),
  'GET /api/v1/pos/shifts/21': () => json(SHIFT),
  'GET /api/v1/pos/sales': () => json({ data: [SALE_ROW], nextCursor: null, total: 1 }),
  'GET /api/v1/pos/sales/51': () => json(SALE),
  'GET /api/v1/pos/sales/summary': () => json(SALES_SUMMARY),
  'GET /api/v1/pos/voids': () =>
    json({ data: [VOID_ROW], nextCursor: null, total: 1, sum: '7000.00' }),
  'GET /api/v1/pos/voids/81': () => json(VOID),
  'GET /api/v1/pos/quick-buttons': () => json(QUICK_GROUPS),
  'GET /api/v1/pos/attention': () =>
    json({ openShifts: 0, shiftsToHandOver: 2, openShortfalls: 1, rejections: 0 }),
  'GET /api/v1/money-accounts': () => json([CASH_BOX]),
  'GET /api/v1/users': () => list([]),
  'GET /api/v1/warehouses': () =>
    list([
      { id: 3, code: 'SM', name: 'Супермаркет', kind: 'STORE', branchId: 1, status: 'ACTIVE' },
      {
        id: 7,
        code: 'WH7',
        name: 'Жижиглэн архи',
        kind: 'WHOLESALE',
        branchId: 1,
        status: 'ACTIVE',
      },
    ]),
  'GET /api/v1/finance/attention': () =>
    json({ overdueAmount: '0.00', overdueCustomers: 0, openAmount: '0.00', openInvoices: 0 }),
});

describe('supermarket pages (ADR-0063 #8)', () => {
  it('shows the «Супермаркет» menu to the admin', async () => {
    renderApp('/', signedIn(undefined, routes()));
    const sidebar = within(await findSidebar());
    expect(sidebar.getByRole('button', { name: mn.nav.groups.pos })).toBeInTheDocument();
    expect(sidebar.getByRole('link', { name: mn.nav.posShifts })).toHaveAttribute(
      'href',
      '/pos/shifts',
    );
    expect(sidebar.getByRole('link', { name: mn.nav.posVoids })).toHaveAttribute(
      'href',
      '/pos/voids',
    );
    expect(sidebar.getByRole('link', { name: mn.nav.posQuickButtons })).toHaveAttribute(
      'href',
      '/pos/quick-buttons',
    );
  });

  it('shows a warehouse worker only «Борлуулалтын биелэлт» of the menu (ADR-0394)', async () => {
    renderApp('/', signedIn(WAREHOUSE_ME, routes()));
    const sidebar = within(await findSidebar());
    expect(sidebar.getByRole('link', { name: mn.nav.posProgress })).toHaveAttribute(
      'href',
      '/pos/progress',
    );
    for (const name of [mn.nav.posShifts, mn.nav.posVoids, mn.nav.posQuickButtons]) {
      expect(sidebar.queryByRole('link', { name })).toBeNull();
    }
  });

  it('shows the accountant the home tile of shifts waiting for their cash', async () => {
    renderApp(
      '/',
      signedIn(ACCOUNTANT_ME, {
        ...routes(),
        'GET /api/v1/inventory/attention': () => json({}, 403),
      }),
    );
    expect(
      await screen.findByRole('link', { name: `${mn.home.attention.shiftsToHandOver}: 2` }),
    ).toHaveAttribute('href', '/pos/shifts?status=CLOSED');
  });

  it('lists the edge servers and the tills and creates a till', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(undefined, {
      ...routes(),
      'POST /api/v1/pos/tills': () => json({ ...TILL, id: 12, code: 'К2', name: 'Касс 2' }, 201),
      'GET /api/v1/pos/tills/12': () => json({ ...TILL, id: 12, code: 'К2', name: 'Касс 2' }),
    });
    // The tills live inside «Посын тохиргоо» (owner 2026-12-02), each a card to its page (ADR-0289).
    renderApp('/pos/settings?new=1', fetchMock);
    expect((await screen.findAllByText('SM1')).length).toBeGreaterThan(0);
    expect(await screen.findByRole('link', { name: /Касс 1/, hidden: true })).toHaveAttribute(
      'href',
      '/pos/settings/tills/11',
    );
    // No printer here: the cashier picks it in the POS app on their own PC.
    expect(screen.queryByText('192.168.1.31:9100')).toBeNull();
    const dialog = within(await screen.findByRole('dialog', { name: mn.pos.tills.dialogTitle }));
    await user.type(dialog.getByLabelText(mn.pos.fields.code), 'к2');
    await user.type(dialog.getByLabelText(mn.pos.fields.name), 'Касс 2');
    expect(dialog.queryByLabelText(mn.pos.fields.printerHost)).toBeNull();
    expect(dialog.queryByLabelText(mn.pos.fields.drawerKick)).toBeNull();
    // ADR-0137: no location, no till.
    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    expect(calls(fetchMock, 'POST', '/api/v1/pos/tills')).toHaveLength(0);
    // A wholesale warehouse may be the location too.
    await user.selectOptions(dialog.getByLabelText(mn.pos.tills.location), 'WH7 · Жижиглэн архи');
    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    await waitFor(() => expect(calls(fetchMock, 'POST', '/api/v1/pos/tills')).toHaveLength(1));
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/pos/tills')[0])).toEqual({
      edgeNodeId: 1,
      warehouseId: 7,
      code: 'К2',
      name: 'Касс 2',
    });
    expect(await screen.findByText(mn.pos.tills.created)).toBeInTheDocument();
    // The new till's own page opens next.
    expect(
      await screen.findByRole('heading', { name: 'К2 · Касс 2' }, { timeout: 10_000 }),
    ).toBeInTheDocument();
  });

  it('issues a new edge token and shows it once', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(undefined, {
      ...routes(),
      'POST /api/v1/pos/edge-nodes/1/token': () =>
        json({ token: 'tgs_1_secretsecretsecretsecretsecret12', prefix: 'deadbeef' }),
    });
    renderApp('/pos/tills', fetchMock);
    await user.click(
      await screen.findByRole(
        'button',
        { name: `${mn.pos.actions.newToken}: SM1` },
        { timeout: 10_000 },
      ),
    );
    // The old token stops at once: a destructive question, «Болих» keeps the focus.
    const confirm = within(await screen.findByRole('dialog', { name: mn.pos.nodes.tokenTitle }));
    expect(confirm.getByRole('button', { name: mn.pos.actions.newToken })).not.toHaveFocus();
    await user.click(confirm.getByRole('button', { name: mn.pos.actions.newToken }));
    expect(await screen.findByText('tgs_1_secretsecretsecretsecretsecret12')).toBeInTheDocument();
    // A click beside the code does not lose it.
    const shown = screen
      .getByText('tgs_1_secretsecretsecretsecretsecret12')
      .closest('[role="dialog"]');
    fireEvent.pointerDown(document.body);
    expect(shown).toBeInTheDocument();
    expect(screen.getByText('tgs_1_secretsecretsecretsecretsecret12')).toBeInTheDocument();
  });

  it('sets a cashier’s PIN without ever reading it back', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(undefined, {
      ...routes(),
      'PUT /api/v1/pos/cashiers/7/pin': () => json(CASHIER),
      'PUT /api/v1/pos/cashiers/7/tills': () => json({ ...CASHIER, tillIds: [TILL.id] }),
    });
    renderApp('/pos/cashiers', fetchMock);
    const row = await screen.findByRole('listitem', { name: 'Кассчин Болор' });
    expect(within(row).getByText('9911 0007')).toBeInTheDocument();
    const edit = within(row).getByRole('button', {
      name: `${mn.pos.actions.edit}: Кассчин Болор`,
    });
    await user.click(edit);
    const title = mn.pos.cashiers.editTitle.replace('{{name}}', 'Кассчин Болор');
    let dialog = within(await screen.findByRole('dialog', { name: title }));
    await user.type(dialog.getByLabelText(mn.pos.fields.pin), '123456');
    await user.type(dialog.getByLabelText(mn.pos.fields.pinAgain), '123457');
    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    expect(await dialog.findByText(mn.validation.pinMismatch)).toBeInTheDocument();
    expect(calls(fetchMock, 'PUT', '/api/v1/pos/cashiers/7/pin')).toHaveLength(0);
    await user.clear(dialog.getByLabelText(mn.pos.fields.pinAgain));
    await user.type(dialog.getByLabelText(mn.pos.fields.pinAgain), '123456');
    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    await waitFor(() =>
      expect(calls(fetchMock, 'PUT', '/api/v1/pos/cashiers/7/pin')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/pos/cashiers/7/pin')[0])).toEqual({
      pin: '123456',
      tillIds: [],
    });
    expect(await screen.findByText(mn.pos.cashiers.pinSet)).toBeInTheDocument();

    // The tills alone: the PIN left empty stays as it is.
    await waitFor(() => expect(screen.queryByRole('dialog', { name: title })).toBeNull());
    await user.click(edit);
    dialog = within(await screen.findByRole('dialog', { name: title }));
    await user.click(dialog.getByLabelText(`${TILL.code} · ${TILL.name}`));
    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    await waitFor(() =>
      expect(calls(fetchMock, 'PUT', '/api/v1/pos/cashiers/7/tills')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/pos/cashiers/7/tills')[0])).toEqual({
      tillIds: [TILL.id],
    });
    expect(calls(fetchMock, 'PUT', '/api/v1/pos/cashiers/7/pin')).toHaveLength(1);
  });

  it('groups the cashiers by till, each opening their employee page', async () => {
    const person = (userId: number, fullName: string, more: Partial<typeof CASHIER>) => ({
      ...CASHIER,
      userId,
      fullName,
      ...more,
    });
    const people = [
      person(7, 'Кассчин Болор', { tillIds: [TILL.id] }),
      person(8, 'Дорж Сүх', { tillIds: [TILL.id, 12] }),
      person(9, 'Оюун Цэцэг', { tillIds: [] }),
      person(10, 'Гарсан Бат', { tillIds: [TILL.id], status: 'INACTIVE' }),
    ];
    renderApp(
      '/pos/cashiers',
      signedIn(undefined, {
        ...routes(),
        'GET /api/v1/pos/tills': () =>
          json([TILL, { ...TILL, id: 12, code: 'К2', name: 'Касс 2' }]),
        'GET /api/v1/pos/cashiers': () => json(people),
        'GET /api/v1/hr/staff': () => json(people.slice(0, 2)),
      }),
    );
    const names = async (region: string) =>
      within(await screen.findByRole('region', { name: region }))
        .getAllByRole('listitem')
        .map((item) => item.getAttribute('aria-label'));
    expect(await names('Касс 1')).toEqual(['Кассчин Болор', 'Дорж Сүх']);
    expect(await names('Касс 2')).toEqual(['Дорж Сүх']);
    expect(await names(mn.pos.cashiers.everyTill)).toEqual(['Оюун Цэцэг']);
    expect(await names(mn.pos.cashiers.off)).toEqual(['Гарсан Бат']);
    expect(screen.getByRole('link', { name: 'Кассчин Болор' })).toHaveAttribute(
      'href',
      '/hr/staff/7',
    );
    // Not in the staff list: no page to open.
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Оюун Цэцэг' })).toBeNull());
  });

  it('finds the new cashier by name and ticks the tills they work', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(undefined, {
      ...routes(),
      'GET /api/v1/pos/cashiers': () => json([]),
      'GET /api/v1/users': () =>
        list([
          { id: 31, username: 'p88112233', fullName: 'Дорж Сүх', phone: '+97688112233' },
          { id: 32, username: 'oyun', fullName: 'Оюун Цэцэг', phone: null },
        ]),
      'PUT /api/v1/pos/cashiers/32/pin': () =>
        json({ ...CASHIER, userId: 32, fullName: 'Оюун Цэцэг', tillIds: [TILL.id] }),
    });
    renderApp('/pos/cashiers?new=1', fetchMock);
    const dialog = within(await screen.findByRole('dialog', { name: mn.pos.cashiers.dialogTitle }));
    expect(dialog.queryByLabelText(mn.common.search)).toBeNull();
    await user.type(dialog.getByLabelText(mn.pos.fields.user), 'оюун');
    await user.click(await screen.findByRole('option', { name: 'Оюун Цэцэг' }));
    await user.click(dialog.getByLabelText(`${TILL.code} · ${TILL.name}`));
    await user.type(dialog.getByLabelText(mn.pos.fields.pin), '246810');
    await user.type(dialog.getByLabelText(mn.pos.fields.pinAgain), '246810');
    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    await waitFor(() =>
      expect(calls(fetchMock, 'PUT', '/api/v1/pos/cashiers/32/pin')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/pos/cashiers/32/pin')[0])).toEqual({
      pin: '246810',
      tillIds: [TILL.id],
    });
  });

  it('opens a closed shift and lets the accountant receive its cash', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(ACCOUNTANT_ME, {
      ...routes(),
      'POST /api/v1/pos/shifts/21/handover': () => json(HANDED_OVER),
    });
    renderApp('/pos/shifts', fetchMock);
    const row = await screen.findByRole('row', { name: /К1-261016-Э1/ });
    expect(within(row).getByText(mn.pos.shiftStatuses.CLOSED)).toBeInTheDocument();
    // A cash shortage reads in red, with the tugrik sign of every amount in a list.
    expect(within(row).getByText('-300₮')).toHaveClass('text-destructive');
    // The number is the row's link to its panel, for the keyboard.
    const number = within(row).getByRole('link', { name: 'К1-261016-Э1' });
    expect(number).toHaveAttribute('href', '/pos/shifts?shift=21');
    await user.click(number);
    const panel = within(
      await screen.findByRole('dialog', {
        name: mn.pos.shifts.panelTitle.replace('{{number}}', 'К1-261016-Э1'),
      }),
    );
    expect(panel.getByRole('link', { name: 'Ж-20261016-0007' })).toHaveAttribute(
      'href',
      '/finance/journal?entry=31',
    );
    expect(panel.getByText(`-300₮ · ${mn.pos.shifts.short}`)).toBeInTheDocument();
    await user.click(panel.getByRole('button', { name: mn.pos.actions.handover }));
    const dialog = within(await screen.findByRole('dialog', { name: mn.pos.shifts.handoverTitle }));
    // Counted − float kept, prefilled.
    expect(dialog.getByLabelText(mn.pos.fields.amount)).toHaveValue('321000.00');
    await user.click(dialog.getByRole('button', { name: mn.pos.shifts.handoverSubmit }));
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/pos/shifts/21/handover')).toHaveLength(1),
    );
    const request = calls(fetchMock, 'POST', '/api/v1/pos/shifts/21/handover')[0];
    expect(await bodyOf(request)).toEqual({
      moneyAccountId: 1,
      amount: '321000',
      paidOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });
    expect(request?.headers.get('Idempotency-Key')).toMatch(UUID);
    expect(
      await screen.findByText(mn.pos.shifts.handedOver.replace('{{number}}', 'Т-20261016-0003')),
    ).toBeInTheDocument();
  });

  it('gives the focus back to the shift number after its panel closes', async () => {
    const user = userEvent.setup();
    renderApp('/pos/shifts', signedIn(ACCOUNTANT_ME, routes()));
    const row = await screen.findByRole('row', { name: /К1-261016-Э1/ });
    await user.click(within(row).getByRole('link', { name: 'К1-261016-Э1' }));
    await screen.findByRole('dialog', {
      name: mn.pos.shifts.panelTitle.replace('{{number}}', 'К1-261016-Э1'),
    });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // The keyboard goes on from the row it opened.
    await waitFor(() =>
      expect(
        within(screen.getByRole('row', { name: /К1-261016-Э1/ })).getByRole('link', {
          name: 'К1-261016-Э1',
        }),
      ).toHaveFocus(),
    );
  });

  it('keeps the documents the centre refused folded above the shifts until asked for', async () => {
    const user = userEvent.setup();
    renderApp(
      '/pos/shifts',
      signedIn(undefined, {
        ...routes(),
        'GET /api/v1/pos/sync-rejections': () =>
          list([
            {
              id: 5,
              edgeNodeId: 1,
              edgeNodeCode: 'SM1',
              clientId: '00000000-0000-4000-8000-000000000005',
              kind: 'SALE',
              code: 'POS_TOTALS_MISMATCH',
              params: null,
              payload: {},
              createdAt: '2026-11-04T06:05:29.000Z',
              replayedAt: null,
              replayedByName: null,
            },
          ]),
      }),
    );
    const card = within(
      await screen.findByRole('region', {
        name: mn.pos.rejections.title.replace('{{count}}', '1'),
      }),
    );
    // One strip with the count: the shifts its hint points to stay in view (ADR-0201).
    const show = card.getByRole('button', { name: mn.pos.receiptTemplates.show });
    expect(show).toHaveAttribute('aria-expanded', 'false');
    expect(card.queryByRole('button', { name: mn.pos.rejections.replay })).toBeNull();
    await user.click(show);
    expect(card.getByText(mn.pos.rejections.hint)).toBeInTheDocument();
    expect(card.getByRole('button', { name: mn.pos.rejections.replay })).toBeInTheDocument();
    await user.click(card.getByRole('button', { name: mn.pos.receiptTemplates.hide }));
    expect(card.queryByRole('button', { name: mn.pos.rejections.replay })).toBeNull();
  });

  it('lists sales and opens one with its lines, tender and shortfall', async () => {
    const user = userEvent.setup();
    renderApp('/pos/sales', signedIn(undefined, routes()));
    const row = await screen.findByRole('row', { name: /К1-261016-0045/ });
    // The total and the cash tender read the same.
    expect(within(row).getAllByText('2,600₮')).toHaveLength(2);
    expect(within(row).getByText(mn.pos.ebarimtStatuses.NONE)).toBeInTheDocument();
    await user.click(within(row).getByRole('link', { name: 'К1-261016-0045' }));
    const panel = within(
      await screen.findByRole('dialog', {
        name: `${mn.pos.saleKinds.SALE} К1-261016-0045`,
      }),
    );
    expect(panel.getByText('Кока кола')).toBeInTheDocument();
    expect(panel.getByRole('link', { name: 'К1-261016-Э1' })).toHaveAttribute(
      'href',
      '/pos/shifts?shift=21',
    );
    expect(
      panel.getByText(mn.pos.sales.shortfallHint.replace('{{number}}', 'ADJ-2026-000012')),
    ).toBeInTheDocument();
    expect(panel.getByRole('link', { name: mn.pos.actions.printCopy })).toHaveAttribute(
      'href',
      '/pos/sales/51/print?format=a4',
    );
  });

  it('shows the change given and a line’s discount, and no column of zeros', async () => {
    const sale = {
      ...SALE,
      ddtd: '000000000000000000000000000000001',
      lines: SALE.lines.map((line) => ({ ...line, discountAmount: '700.00' })),
    };
    renderApp(
      '/pos/sales?sale=51',
      signedIn(undefined, { ...routes(), 'GET /api/v1/pos/sales/51': () => json(sale) }),
    );
    const panel = within(await screen.findByRole('dialog', { name: /К1-261016-0045/ }));
    const money = within(panel.getByRole('region', { name: mn.pos.sales.sections.tenders }));
    expect(money.getByText(`${mn.pos.fields.tendered} 5,000₮`)).toBeInTheDocument();
    expect(money.getByText(`${mn.pos.fields.change} 2,400₮`)).toBeInTheDocument();
    expect(panel.getByText('−700₮')).toBeInTheDocument();
    expect(panel.queryByRole('columnheader', { name: mn.pos.fields.returned })).toBeNull();
    expect(panel.getByRole('button', { name: mn.pos.sales.copyDdtd })).toBeInTheDocument();
  });

  it('says whose debt falls by how much before a credit sale is deleted (ADR-0382)', async () => {
    const user = userEvent.setup();
    const credit = {
      ...SALE,
      creditAmount: '2600.00',
      creditCustomerId: 9,
      creditCustomerCode: 'C-000009',
      creditCustomerName: 'Номин дэлгүүр',
      creditDocNumber: 'Н-20261016-0001',
      invoiceId: 77,
    };
    const hint = (customer: string, amount: string) =>
      mn.pos.saleDelete.creditHint.replace('{{customer}}', customer).replace('{{amount}}', amount);
    renderApp(
      '/pos/sales?sale=51',
      signedIn(undefined, { ...routes(), 'GET /api/v1/pos/sales/51': () => json(credit) }),
    );
    await user.click(await screen.findByRole('button', { name: mn.pos.saleDelete.action }));
    expect(await screen.findByText(hint('Номин дэлгүүр', '2,600₮'))).toBeInTheDocument();
  });

  it('says nothing of a debt before an ordinary sale is deleted', async () => {
    const user = userEvent.setup();
    renderApp('/pos/sales?sale=51', signedIn(undefined, routes()));
    await user.click(await screen.findByRole('button', { name: mn.pos.saleDelete.action }));
    expect(await screen.findByLabelText(mn.pos.saleDelete.reason)).toBeInTheDocument();
    expect(screen.queryByText(/харилцагчийн өр/)).toBeNull();
  });

  it('filters by cashier and shows the totals of the filters in the banner', async () => {
    const fetchMock = signedIn(undefined, routes());
    renderApp('/pos/sales', fetchMock);
    const banner = within(await screen.findByRole('region', { name: mn.pos.sales.totals.label }));
    const tile = (label: string) => within(banner.getByRole('group', { name: label }));
    expect(await tile(mn.pos.sales.totals.salesCount).findByText('2')).toBeInTheDocument();
    expect(
      tile(mn.pos.sales.totals.salesCount).getByText(
        mn.pos.sales.totals.returnsCount.replace('{{count}}', '1'),
      ),
    ).toBeInTheDocument();
    expect(tile(mn.pos.sales.totals.salesAmount).getByText('5,200₮')).toBeInTheDocument();
    expect(tile(mn.pos.sales.totals.cash).getByText('3,600₮')).toBeInTheDocument();
    expect(tile(mn.pos.sales.totals.card).getByText('1,600₮')).toBeInTheDocument();
    expect(tile(mn.pos.sales.totals.transfer).getByText('0₮')).toBeInTheDocument();
    expect(tile(mn.pos.sales.totals.credit).getByText('0₮')).toBeInTheDocument();
    // No vouchers or points: no «Бусад» tile.
    expect(banner.queryByRole('group', { name: mn.pos.sales.totals.other })).toBeNull();
    // The cashier filter goes to the list and to the banner alike.
    fireEvent.change(await screen.findByRole('combobox', { name: mn.pos.fields.cashier }), {
      target: { value: String(CASHIER.userId) },
    });
    await waitFor(() =>
      expect(
        calls(fetchMock, 'GET', '/api/v1/pos/sales/summary').some(
          (request) => new URL(request.url).searchParams.get('cashierUserId') === '7',
        ),
      ).toBe(true),
    );
    expect(
      calls(fetchMock, 'GET', '/api/v1/pos/sales').some(
        (request) => new URL(request.url).searchParams.get('cashierUserId') === '7',
      ),
    ).toBe(true);
  });

  it('shows what the till handed in, the differences, and takes the typed card (ADR-0310)', async () => {
    const user = userEvent.setup();
    const day = {
      tillId: TILL.id,
      tillCode: 'К1',
      tillName: 'Касс 1',
      day: '2026-12-08',
      salesCount: 2,
      salesTotal: '5200.00',
      sold: { CASH: '3600.00', TRANSFER: '0.00', CARD: '1600.00', CREDIT: '0.00' },
      tillSold: { CASH: '3600.00', TRANSFER: '0.00', CARD: '1600.00', CREDIT: '0.00' },
      sharedWith: [],
      handedIn: { CASH: '3000.00', TRANSFER: '0.00', CARD: null, CREDIT: '0.00' },
      tillHandedIn: { CASH: '3000.00', TRANSFER: '0.00', CARD: null, CREDIT: '0.00' },
      difference: { CASH: '-600.00', TRANSFER: '0.00', CARD: null, CREDIT: '0.00' },
      cashConfirmed: false,
      shifts: [
        {
          id: 21,
          number: 'К1-261208-Э1',
          cashierUserId: 7,
          cashierName: 'Кассчин',
          status: 'CLOSED',
          cash: '3000.00',
          variance: '-600.00',
          handoverNumber: null,
          handoverPaymentId: null,
          changes: [],
        },
      ],
      cashiers: [
        {
          cashierUserId: 7,
          cashierName: 'Кассчин',
          soldCash: '3600.00',
          sold: { CASH: '3600.00', TRANSFER: '0.00', CARD: '1600.00', CREDIT: '0.00' },
          handedIn: { CASH: '3000.00', TRANSFER: '0.00', CARD: null, CREDIT: '0.00' },
          typed: { TRANSFER: null, CARD: null, CREDIT: null },
          typedBy: null,
          typedAt: null,
          counted: null,
          statementTransfer: null,
          hasShift: true,
          amount: null,
          paymentId: null,
          paymentNumber: null,
          enteredBy: null,
          enteredAt: null,
          updatedBy: null,
          updatedAt: null,
          note: null,
          changes: [],
        },
        {
          cashierUserId: 9,
          cashierName: 'Туслах кассчин',
          soldCash: '1300.00',
          sold: { CASH: '1300.00', TRANSFER: '0.00', CARD: '0.00', CREDIT: '0.00' },
          handedIn: { CASH: '1200.00', TRANSFER: '0.00', CARD: '0.00', CREDIT: '0.00' },
          typed: { TRANSFER: null, CARD: null, CREDIT: null },
          typedBy: null,
          typedAt: null,
          counted: null,
          statementTransfer: null,
          hasShift: false,
          amount: '1200.00',
          paymentId: 77,
          paymentNumber: 'ОР-0077',
          enteredBy: 'Нягтлан',
          enteredAt: '2026-12-11T03:00:00.000Z',
          updatedBy: null,
          updatedAt: null,
          note: null,
          changes: [],
        },
      ],
      transferLines: 0,
      transferTyped: null,
      transferConfirmedBy: null,
      transferConfirmedAt: null,
      transferStatement: null,
      transferMoneyAccountId: null,
      cardConfirmedBy: null,
      cardConfirmedAt: null,
      creditConfirmedBy: null,
      creditConfirmedAt: null,
      note: null,
    };
    const fetchMock = signedIn(undefined, {
      ...routes(),
      'GET /api/v1/pos/handins': () =>
        json({
          days: [day],
          totals: {
            sold: day.sold,
            handedIn: { CASH: '3000.00', TRANSFER: '0.00', CARD: '0.00', CREDIT: '0.00' },
            difference: { CASH: '-600.00', TRANSFER: '0.00', CARD: '0.00', CREDIT: '0.00' },
            totalDifference: '-600.00',
            missing: { CASH: 0, TRANSFER: 0, CARD: 1, CREDIT: 0 },
          },
        }),
      'PUT /api/v1/pos/handins/amount': () => new Response(null, { status: 204 }),
      'PUT /api/v1/pos/handins/cash': () => new Response(null, { status: 204 }),
    });
    // Without a till the differences show too (owner 2026-12-12), each kind's with its gaps named.
    const first = renderApp('/pos/sales?from=2026-12-08&to=2026-12-08', fetchMock);
    const anyTill = within(await screen.findByRole('region', { name: mn.pos.handins.label }));
    expect(await anyTill.findByText('5,200₮')).toBeInTheDocument();
    const cashDifference = anyTill.getByRole('button', {
      name: mn.pos.handins.differenceOf.replace('{{kind}}', mn.pos.handins.kinds.CASH),
    });
    expect(within(cashDifference).getByText('-600₮')).toBeInTheDocument();
    expect(anyTill.getByText(mn.pos.handins.differencePartial)).toBeInTheDocument();
    await act(() =>
      first.router.navigate(`/pos/sales?from=2026-12-08&to=2026-12-08&tillId=${TILL.id}`),
    );
    const section = within(await screen.findByRole('region', { name: mn.pos.handins.label }));
    const handed = (kind: 'CASH' | 'CARD') =>
      section.getByRole('button', {
        name: mn.pos.handins.handedOf.replace('{{kind}}', mn.pos.handins.kinds[kind]),
      });
    expect(await within(handed('CASH')).findByText('3,000₮')).toBeInTheDocument();
    expect(within(handed('CARD')).getByText(mn.pos.handins.notEntered)).toBeInTheDocument();
    expect(section.getAllByText('-600₮').length).toBeGreaterThan(0);
    await user.click(handed('CARD'));
    // Owner 2026-12-11: a tile opens the dialog on its own kind only.
    const kindTitle = (kind: 'CASH' | 'CARD') =>
      mn.pos.handins.handedOf.replace('{{kind}}', mn.pos.handins.kinds[kind]);
    const dialog = within(await screen.findByRole('dialog', { name: kindTitle('CARD') }));
    expect(dialog.queryByText(mn.pos.handins.kinds.CASH)).toBeNull();
    // ADR-0339 #5: a till-day of two cashiers is confirmed cashier by cashier.
    expect(dialog.getByText(mn.pos.handins.byCashier)).toBeInTheDocument();
    const card = dialog.getByRole('textbox', {
      name: mn.pos.handins.cashierAmountOf
        .replace('{{name}}', 'Кассчин')
        .replace('{{kind}}', mn.pos.handins.kinds.CARD),
    });
    await user.type(card, '1600');
    const row = card.closest('div') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: mn.pos.handins.confirm }));
    await waitFor(async () =>
      expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/pos/handins/amount')[0])).toEqual({
        tillId: TILL.id,
        day: '2026-12-08',
        kind: 'CARD',
        amount: '1600',
        cashierUserId: 7,
      }),
    );
    await user.click(dialog.getByRole('button', { name: mn.common.close }));
    // The mock does not return the confirmed amount, so the input still reads as unsaved.
    await user.click(await screen.findByRole('button', { name: mn.common.discard.confirm }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(handed('CASH'));
    const cash = within(await screen.findByRole('dialog', { name: kindTitle('CASH') }));
    expect(cash.queryByText(mn.pos.handins.kinds.CARD)).toBeNull();
    // ADR-0339: the cashier without a shift of their own shows the typed cash and its voucher;
    // the one with a shift gets no input. A new amount is saved by «Хадгалах».
    expect(
      cash.getByText(mn.pos.handins.typedVoucher.replace('{{number}}', 'ОР-0077')),
    ).toBeInTheDocument();
    expect(
      cash.queryByRole('textbox', {
        name: mn.pos.handins.typedAmountOf.replace('{{name}}', 'Кассчин'),
      }),
    ).toBeNull();
    const typed = cash.getByRole('textbox', {
      name: mn.pos.handins.typedAmountOf.replace('{{name}}', 'Туслах кассчин'),
    });
    await user.clear(typed);
    await user.type(typed, '1300');
    await user.click(cash.getByRole('button', { name: mn.pos.handins.typedSave }));
    await waitFor(async () =>
      expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/pos/handins/cash')[0])).toEqual({
        tillId: TILL.id,
        day: '2026-12-08',
        cashierUserId: 9,
        amount: '1300',
      }),
    );
  });

  it('shows and saves the settings', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(undefined, {
      ...routes(),
      'PUT /api/v1/pos/settings': () => json({ ...POS_SETTINGS, returnWindowDays: 7 }),
    });
    renderApp('/pos/settings', fetchMock);
    // ADR-0289: the store's card is the default every till inherits.
    const card = within(await screen.findByRole('region', { name: mn.pos.settings.storeDefaults }));
    // The unused store warehouse is no longer shown (owner 2026-12-02): each till names its own.
    expect(card.queryByText(mn.pos.fields.storeWarehouse)).toBeNull();
    await user.click(
      card.getByRole('button', {
        name: mn.common.editRecord.replace('{{name}}', mn.pos.settings.storeDefaults),
      }),
    );
    const days = screen.getByLabelText(mn.pos.fields.returnWindowDays);
    await user.clear(days);
    await user.type(days, '7');
    // ADR-0065: the store's district code is four digits; a wrong one is refused here.
    const district = screen.getByLabelText(mn.pos.fields.ebarimtDistrictCode);
    await user.type(district, '12');
    await user.click(screen.getByRole('button', { name: mn.common.save }));
    expect(await screen.findByText(mn.validation.districtCode)).toBeInTheDocument();
    await user.type(district, '34');
    await user.type(screen.getByLabelText(mn.pos.fields.receiptFooter), 'Баярлалаа!');
    await user.click(screen.getByRole('button', { name: mn.common.save }));
    await waitFor(() => expect(calls(fetchMock, 'PUT', '/api/v1/pos/settings')).toHaveLength(1));
    expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/pos/settings')[0])).toEqual({
      handoverMoneyAccountId: 1,
      tillPartyCustomerId: null,
      returnWindowDays: 7,
      snapshotIntervalSec: 60,
      supervisorRequired: true,
      receiptTitle: 'Оргил супермаркет',
      receiptFooter: 'Баярлалаа!',
      ebarimtDistrictCode: '1234',
      ebarimtClassificationCode: null,
    });
    expect(await screen.findByText(mn.pos.settings.saved)).toBeInTheDocument();
  });

  it('lists the voids with their count and sum and opens one with its lines', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(ACCOUNTANT_ME, routes());
    renderApp('/pos/voids', fetchMock);
    const row = await screen.findByRole('row', { name: /Ахлах Сүрэн/ });
    expect(within(row).getByText(mn.pos.voidReasons.LINE_REMOVED)).toBeInTheDocument();
    expect(within(row).getByText('7,000₮')).toBeInTheDocument();
    expect(
      screen.getByText(`${mn.pos.voids.count.replace('{{count}}', '1')} · 7,000₮`),
    ).toBeInTheDocument();
    // The time is the row's link to its panel, for the keyboard.
    const link = within(row).getAllByRole('link')[0]!;
    expect(link).toHaveAttribute('href', '/pos/voids?void=81');
    await user.click(link);
    const panel = within(
      await screen.findByRole('dialog', {
        name: mn.pos.voids.panelTitle.replace('{{till}}', 'К1'),
      }),
    );
    expect(panel.getByText('Спрайт 1.5 л')).toBeInTheDocument();
    expect(panel.getByText('3,500₮')).toBeInTheDocument();
    expect(panel.getByText('Ахлах Сүрэн')).toBeInTheDocument();
    expect(panel.getByRole('link', { name: 'К1-261016-Э1' })).toHaveAttribute(
      'href',
      '/pos/shifts?shift=21',
    );
    await user.keyboard('{Escape}');
    await user.selectOptions(
      await screen.findByRole('combobox', { name: mn.pos.fields.reason }),
      'CART_CANCELLED',
    );
    await waitFor(() =>
      expect(
        new URL(calls(fetchMock, 'GET', '/api/v1/pos/voids').at(-1)!.url).searchParams.get(
          'reason',
        ),
      ).toBe('CART_CANCELLED'),
    );
  });

  it('lets a manager reorder, label and add quick buttons and saves the whole set in order', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(undefined, {
      ...routes(),
      'GET /api/v1/products': () => list([JUICE_SUMMARY]),
      'GET /api/v1/products/9': () => json(JUICE),
      'PUT /api/v1/pos/quick-buttons': () => json(QUICK_GROUPS),
    });
    renderApp('/pos/quick-buttons', fetchMock);
    const drinks = within(await screen.findByRole('region', { name: 'Ундаа' }));
    // A button the till can no longer sell says so.
    expect(
      within(drinks.getByRole('row', { name: /Спрайт/ })).getByText(
        mn.pos.quickButtons.notSellable,
      ),
    ).toBeInTheDocument();
    await user.click(
      drinks.getByRole('button', { name: `${mn.pos.quickButtons.moveUp}: Спрайт 1.5 л (ш)` }),
    );
    await user.type(
      drinks.getByRole('textbox', { name: `${mn.pos.fields.buttonLabel}: Спрайт 1.5 л (ш)` }),
      'Спрайт',
    );
    await user.click(screen.getByRole('button', { name: `${mn.pos.quickButtons.moveUp}: Талх` }));
    // A product with two units asks which one the button sells.
    const bread = within(screen.getByRole('region', { name: 'Талх' }));
    await user.type(bread.getByLabelText(`${mn.pos.quickButtons.addProduct}: Талх`), 'Жүүс');
    await user.click(
      await screen.findByRole('button', { name: `${mn.pos.quickButtons.addProduct}: Жүүс 1 л` }),
    );
    await user.click(await bread.findByRole('button', { name: '1 хайрцаг = 12 ш' }));
    expect(bread.getByRole('row', { name: /Жүүс 1 л/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: mn.common.save }));
    await waitFor(() =>
      expect(calls(fetchMock, 'PUT', '/api/v1/pos/quick-buttons')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/pos/quick-buttons')[0])).toEqual({
      groups: [
        { name: 'Талх', buttons: [{ productUnitId: 91, label: null }] },
        {
          name: 'Ундаа',
          buttons: [
            { productUnitId: 80, label: 'Спрайт' },
            { productUnitId: 70, label: 'Кола' },
          ],
        },
      ],
    });
    expect(await screen.findByText(mn.pos.quickButtons.saved)).toBeInTheDocument();
  });

  it('shows the quick buttons read-only without pos.manage', async () => {
    renderApp('/pos/quick-buttons', signedIn(ACCOUNTANT_ME, routes()));
    const drinks = within(await screen.findByRole('region', { name: 'Ундаа' }));
    expect(drinks.getByText('Кола')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: mn.common.save })).toBeNull();
    expect(screen.queryByRole('button', { name: mn.pos.quickButtons.addGroup })).toBeNull();
    expect(
      screen.queryByRole('button', { name: `${mn.pos.quickButtons.removeGroup}: Ундаа` }),
    ).toBeNull();
  });

  it('sets a till’s own rules and payment types on its page (ADR-0289)', async () => {
    const user = userEvent.setup();
    const types = [
      {
        id: 1,
        name: 'Бэлэн',
        kind: 'CASH',
        status: 'ACTIVE',
        sort: 1,
        terminal: null,
        handover: null,
      },
      {
        id: 2,
        name: 'Карт',
        kind: 'CARD',
        status: 'ACTIVE',
        sort: 2,
        terminal: null,
        handover: null,
      },
      {
        id: 3,
        name: 'Шилжүүлэг',
        kind: 'TRANSFER',
        status: 'ACTIVE',
        sort: 3,
        terminal: null,
        handover: null,
      },
      {
        id: 4,
        name: 'Хуучин карт',
        kind: 'CARD',
        status: 'INACTIVE',
        sort: 4,
        terminal: null,
        handover: null,
      },
    ];
    const fetchMock = signedIn(undefined, {
      ...routes(),
      'GET /api/v1/pos/tills/11': () => json(TILL),
      'GET /api/v1/pos/payment-types': () => json(types),
      'GET /api/v1/pos/receipt-templates': () => json([]),
      'PUT /api/v1/pos/tills/11': () =>
        json({ ...TILL, returnWindowDays: 3, ebarimtDistrictCode: '5678' }),
      'PUT /api/v1/pos/tills/11/payment-types': () => json({ ...TILL, paymentTypeIds: [1, 3] }),
    });
    renderApp('/pos/settings/tills/11', fetchMock);
    expect(await screen.findByRole('heading', { name: 'К1 · Касс 1' })).toBeInTheDocument();
    // Every rule reads the store's value until the till sets its own; the printer is the till PC's.
    const rules = within(await screen.findByRole('region', { name: mn.pos.tillSettings.rules }));
    expect(rules.getByText('14')).toBeInTheDocument();
    expect(rules.getAllByText(mn.pos.tillSettings.fromStore)).toHaveLength(7);
    expect(screen.getByText(mn.pos.tillSettings.printerNote)).toBeInTheDocument();
    await user.click(
      rules.getByRole('button', {
        name: mn.common.editRecord.replace('{{name}}', mn.pos.tillSettings.rules),
      }),
    );
    const inherit = (field: string) =>
      screen.getByRole('switch', {
        name: mn.pos.tillSettings.inheritField.replace('{{field}}', field),
      });
    // The store's 14 days show greyed in a closed field.
    expect(screen.getByLabelText(mn.pos.fields.returnWindowDays)).toBeDisabled();
    expect(screen.getByLabelText(mn.pos.fields.returnWindowDays)).toHaveValue('14');
    await user.click(inherit(mn.pos.fields.returnWindowDays));
    const days = screen.getByLabelText(mn.pos.fields.returnWindowDays);
    await user.clear(days);
    await user.type(days, '3');
    // A district code of the till's own is checked as the store's is.
    await user.click(inherit(mn.pos.fields.ebarimtDistrictCode));
    const district = screen.getByLabelText(mn.pos.fields.ebarimtDistrictCode);
    await user.type(district, '56');
    await user.click(screen.getByRole('button', { name: mn.common.save }));
    expect(await screen.findByText(mn.validation.districtCode)).toBeInTheDocument();
    expect(calls(fetchMock, 'PUT', '/api/v1/pos/tills/11')).toHaveLength(0);
    await user.type(district, '78');
    await user.click(screen.getByRole('button', { name: mn.common.save }));
    await waitFor(() => expect(calls(fetchMock, 'PUT', '/api/v1/pos/tills/11')).toHaveLength(1));
    // What is not the till's own goes as null: the store's value.
    expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/pos/tills/11')[0])).toEqual({
      handoverMoneyAccountId: null,
      returnWindowDays: 3,
      supervisorRequired: null,
      receiptTitle: null,
      receiptFooter: null,
      ebarimtDistrictCode: '5678',
      ebarimtClassificationCode: null,
    });

    // Payment types: every active store type until a list is ticked; a list keeps the cash type.
    const payments = within(screen.getByRole('region', { name: mn.pos.paymentTypes.title }));
    expect(payments.getByText(mn.pos.tillSettings.allTypes)).toBeInTheDocument();
    expect(payments.getByText('Бэлэн, Карт, Шилжүүлэг')).toBeInTheDocument();
    await user.click(
      payments.getByRole('button', {
        name: mn.common.editRecord.replace('{{name}}', mn.pos.paymentTypes.title),
      }),
    );
    // The inactive type is not offered.
    expect(screen.queryByLabelText(/Хуучин карт/)).toBeNull();
    await user.click(screen.getByLabelText(mn.pos.tillSettings.allTypesSwitch));
    await user.click(screen.getByLabelText(/^Бэлэн/));
    await user.click(screen.getByLabelText(/^Карт/));
    await user.click(screen.getByRole('button', { name: mn.common.save }));
    expect(await screen.findByText(mn.pos.tillSettings.cashRequired)).toBeInTheDocument();
    expect(calls(fetchMock, 'PUT', '/api/v1/pos/tills/11/payment-types')).toHaveLength(0);
    await user.click(screen.getByLabelText(/^Бэлэн/));
    await user.click(screen.getByRole('button', { name: mn.common.save }));
    await waitFor(() =>
      expect(calls(fetchMock, 'PUT', '/api/v1/pos/tills/11/payment-types')).toHaveLength(1),
    );
    // In the store's order.
    expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/pos/tills/11/payment-types')[0])).toEqual({
      paymentTypeIds: [1, 3],
    });
  });

  it('clears a till’s own value when it goes back to the store’s (ADR-0289)', async () => {
    const user = userEvent.setup();
    const own = { ...TILL, receiptTitle: 'Касс 1-ийн гарчиг', returnWindowDays: 5 };
    const fetchMock = signedIn(undefined, {
      ...routes(),
      'GET /api/v1/pos/tills/11': () => json(own),
      'GET /api/v1/pos/receipt-templates': () => json([]),
      'PUT /api/v1/pos/tills/11': () => json({ ...own, receiptTitle: null }),
    });
    renderApp('/pos/settings/tills/11', fetchMock);
    const rules = within(await screen.findByRole('region', { name: mn.pos.tillSettings.rules }));
    expect(rules.getByText('Касс 1-ийн гарчиг')).toBeInTheDocument();
    expect(rules.getAllByText(mn.pos.tillSettings.fromStore)).toHaveLength(5);
    await user.click(
      rules.getByRole('button', {
        name: mn.common.editRecord.replace('{{name}}', mn.pos.tillSettings.rules),
      }),
    );
    const inherit = (field: string) =>
      screen.getByRole('switch', {
        name: mn.pos.tillSettings.inheritField.replace('{{field}}', field),
      });
    // The till's own values open with the switch off.
    expect(inherit(mn.pos.fields.receiptTitle)).not.toBeChecked();
    expect(inherit(mn.pos.fields.returnWindowDays)).not.toBeChecked();
    await user.click(inherit(mn.pos.fields.receiptTitle));
    await user.click(screen.getByRole('button', { name: mn.common.save }));
    await waitFor(() => expect(calls(fetchMock, 'PUT', '/api/v1/pos/tills/11')).toHaveLength(1));
    // The switched field goes as null; the untouched own value is sent as it was.
    expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/pos/tills/11')[0])).toEqual({
      handoverMoneyAccountId: null,
      returnWindowDays: 5,
      supervisorRequired: null,
      receiptTitle: null,
      receiptFooter: null,
      ebarimtDistrictCode: null,
      ebarimtClassificationCode: null,
    });
  });

  it('receives a shift’s cash into its till’s own box by default (ADR-0289)', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(ACCOUNTANT_ME, {
      ...routes(),
      'GET /api/v1/pos/shifts/21': () => json({ ...SHIFT, defaultMoneyAccountId: 2 }),
      'GET /api/v1/money-accounts': () =>
        json([CASH_BOX, { ...CASH_BOX, id: 2, code: 'CASH-2', name: 'Касс 2-ын сан' }]),
      'POST /api/v1/pos/shifts/21/handover': () => json(HANDED_OVER),
    });
    renderApp('/pos/shifts?shift=21', fetchMock);
    const panel = within(
      await screen.findByRole('dialog', {
        name: mn.pos.shifts.panelTitle.replace('{{number}}', 'К1-261016-Э1'),
      }),
    );
    await user.click(panel.getByRole('button', { name: mn.pos.actions.handover }));
    const dialog = within(await screen.findByRole('dialog', { name: mn.pos.shifts.handoverTitle }));
    await waitFor(() => expect(dialog.getByLabelText(mn.pos.fields.moneyAccount)).toHaveValue('2'));
    await user.click(dialog.getByRole('button', { name: mn.pos.shifts.handoverSubmit }));
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/pos/shifts/21/handover')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/pos/shifts/21/handover')[0])).toEqual(
      expect.objectContaining({ moneyAccountId: 2 }),
    );
  });
});
