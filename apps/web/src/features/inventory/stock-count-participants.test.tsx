import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { addDays, businessDate } from '@tugeel/shared/time';
import { describe, expect, it } from 'vitest';
import { choose } from '@/test/choose';
import { bodyOf, calls } from '@/test/inventory-fixtures';
import { ADMIN_ME, json, renderApp, signedIn } from '@/test/render-app';
import type { StockCountDetail, StockCountParticipant } from './counts-api';

const text = mn.inventory.counts.people;
const person = (userId: number, fullName: string, divisionName: string | null) => ({
  userId,
  fullName,
  displayName: fullName,
  divisionName,
  position: null,
  phone: null,
  email: null,
  photoUrl: null,
});
const STAFF = [
  person(ADMIN_ME.id, ADMIN_ME.fullName, null),
  person(21, 'Нараа', 'Заал'),
  person(22, 'Болд', 'Заал'),
  person(23, 'Сүх', 'Агуулах'),
];
const called = (values: Partial<StockCountParticipant>): StockCountParticipant => ({
  userId: 21,
  name: 'Нараа',
  came: null,
  rating: null,
  note: null,
  markedAt: null,
  markedByName: null,
  products: 0,
  ...values,
});
const COUNT: StockCountDetail = {
  id: 5,
  warehouseId: 1,
  warehouseName: 'Заал',
  status: 'REVIEW',
  number: 'ST-1',
  note: null,
  scopeMode: 'ALL',
  scopeLabel: null,
  showStock: false,
  requireVideo: false,
  balanceDate: null,
  startedAt: '2026-06-10T03:00:00.000Z',
  postedAt: null,
  effectiveDate: null,
  lines: 0,
  counted: 0,
  participants: 3,
  unmarked: 3,
  scopeIds: [],
  uncounted: null,
  startedByName: 'Админ Бат',
  surplus: { accountCode: null, party: null, charged: false },
  shortage: { accountCode: null, party: null, charged: false },
  different: 0,
  uncountedLines: 0,
  sessions: [],
  recountAt: null,
  recountLeft: 0,
  shares: null,
};
const page = (rows: StockCountParticipant[]) =>
  signedIn(ADMIN_ME, {
    'GET /api/v1/stock-counts/5': () => json(COUNT),
    'GET /api/v1/stock-counts/5/participants': () => json(rows),
    'PUT /api/v1/stock-counts/5/participants': () => json(rows),
    'PUT /api/v1/stock-counts/5/participants/marks': () => json(rows),
    'GET /api/v1/hr/directory': () => json(STAFF),
  });
const openPeople = async () => {
  await userEvent.click(await screen.findByRole('button', { name: new RegExp(`^${text.title}`) }));
  return within(await screen.findByRole('dialog'));
};

describe('«Оролцогчид»', () => {
  it('marks everybody but the marker, asks why before «Дунд», and sends what changed', async () => {
    const fetchMock = page([
      called({}),
      called({ userId: 22, name: 'Болд' }),
      called({ userId: ADMIN_ME.id, name: ADMIN_ME.fullName }),
    ]);
    renderApp('/inventory/counts/5', fetchMock);
    const user = userEvent.setup();
    const dialog = await openPeople();
    expect(await dialog.findByText(text.self)).toBeInTheDocument();
    expect(dialog.queryByRole('group', { name: ADMIN_ME.fullName })).toBeNull();
    const save = dialog.getByRole('button', { name: mn.common.save });
    const bold = within(dialog.getByRole('group', { name: 'Болд' }));
    await user.click(bold.getByRole('button', { name: text.choices.FAIR }));
    expect(save).toBeDisabled();
    await user.type(
      dialog.getByRole('textbox', { name: text.noteFor.replace('{{name}}', 'Болд') }),
      'Хоцорсон',
    );
    await user.click(dialog.getByRole('button', { name: text.allGood.replace('{{count}}', '1') }));
    await user.click(save);
    const sent = () => calls(fetchMock, 'PUT', '/api/v1/stock-counts/5/participants/marks');
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(await bodyOf(sent()[0])).toEqual({
      marks: [
        { userId: 21, came: true, rating: 'GOOD', note: null },
        { userId: 22, came: true, rating: 'FAIR', note: 'Хоцорсон' },
      ],
    });
  });

  it('calls one person by name, and asks before a marked one is taken off', async () => {
    const fetchMock = page([called({ came: true, rating: 'GOOD', markedByName: 'Админ Бат' })]);
    renderApp('/inventory/counts/5', fetchMock);
    const user = userEvent.setup();
    const dialog = await openPeople();
    const sent = () => calls(fetchMock, 'PUT', '/api/v1/stock-counts/5/participants');
    await dialog.findByRole('group', { name: 'Нараа' });
    await choose(user, dialog.getByRole('combobox', { name: text.search }), 'Сүх');
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(await bodyOf(sent()[0])).toEqual({ userIds: [21, 23] });

    await user.click(
      await dialog.findByRole('button', {
        name: mn.inventory.counts.remove.replace('{{name}}', 'Нараа'),
      }),
    );
    const ask = within(
      await screen.findByRole('dialog', { name: text.removeTitle.replace('{{name}}', 'Нараа') }),
    );
    expect(sent()).toHaveLength(1);
    await user.click(ask.getByRole('button', { name: text.remove }));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(await bodyOf(sent()[1])).toEqual({ userIds: [] });
  });

  it('calls a whole division when the count is created', async () => {
    const fetchMock = signedIn(ADMIN_ME, {
      'GET /api/v1/stock-counts': () => json({ data: [], nextCursor: null }),
      'GET /api/v1/hr/directory': () => json(STAFF),
    });
    renderApp('/inventory/counts', fetchMock);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: mn.inventory.counts.new }));
    const dialog = within(await screen.findByRole('dialog'));
    const division = dialog.getByRole('combobox', { name: text.division });
    await waitFor(() => expect(division).toBeEnabled());
    await user.selectOptions(division, 'Заал');
    expect(
      dialog.getByRole('button', {
        name: mn.inventory.counts.remove.replace('{{name}}', 'Нараа'),
      }),
    ).toBeInTheDocument();
    expect(dialog.getByText(text.chosen.replace('{{count}}', '2'))).toBeInTheDocument();
  });
});

describe('the day a count is compared with (ADR-0405)', () => {
  const day = mn.inventory.counts.balanceDate;

  it('is set on an open count, and only a day that is over', async () => {
    const fetchMock = signedIn(ADMIN_ME, {
      'GET /api/v1/stock-counts/5': () => json(COUNT),
      'PUT /api/v1/stock-counts/5/balance-date': () =>
        json({ ...COUNT, balanceDate: '2026-06-09' }),
    });
    renderApp('/inventory/counts/5', fetchMock);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: day.open }));
    const dialog = within(await screen.findByRole('dialog'));
    const field = dialog.getByLabelText(day.label);
    expect(field).toHaveAttribute('max', addDays(businessDate(), -1));
    const save = dialog.getByRole('button', { name: day.save });
    expect(save).toBeDisabled();
    fireEvent.change(field, { target: { value: '2026-06-09' } });
    await user.click(save);
    const sent = () => calls(fetchMock, 'PUT', '/api/v1/stock-counts/5/balance-date');
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(await bodyOf(sent()[0])).toEqual({ balanceDate: '2026-06-09' });
  });

  it('is not changed once the count is posted', async () => {
    renderApp(
      '/inventory/counts/5',
      signedIn(ADMIN_ME, {
        'GET /api/v1/stock-counts/5': () =>
          json({ ...COUNT, status: 'APPROVED', balanceDate: '2026-06-09' }),
      }),
    );
    expect(await screen.findByText(day.fact.replace('{{date}}', '2026-06-09'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: new RegExp(`^${day.open}`) })).toBeNull();
  });

  it('shows in the list', async () => {
    const fetchMock = signedIn(ADMIN_ME, {
      'GET /api/v1/stock-counts': () =>
        json({ data: [{ ...COUNT, balanceDate: '2026-06-09' }], nextCursor: null }),
    });
    renderApp('/inventory/counts', fetchMock);
    expect(await screen.findByRole('columnheader', { name: day.column })).toBeInTheDocument();
    expect(await screen.findByRole('cell', { name: '2026-06-09' })).toBeInTheDocument();
  });

  it('shows on the button of an open count', async () => {
    renderApp(
      '/inventory/counts/5',
      signedIn(ADMIN_ME, {
        'GET /api/v1/stock-counts/5': () => json({ ...COUNT, balanceDate: '2026-06-09' }),
      }),
    );
    expect(
      await screen.findByRole('button', { name: new RegExp(`^${day.open}\\s*2026-06-09$`) }),
    ).toBeInTheDocument();
  });
});

describe('the products nobody has counted', () => {
  const text = mn.inventory.counts.sheet;
  const row = (lineId: number, name: string, pendingQty = '0') => ({
    lineId,
    productId: lineId,
    sku: `10${lineId}`,
    name,
    unitName: 'ш',
    listed: true,
    supplierId: null,
    supplierName: null,
    expectedQty: '7',
    countedQty: null,
    pendingQty,
    differenceQty: null,
    salePrice: '1000.00',
    differenceAmount: null,
    reason: null,
    corrected: false,
    movedDuring: '0',
    movedAfter: '0',
    counters: [],
    belongs: true,
    homeWarehouseName: null,
  });

  it('are ticked and counted as none together, but not one waiting on a phone', async () => {
    const fetchMock = signedIn(ADMIN_ME, {
      'GET /api/v1/stock-counts/5': () => json({ ...COUNT, uncountedLines: 3 }),
      'GET /api/v1/stock-counts/5/sheet': () =>
        json({
          totals: {
            lines: 3,
            counted: 0,
            uncounted: 3,
            matched: 0,
            different: 0,
            unlisted: 0,
            foreign: 0,
            surplusLines: 0,
            surplusQty: '0',
            surplusAmount: '0.00',
            shortageLines: 0,
            shortageQty: '0',
            shortageAmount: '0.00',
            netQty: '0',
            netAmount: '0.00',
            unpriced: 0,
          },
          suppliers: [],
          rows: [row(31, 'Архи'), row(32, 'Пиво'), row(33, 'Дарс', '2')],
          truncated: false,
        }),
      'PUT /api/v1/stock-counts/5/zero-uncounted': () => json({ changed: 2 }),
    });
    renderApp('/inventory/counts/5', fetchMock);
    const user = userEvent.setup();
    const tickOf = (name: string) => text.zero.tick.replace('{{name}}', name);
    await user.click(
      await screen.findByRole('tab', { name: new RegExp(`^${text.views.UNCOUNTED}`) }),
    );
    expect(await screen.findByRole('checkbox', { name: tickOf('Дарс') })).toBeDisabled();
    expect(screen.getAllByRole('cell', { name: '7' })).toHaveLength(3);
    await user.click(screen.getByRole('checkbox', { name: mn.common.selectAll }));
    await user.click(
      screen.getByRole('button', { name: text.zero.button.replace('{{count}}', '2') }),
    );
    const sent = () => calls(fetchMock, 'PUT', '/api/v1/stock-counts/5/zero-uncounted');
    const dialog = within(await screen.findByRole('dialog'));
    expect(sent()).toHaveLength(0);
    await user.click(dialog.getByRole('button', { name: text.zero.confirm }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(await bodyOf(sent()[0])).toEqual({ lineIds: [31, 32] });
  });

  it('zeroes products of a posted count, saying that it posts them', async () => {
    const fetchMock = signedIn(ADMIN_ME, {
      'GET /api/v1/stock-counts/5': () =>
        json({ ...COUNT, status: 'APPROVED', effectiveDate: '2026-12-15', uncountedLines: 3 }),
      'GET /api/v1/stock-counts/5/sheet': () =>
        json({
          totals: {
            lines: 3,
            counted: 0,
            uncounted: 3,
            matched: 0,
            different: 0,
            unlisted: 0,
            foreign: 0,
            surplusLines: 0,
            surplusQty: '0',
            surplusAmount: '0.00',
            shortageLines: 0,
            shortageQty: '0',
            shortageAmount: '0.00',
            netQty: '0',
            netAmount: '0.00',
            unpriced: 0,
          },
          suppliers: [],
          rows: [row(31, 'Архи'), row(32, 'Пиво'), row(33, 'Дарс', '2')],
          truncated: false,
        }),
      'PUT /api/v1/stock-counts/5/zero-uncounted': () => json({ changed: 2 }),
    });
    renderApp('/inventory/counts/5', fetchMock);
    const user = userEvent.setup();
    const tickOf = (name: string) => text.zero.tick.replace('{{name}}', name);
    await user.click(
      await screen.findByRole('tab', { name: new RegExp(`^${text.views.UNCOUNTED}`) }),
    );
    expect(await screen.findByRole('checkbox', { name: tickOf('Дарс') })).toBeDisabled();
    expect(screen.getAllByRole('cell', { name: '7' })).toHaveLength(3);
    await user.click(screen.getByRole('checkbox', { name: mn.common.selectAll }));
    await user.click(
      screen.getByRole('button', { name: text.zero.button.replace('{{count}}', '2') }),
    );
    const sent = () => calls(fetchMock, 'PUT', '/api/v1/stock-counts/5/zero-uncounted');
    const dialog = within(await screen.findByRole('dialog'));
    expect(sent()).toHaveLength(0);
    expect(
      dialog.getByText(text.zero.textPosted.replace('{{date}}', '2026-12-15')),
    ).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: text.zero.confirm }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(await bodyOf(sent()[0])).toEqual({ lineIds: [31, 32] });
  });
});
