import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { bodyOf, calls, list } from '@/test/inventory-fixtures';
import { json, renderApp, signedIn } from '@/test/render-app';

type Schemas = components['schemas'];
const STAMP = '2026-12-15T03:00:00.000Z';
const t = mn.pos.officeReturns;

const SALE: Schemas['PosOfficeReturnableSale'] = {
  saleId: 51,
  number: 'К1-261215-0007',
  soldAt: STAMP,
  soldDay: '2026-12-15',
  tillName: 'Касс 1',
  warehouseId: 3,
  warehouseName: 'Супермаркет',
  total: '6500.00',
  ebarimtStatus: 'NONE',
  windowDays: 7,
  withinWindow: true,
  kinds: ['CREDIT'],
  moneyOnly: true,
  creditOnly: true,
  creditCustomerName: 'Номин дэлгүүр',
  others: [],
  lines: [
    {
      saleLineId: 501,
      lineNo: 1,
      productId: 7,
      productUnitId: 70,
      sku: '9701',
      name: 'Кола',
      uomName: 'ш',
      qty: '3',
      unitPrice: '1300.00',
      total: '3900.00',
      returnableQty: '3',
      returnableAmount: '3900.00',
    },
  ],
};

const RETURN: Schemas['PosOfficeReturn'] = {
  id: 9,
  number: 'PR-2026-000009',
  saleId: 51,
  saleNumber: SALE.number,
  warehouseId: 3,
  warehouseName: 'Супермаркет',
  mode: 'CREDIT',
  returnedDay: '2026-12-15',
  returnedTotal: '3900.00',
  givenTotal: '0.00',
  difference: '0.00',
  creditTotal: '0.00',
  pointsTotal: '0.00',
  moneyAccountName: null,
  paymentId: null,
  paymentNumber: null,
  journalNumber: null,
  creditNoteId: 31,
  creditNoteNumber: 'К-20261215-0001',
  receiptState: 'NONE',
  receipt: null,
  note: null,
  createdByName: 'Админ Бат',
  createdAt: STAMP,
};

const routes = (sale: Schemas['PosOfficeReturnableSale']) => ({
  'GET /api/v1/pos/office-returns/sale': () => json(sale),
  'GET /api/v1/pos/office-returns': () => list([RETURN]),
  'GET /api/v1/pos/office-returns/settings': () =>
    json({
      moneyAccountId: 1,
      moneyAccountCode: '100101',
      moneyAccountName: 'Бэлэн касс',
      windowDays: 7,
    }),
  'POST /api/v1/pos/office-returns/quote': () =>
    json({
      returned: [],
      given: [],
      returnedTotal: '3900.00',
      givenTotal: '0.00',
      difference: '3900.00',
      creditTotal: '0.00',
      pointsTotal: '0.00',
    }),
  'POST /api/v1/pos/office-returns': () =>
    json({ ...RETURN, returnedVat: '354.55', givenVat: '0.00', lines: [] }, 201),
});

describe('«Супермаркетын буцаалт» (ADR-0350, ADR-0364)', () => {
  it('returns a receipt sold on credit off the debt, with no way to choose', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(undefined, routes(SALE));
    renderApp(`/pos/office-returns?number=${SALE.number}`, fetchMock);
    // The list names the way of each return and its credit note.
    const recent = await screen.findByRole('row', { name: /PR-2026-000009/ });
    expect(within(recent).getByText(t.modes.CREDIT)).toBeInTheDocument();
    expect(within(recent).getByText('К-20261215-0001')).toBeInTheDocument();

    await user.click(await screen.findByRole('checkbox', { name: '9701 Кола' }));
    await user.click(screen.getByRole('button', { name: t.start }));
    const dialog = within(await screen.findByRole('dialog', { name: t.start }));
    // Neither money nor other goods: one line says the debt gets lower.
    expect(dialog.queryByRole('button', { name: t.modes.CASH })).toBeNull();
    expect(dialog.queryByRole('button', { name: t.modes.EXCHANGE })).toBeNull();
    expect(
      dialog.getByText(
        t.creditHint.replace('{{number}}', SALE.number).replace('{{customer}}', 'Номин дэлгүүр'),
      ),
    ).toBeInTheDocument();
    // The goods go back onto the hall that sold them.
    expect(
      dialog.getByText(t.stockBackHint.replace('{{warehouse}}', 'Супермаркет')),
    ).toBeInTheDocument();
    expect(dialog.getByText(t.sums.offDebt)).toBeInTheDocument();
    expect(dialog.queryByText(t.sums.cashBox)).toBeNull();
    expect(dialog.queryByText(t.sums.payOut)).toBeNull();

    const confirm = dialog.getByRole('button', { name: t.confirm });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/pos/office-returns')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/pos/office-returns')[0])).toMatchObject({
      saleId: 51,
      mode: 'CREDIT',
      lines: [{ saleLineId: 501, qty: '3', damaged: false }],
      given: [],
    });
    expect(
      await bodyOf(calls(fetchMock, 'POST', '/api/v1/pos/office-returns/quote')[0]),
    ).toMatchObject({ mode: 'CREDIT' });
  });

  it('keeps the two ways for a receipt paid at the till', async () => {
    const user = userEvent.setup();
    renderApp(
      `/pos/office-returns?number=${SALE.number}`,
      signedIn(
        undefined,
        routes({
          ...SALE,
          kinds: ['EXPIRY'],
          moneyOnly: false,
          creditOnly: false,
          creditCustomerName: null,
        }),
      ),
    );
    await user.click(await screen.findByRole('checkbox', { name: '9701 Кола' }));
    await user.click(screen.getByRole('button', { name: t.start }));
    const dialog = within(await screen.findByRole('dialog', { name: t.start }));
    expect(dialog.getByRole('button', { name: t.modes.CASH })).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: t.modes.EXCHANGE })).toBeInTheDocument();
    expect(dialog.queryByText(t.sums.offDebt)).toBeNull();
  });

  it('takes a receipt partly on credit back for money alone, split as it is paid (ADR-0417)', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(undefined, {
      ...routes({ ...SALE, creditOnly: false, ebarimtStatus: 'CONFIRMED' }),
      'POST /api/v1/pos/office-returns/quote': () =>
        json({
          returned: [],
          given: [],
          returnedTotal: '3900.00',
          givenTotal: '0.00',
          difference: '1000.00',
          creditTotal: '2900.00',
          pointsTotal: '0.00',
        }),
    });
    renderApp(`/pos/office-returns?number=${SALE.number}`, fetchMock);
    expect(
      await screen.findByText(t.kinds.CREDIT.replace('{{customer}}', 'Номин дэлгүүр')),
    ).toBeInTheDocument();
    await user.click(await screen.findByRole('checkbox', { name: '9701 Кола' }));
    await user.click(screen.getByRole('button', { name: t.start }));
    const dialog = within(await screen.findByRole('dialog', { name: t.start }));
    expect(dialog.queryByRole('button', { name: t.modes.EXCHANGE })).toBeNull();
    expect(await dialog.findByText(/2[,.\s]?900/)).toBeInTheDocument();
    expect(dialog.getByText(/1[,.\s]?000/)).toBeInTheDocument();
    expect(dialog.queryByText(t.sums.points)).toBeNull();
    // The cashier's old receipt is corrected without anybody's work.
    expect(dialog.getByText(t.receipt.hint)).toBeInTheDocument();
    const confirm = dialog.getByRole('button', { name: t.confirm });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/pos/office-returns')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/pos/office-returns')[0])).toMatchObject({
      mode: 'CASH',
    });
  });

  it('shows what became of the VAT receipt: the new one to print, a refusal to send again', async () => {
    const user = userEvent.setup();
    const receipt = { ddtd: null, total: null, message: null, printable: false };
    const cashReturn = { ...RETURN, mode: 'CASH' as const, receiptState: 'REQUESTED' as const };
    const fetchMock = signedIn(undefined, {
      ...routes(SALE),
      'GET /api/v1/pos/office-returns': () =>
        list([
          {
            ...cashReturn,
            receipt: { ...receipt, view: 'ISSUED', ddtd: '1'.repeat(33), printable: true },
          },
          {
            ...cashReturn,
            id: 10,
            number: 'PR-2026-000010',
            receipt: { ...receipt, view: 'ERROR', message: 'TEST: refused' },
          },
        ]),
      'POST /api/v1/pos/office-returns/10/receipt/retry': () => json({ ...cashReturn, lines: [] }),
    });
    renderApp('/pos/office-returns', fetchMock);
    const good = within(await screen.findByRole('row', { name: /PR-2026-000009/ }));
    expect(good.getByText(t.receipt.views.ISSUED)).toBeInTheDocument();
    expect(good.getByRole('link', { name: new RegExp(t.receipt.print) })).toHaveAttribute(
      'href',
      '/pos/office-returns/9/receipt/print',
    );
    const refused = within(screen.getByRole('row', { name: /PR-2026-000010/ }));
    expect(refused.getByText('TEST: refused')).toBeInTheDocument();
    expect(refused.queryByRole('link')).toBeNull();
    await user.click(refused.getByRole('button', { name: t.receipt.retry }));
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/pos/office-returns/10/receipt/retry')).toHaveLength(
        1,
      ),
    );
  });
});
