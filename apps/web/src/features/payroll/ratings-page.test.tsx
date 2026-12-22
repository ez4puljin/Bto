import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { bodyOf, calls } from '@/test/inventory-fixtures';
import { ADMIN_ME, findSidebar, json, type Me, renderApp, signedIn } from '@/test/render-app';

type Schemas = components['schemas'];
type Entry = Schemas['PayrollRatingEntry'];

const text = mn.payroll.web.ratings;
const outcomes = mn.payroll.ratings.outcomes;
/** No payroll right at all: a KPI item names this person as the evaluator. */
const EVALUATOR: Me = {
  ...ADMIN_ME,
  id: 19,
  username: 'zohion',
  fullName: 'Зохион Бат',
  permissions: [],
  roles: [],
};
const entry = (values: Partial<Entry> = {}): Entry => ({
  userId: 5,
  fullName: 'Худалдагч Сараа',
  positionId: 4,
  position: 'Худалдагч',
  itemKey: 'clean',
  itemName: 'Өрөлт, цэвэрлэгээ',
  frequency: 'DAILY',
  evaluatorUserId: 19,
  evaluatorName: 'Зохион Бат',
  date: '2026-12-23',
  from: '2026-12-23',
  worked: true,
  due: true,
  rating: null,
  ...values,
});
const SECOND = entry({ userId: 6, fullName: 'Худалдагч Дулмаа' });
const month = (entries: Entry[], values: Partial<Schemas['PayrollRatingsMonth']> = {}) => ({
  month: '2026-12',
  today: '2026-12-23',
  kpiFrom: '2026-12-23',
  closed: false,
  pending: entries.filter((one) => one.due).length,
  entries,
  ...values,
});
const routes = (body: Schemas['PayrollRatingsMonth']) => ({
  'GET /api/v1/payroll/ratings/mine': () => json(body),
  'GET /api/v1/payroll/ratings/status': () => json({ evaluator: true, pending: body.pending }),
  'PUT /api/v1/payroll/ratings': () => json({ saved: 1 }),
});
const pills = (person: string, item = 'Өрөлт, цэвэрлэгээ', date = '2026-12-23') =>
  screen.findByRole('group', {
    name: text.choose
      .replace('{{name}}', person)
      .replace('{{item}}', item)
      .replace('{{date}}', date),
  });

describe('«KPI-ийн үнэлгээ» (ADR-0385)', () => {
  it('saves «Сайн» at one press, for a person without any payroll right', async () => {
    const fetchMock = signedIn(EVALUATOR, routes(month([entry(), SECOND])));
    renderApp('/hr/payroll/ratings?month=2026-12', fetchMock);
    const user = userEvent.setup();
    const row = within(await pills('Худалдагч Сараа'));
    await user.click(row.getByRole('button', { name: outcomes.GOOD }));
    await waitFor(() => expect(calls(fetchMock, 'PUT', '/api/v1/payroll/ratings')).toHaveLength(1));
    expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/payroll/ratings')[0])).toEqual({
      ratings: [
        { userId: 5, itemKey: 'clean', date: '2026-12-23', outcome: 'GOOD', comment: null },
      ],
    });
    // Nobody but payroll sees everyone's.
    expect(screen.queryByRole('radio', { name: text.scopes.ALL })).toBeNull();
  });

  it('asks a reason for «Муу» before anything is saved', async () => {
    const fetchMock = signedIn(EVALUATOR, routes(month([entry()])));
    renderApp('/hr/payroll/ratings?month=2026-12', fetchMock);
    const user = userEvent.setup();
    await user.click(
      within(await pills('Худалдагч Сараа')).getByRole('button', { name: outcomes.POOR }),
    );
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    expect(await dialog.findByText(mn.validation.required)).toBeInTheDocument();
    expect(calls(fetchMock, 'PUT', '/api/v1/payroll/ratings')).toHaveLength(0);
    await user.type(dialog.getByLabelText(text.comment), 'Тавиур дүүргээгүй');
    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    await waitFor(() => expect(calls(fetchMock, 'PUT', '/api/v1/payroll/ratings')).toHaveLength(1));
    expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/payroll/ratings')[0])).toEqual({
      ratings: [
        {
          userId: 5,
          itemKey: 'clean',
          date: '2026-12-23',
          outcome: 'POOR',
          comment: 'Тавиур дүүргээгүй',
          photoIds: [],
        },
      ],
    });
  });

  it('rates everyone still waiting «Сайн» together', async () => {
    const away = entry({ userId: 7, fullName: 'Амарсан Болд', worked: false, due: false });
    const fetchMock = signedIn(EVALUATOR, routes(month([entry(), SECOND, away])));
    renderApp('/hr/payroll/ratings?month=2026-12', fetchMock);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: text.allGood.replace('{{count}}', '2') }),
    );
    await waitFor(() => expect(calls(fetchMock, 'PUT', '/api/v1/payroll/ratings')).toHaveLength(1));
    const body = (await bodyOf(calls(fetchMock, 'PUT', '/api/v1/payroll/ratings')[0])) as {
      ratings: { userId: number; outcome: string }[];
    };
    expect(body.ratings.map((one) => [one.userId, one.outcome])).toEqual([
      [5, 'GOOD'],
      [6, 'GOOD'],
    ]);
  });

  it('keeps an approved month as it is', async () => {
    renderApp(
      '/hr/payroll/ratings?month=2026-12',
      signedIn(EVALUATOR, routes(month([entry()], { closed: true }))),
    );
    expect(await screen.findByText(text.closed)).toBeInTheDocument();
    expect(
      within(await pills('Худалдагч Сараа')).getByRole('button', { name: outcomes.GOOD }),
    ).toBeDisabled();
  });

  it('puts what waits on the home page of its evaluator', async () => {
    renderApp('/', signedIn(EVALUATOR, routes(month([entry(), SECOND]))));
    expect(await screen.findByRole('link', { name: `${text.attention}: 2` })).toHaveAttribute(
      'href',
      '/hr/payroll/ratings?due=1',
    );
  });

  it('is in the menu of whoever holds a payroll right, who may read everyone’s', async () => {
    const hr: Me = { ...EVALUATOR, id: 30, permissions: ['hr.payroll.view'] };
    renderApp(
      '/hr/payroll/ratings?month=2026-12&scope=all',
      signedIn(hr, {
        ...routes(month([])),
        'GET /api/v1/payroll/ratings': () => json(month([entry()])),
      }),
    );
    // Reading is not rating: only the evaluator or payroll's manager may press.
    expect(
      within(await pills('Худалдагч Сараа')).getByRole('button', { name: outcomes.GOOD }),
    ).toBeDisabled();
    expect(
      await within(await findSidebar()).findByRole('link', { name: mn.payroll.web.nav.ratings }),
    ).toBeInTheDocument();
  });
});
