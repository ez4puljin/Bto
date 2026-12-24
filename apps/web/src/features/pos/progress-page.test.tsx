import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { calls } from '@/test/inventory-fixtures';
import { getSidebar, json, renderApp, signedIn, WORKER_ME } from '@/test/render-app';

type Schemas = components['schemas'];

const text = mn.pos.progress;
const PATH = '/api/v1/reports/sales-progress';

const entry = (
  values: Partial<Schemas['SalesProgressEntry']> = {},
): Schemas['SalesProgressEntry'] => ({
  userId: null,
  name: null,
  mine: false,
  from: '2026-12-23',
  to: '2026-12-31',
  plan: '9000.00',
  actual: '4500.00',
  percent: '50.00',
  state: 'BEHIND',
  expected: '5000.00',
  today: '700.00',
  todayNeeded: '1040.00',
  daysLeft: 4,
  forecast: '8100.00',
  ...values,
});
const cashier = (userId: number, name: string, senior: boolean, net: string) => ({
  userId,
  name,
  senior,
  mine: false,
  net,
});
const VIEW: Schemas['SalesProgress'] = {
  at: '2026-12-28T06:30:00.000Z',
  period: 'TODAY',
  from: '2026-12-28',
  to: '2026-12-28',
  month: '2026-12',
  places: [
    {
      tillId: 1,
      name: 'Танхим',
      mode: 'PLACE',
      mine: false,
      total: { plan: '9000.00', actual: '4500.00', percent: '50.00' },
      entries: [entry()],
    },
    {
      tillId: 2,
      name: 'Тасаг',
      mode: 'PERSON',
      mine: false,
      total: null,
      entries: [
        entry({
          userId: 40,
          name: 'Бат Болд',
          plan: null,
          percent: null,
          state: null,
          expected: null,
          today: null,
          todayNeeded: null,
          forecast: null,
        }),
      ],
    },
  ],
  points: ['09', '10'],
  tills: [
    {
      tillId: 1,
      name: 'Танхим',
      net: '700.00',
      nets: ['300.00', '400.00'],
      cashiers: [
        cashier(51, 'Ану Дорж', false, '350.00'),
        cashier(52, 'Сарнай Бат', true, '250.00'),
        cashier(53, 'Тэмүүлэн Ган', false, '100.00'),
      ],
    },
    {
      tillId: 2,
      name: 'Тасаг',
      net: '150.00',
      nets: ['0.00', '150.00'],
      cashiers: [cashier(40, 'Нандин Болд', false, '150.00')],
    },
  ],
};
const product = (productId: number, name: string, qty: string, net: string) => ({
  productId,
  sku: `10${productId}`,
  name,
  uomName: 'ш',
  thumbUrl: null,
  qty,
  net,
});
const TEA = product(1, 'Цай', '2.000', '600.00');
const GUM = product(2, 'Бохь', '9.000', '250.00');
const routes = {
  [`GET ${PATH}`]: () => json(VIEW),
  [`GET ${PATH}/products`]: () =>
    json({ from: VIEW.from, to: VIEW.to, byAmount: [TEA, GUM], byQty: [GUM, TEA] }),
};

describe('«Борлуулалтын биелэлт» (ADR-0394)', () => {
  it('shows the plans, the tills and the goods in demand to someone without any right', async () => {
    renderApp('/pos/progress', signedIn(WORKER_ME, routes));
    const bar = await screen.findByRole('progressbar', {
      name: mn.pos.plans.progressOf.replace('{{name}}', 'Танхим'),
    });
    expect(bar).toHaveAttribute('aria-valuenow', '50');
    expect(screen.getByText(text.states.BEHIND)).toBeInTheDocument();
    expect(screen.getByText('1,040₮')).toBeInTheDocument();
    expect(screen.getByText('Бат Болд')).toBeInTheDocument();
    expect(screen.getByText(text.states.NONE)).toBeInTheDocument();
    expect(getSidebar()).toHaveTextContent(mn.nav.posProgress);

    const byAmount = within(await screen.findByRole('list', { name: text.byAmount }));
    expect(byAmount.getAllByRole('listitem')[0]).toHaveTextContent(/Цай.*600₮.*2 ш/);
    const byQty = within(screen.getByRole('list', { name: text.byQty }));
    expect(byQty.getAllByRole('listitem')[0]).toHaveTextContent(/Бохь.*9 ш.*250₮/);
  });

  it('ranks each till’s senior and other cashiers apart, the most sold first', async () => {
    renderApp('/pos/progress', signedIn(WORKER_ME, routes));
    const names = async (till: string, group: string) =>
      within(await screen.findByRole('list', { name: `${till}: ${group}` }))
        .getAllByRole('listitem')
        .map((row) => row.textContent);
    expect(await names('Танхим', text.seniors)).toEqual([
      expect.stringMatching(/Сарнай Бат.*250₮.*35.7%/),
    ]);
    expect(await names('Танхим', text.juniors)).toEqual([
      expect.stringMatching(/Ану Дорж.*350₮.*50%/),
      expect.stringMatching(/Тэмүүлэн Ган.*100₮.*14.3%/),
    ]);
    expect(await names('Тасаг', text.juniors)).toEqual([expect.stringContaining('Нандин Болд')]);
    expect(screen.queryByRole('list', { name: `Тасаг: ${text.seniors}` })).toBeNull();
  });

  it('asks for the chosen period and till', async () => {
    const fetchMock = signedIn(WORKER_ME, routes);
    renderApp('/pos/progress', fetchMock);
    const user = userEvent.setup();
    await user.selectOptions(await screen.findByLabelText(text.till), '2');
    await user.click(screen.getByText(text.periods.MONTH));
    await waitFor(() => {
      const last = calls(fetchMock, 'GET', `${PATH}/products`).at(-1);
      expect(Object.fromEntries(new URL(last!.url).searchParams)).toEqual({
        period: 'MONTH',
        tillId: '2',
      });
    });
    expect(new URL(calls(fetchMock, 'GET', PATH).at(-1)!.url).searchParams.get('period')).toBe(
      'MONTH',
    );
  });
});
