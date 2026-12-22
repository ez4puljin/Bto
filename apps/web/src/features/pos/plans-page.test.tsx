import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { bodyOf, calls } from '@/test/inventory-fixtures';
import { ADMIN_ME, json, type Me, renderApp, signedIn } from '@/test/render-app';

type Schemas = components['schemas'];
type Entry = Schemas['SalesPlanEntry'];

const text = mn.pos.plans;
const fill = (template: string, values: Record<string, string>) =>
  template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => values[key] ?? '');
const staff = (...permissions: Me['permissions']): Me => ({
  ...ADMIN_ME,
  permissions,
  roles: [],
});
const MANAGER = staff('pos.plans.view', 'pos.plans.manage');

const PATH = '/api/v1/store-kpi/sales-plans';
const PLACES = `${PATH}/places`;
const SELLER = { id: 1, name: 'Худалдагч' };
const LIQUOR = { id: 2, name: 'Архины касс' };

const entry = (values: Partial<Entry> = {}): Entry => ({
  userId: null,
  name: null,
  plan: null,
  from: '2026-12-01',
  to: '2026-12-31',
  actual: '6000.00',
  percent: null,
  suggested: '9000.00',
  forecast: null,
  daysLeft: 0,
  dailyNeeded: null,
  ...values,
});
const plan = (values: Partial<Schemas['SalesPlan']> = {}): Schemas['SalesPlan'] => ({
  id: 5,
  from: '2026-12-01',
  to: '2026-12-31',
  amount: '10000.00',
  status: 'APPROVED',
  approvedByName: 'Ерөнхий Дулам',
  approvedAt: '2026-12-01T02:00:00.000Z',
  history: [],
  ...values,
});
const month = (values: Partial<Schemas['SalesPlanMonth']> = {}): Schemas['SalesPlanMonth'] => ({
  month: '2026-12',
  today: '2026-12-20',
  locked: false,
  positions: [SELLER, LIQUOR],
  places: [
    {
      tillId: 1,
      code: 'T1',
      name: 'Танхим',
      mode: 'PLACE',
      positions: [SELLER],
      entries: [
        entry({
          plan: plan(),
          percent: '60.00',
          forecast: '9300.00',
          daysLeft: 12,
          dailyNeeded: '334.00',
        }),
      ],
    },
    {
      tillId: 2,
      code: 'T2',
      name: 'Тасаг',
      mode: 'PERSON',
      positions: [LIQUOR],
      entries: [entry({ userId: 40, name: 'Бат Болд' })],
    },
  ],
  ...values,
});
const routes = (view = month()) => ({
  [`GET ${PATH}`]: () => json(view),
  [`GET ${PATH}/series`]: () =>
    json({
      points: [
        { period: '2026-12-01', net: '2500.00', plan: '322.58' },
        { period: '2026-12-02', net: '3500.00', plan: null },
      ],
    }),
  [`PUT ${PATH}`]: () => json(view),
  [`PUT ${PLACES}`]: () => json(view),
});
const URL = '/pos/plans?month=2026-12';

describe('«Борлуулалтын төлөвлөгөө» (ADR-0386)', () => {
  it('shows how far each plan got, what the days left must bring, and the chart’s numbers', async () => {
    const fetchMock = signedIn(MANAGER, routes());
    renderApp(URL, fetchMock);
    expect(await screen.findByText(fill(text.measured, { names: 'Худалдагч' }))).toBeVisible();
    expect(
      screen.getByRole('progressbar', { name: fill(text.progressOf, { name: 'Танхим' }) }),
    ).toHaveAttribute('aria-valuenow', '60');
    expect(screen.getByText('60%')).toBeInTheDocument();
    expect(screen.getByText(text.outcomes.RUNNING)).toBeInTheDocument();
    expect(screen.getByText(fill(text.dailyNeeded, { days: '12' }))).toBeInTheDocument();
    expect(screen.getByText('Бат Болд')).toBeInTheDocument();
    expect(screen.getByText(text.outcomes.NONE)).toBeInTheDocument();
    const chart = within(await screen.findByRole('figure'));
    expect(chart.getByText(/^2026\.12\.01: .*2,500₮.*322\.58₮/)).toBeInTheDocument();

    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText(text.chart.of), '2:40');
    await user.click(screen.getByRole('tab', { name: text.chart.units.MONTH }));
    await waitFor(() => {
      const last = calls(fetchMock, 'GET', `${PATH}/series`).at(-1);
      expect(Object.fromEntries(new globalThis.URL(last!.url).searchParams)).toEqual({
        tillId: '2',
        userId: '40',
        unit: 'MONTH',
        month: '2026-12',
      });
    });
  });

  it('takes the suggestion for a new plan and approves it', async () => {
    const fetchMock = signedIn(MANAGER, routes());
    renderApp(URL, fetchMock);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: fill(text.enterFor, { name: 'Бат Болд' }) }),
    );
    const dialog = within(await screen.findByRole('dialog'));
    const approve = dialog.getByRole('button', { name: text.approve });
    await user.click(approve);
    expect(await dialog.findByText(mn.validation.money)).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: text.takeSuggestion }));
    await user.click(approve);
    await waitFor(() => expect(calls(fetchMock, 'PUT', PATH)).toHaveLength(1));
    expect(await bodyOf(calls(fetchMock, 'PUT', PATH)[0])).toEqual({
      month: '2026-12',
      tillId: 2,
      userId: 40,
      from: '2026-12-01',
      to: '2026-12-31',
      amount: '9000',
      status: 'APPROVED',
      reason: null,
    });
    expect(await screen.findByText(text.approved)).toBeInTheDocument();
  });

  it('asks why an approved plan changes, and shows what it said before', async () => {
    const view = month();
    view.places[0]!.entries[0]!.plan = plan({
      history: [
        {
          at: '2026-12-05T02:00:00.000Z',
          byName: 'Ерөнхий Дулам',
          from: '2026-12-01',
          to: '2026-12-31',
          amount: '8000.00',
          status: 'APPROVED',
          reason: 'Баярын өдөр нэмэгдсэн',
        },
      ],
    });
    const fetchMock = signedIn(MANAGER, routes(view));
    renderApp(URL, fetchMock);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: fill(text.editFor, { name: 'Танхим' }) }),
    );
    const dialog = within(await screen.findByRole('dialog'));
    expect(
      dialog.getByText(fill(text.why, { reason: 'Баярын өдөр нэмэгдсэн' })),
    ).toBeInTheDocument();
    const amount = dialog.getByLabelText(text.amount);
    await user.clear(amount);
    await user.type(amount, '12000');
    const save = dialog.getByRole('button', { name: mn.common.save });
    await user.click(save);
    expect(await dialog.findByText(mn.validation.required)).toBeInTheDocument();
    expect(calls(fetchMock, 'PUT', PATH)).toHaveLength(0);
    await user.type(dialog.getByLabelText(text.reason), 'Шинэ жил');
    await user.click(save);
    await waitFor(() => expect(calls(fetchMock, 'PUT', PATH)).toHaveLength(1));
    expect(await bodyOf(calls(fetchMock, 'PUT', PATH)[0])).toMatchObject({
      tillId: 1,
      userId: null,
      amount: '12000',
      status: 'APPROVED',
      reason: 'Шинэ жил',
    });
  });

  it('moves a position to the till it is ticked at, one till at most', async () => {
    const fetchMock = signedIn(MANAGER, routes());
    renderApp(URL, fetchMock);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: text.settings.open }));
    const dialog = within(await screen.findByRole('dialog'));
    const second = within(dialog.getByRole('group', { name: 'Тасаг' }));
    await user.click(second.getByRole('checkbox', { name: 'Архины касс' }));
    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    expect(await dialog.findByText(mn.validation.planPositions)).toBeInTheDocument();
    await user.click(second.getByRole('checkbox', { name: 'Худалдагч' }));
    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    await waitFor(() => expect(calls(fetchMock, 'PUT', PLACES)).toHaveLength(1));
    expect(await bodyOf(calls(fetchMock, 'PUT', PLACES)[0])).toEqual({
      places: [
        { tillId: 1, mode: 'PLACE', positionIds: [] },
        { tillId: 2, mode: 'PERSON', positionIds: [1] },
      ],
    });
  });

  it('only shows a month whose pay is approved, and a reader any month', async () => {
    renderApp(URL, signedIn(MANAGER, routes(month({ locked: true }))));
    expect(await screen.findByText(text.locked)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: fill(text.editFor, { name: 'Танхим' }) }),
    ).not.toBeInTheDocument();
  });

  it('gives a reader no buttons to change anything', async () => {
    renderApp(URL, signedIn(staff('pos.plans.view'), routes()));
    expect(await screen.findByText(text.outcomes.RUNNING)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: text.settings.open })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: fill(text.editFor, { name: 'Танхим' }) }),
    ).not.toBeInTheDocument();
  });

  it('says where to begin when no till is planned', async () => {
    const view = month();
    view.places = view.places.map((place) => ({
      ...place,
      mode: null,
      positions: [],
      entries: [],
    }));
    renderApp(URL, signedIn(MANAGER, routes(view)));
    expect(await screen.findByText(text.none)).toBeInTheDocument();
  });
});
