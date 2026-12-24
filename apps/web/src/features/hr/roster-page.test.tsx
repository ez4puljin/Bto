import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { addDays, businessDate } from '@tugeel/shared/time';
import { describe, expect, it } from 'vitest';
import { weekdayOf } from '@/lib/calendar';
import { bodyOf, calls } from '@/test/inventory-fixtures';
import { ADMIN_ME, json, type Me, renderApp, signedIn } from '@/test/render-app';

type Schemas = components['schemas'];
type Cell = Schemas['HrRosterCell'];

const text = mn.hr.roster;
const LEADER: Me = { ...ADMIN_ME, permissions: ['hr.team.manage'], roles: [] };
const PATH = '/api/v1/hr/roster';
const SWAPS = '/api/v1/hr/shift-swaps';
const MORNING = { start: '09:00', end: '16:00', breakMinutes: 0 };
const EVENING = { start: '16:00', end: '22:00', breakMinutes: 0 };

const today = businessDate();
/** Next week's Monday: nothing in it is past. */
const monday = addDays(today, 7 - weekdayOf(today));
const cell = (date: string, values: Partial<Cell> = {}): Cell => ({
  date,
  source: 'COMPANY',
  works: true,
  start: '09:00',
  end: '18:00',
  breakMinutes: 60,
  minutes: 480,
  status: null,
  lateMinutes: 0,
  ...values,
});
const typed = (date: string, hours: typeof MORNING): Cell =>
  cell(date, { source: 'ROSTER', ...hours, minutes: 420 });
const week = (from: string, days: Record<number, Partial<Cell>> = {}): Cell[] =>
  Array.from({ length: 7 }, (_, index) => cell(addDays(from, index), days[index] ?? {}));
const board = (from: string, days: Cell[]): Schemas['HrRosterBoard'] => ({
  from,
  to: addDays(from, 6),
  today,
  shifts: [
    { name: 'Өглөө', ...MORNING },
    { name: 'Орой', ...EVENING },
  ],
  people: [
    {
      userId: 7,
      fullName: 'Бат Болд',
      positionId: 1,
      position: 'Худалдагч',
      divisionId: null,
      managerUserId: 1,
      editable: true,
      days,
    },
  ],
});
const swap = (values: Partial<Schemas['HrShiftSwap']> = {}): Schemas['HrShiftSwap'] => ({
  id: 3,
  userId: 7,
  fullName: 'Бат Болд',
  peerUserId: 8,
  peerName: 'Дорж Сүх',
  onDate: monday,
  peerDate: null,
  note: 'Эмнэлэг',
  status: 'PENDING_MANAGER',
  days: [{ date: monday, own: typed(monday, MORNING), peer: typed(monday, EVENING) }],
  mayAnswer: false,
  mayDecide: true,
  mayCancel: false,
  peerAnsweredAt: null,
  decidedBy: null,
  decidedAt: null,
  decisionNote: null,
  createdAt: '2026-12-22T02:00:00.000Z',
  ...values,
});
const nameOf = (index: number) => {
  const date = addDays(monday, index);
  const weekday = mn.hr.weekdays[`d${index}` as 'd0'];
  return new RegExp(`^Бат Болд, ${date.slice(5).replace('-', '\\.')} ${weekday}`);
};
const URL = `/hr/roster?date=${monday}`;

describe('«Ээлжийн хуваарь» (ADR-0391)', () => {
  it('paints days with the chosen shift and sends only what changed', async () => {
    const user = userEvent.setup();
    const days = week(monday);
    days[0] = typed(monday, MORNING);
    const fetchMock = signedIn(LEADER, {
      [`GET ${PATH}`]: () => json(board(monday, days)),
      [`PUT ${PATH}`]: () => new Response(null, { status: 204 }),
      [`GET ${SWAPS}`]: () => json([]),
    });
    renderApp(URL, fetchMock);
    const first = await screen.findByRole('button', { name: nameOf(0) });
    expect(first).toHaveAccessibleName(expect.stringContaining('Өглөө'));
    expect(screen.getByRole('button', { name: nameOf(1) })).toHaveAccessibleName(
      expect.stringContaining(text.none),
    );
    // Painting what is saved already changes nothing.
    await user.click(first);
    expect(screen.queryByRole('button', { name: mn.common.save })).not.toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: /Орой/ }));
    await user.click(screen.getByRole('button', { name: nameOf(1) }));
    await user.click(screen.getByRole('button', { name: nameOf(2) }));
    // Pressed again, a painted day goes back.
    await user.click(screen.getByRole('button', { name: nameOf(2) }));
    await user.click(screen.getByRole('radio', { name: text.off }));
    await user.click(first);
    await user.click(screen.getByRole('button', { name: mn.common.save }));
    await waitFor(() => expect(calls(fetchMock, 'PUT', PATH)).toHaveLength(1));
    expect(await bodyOf(calls(fetchMock, 'PUT', PATH)[0])).toEqual({
      cells: [
        { userId: 7, date: addDays(monday, 1), kind: 'SHIFT', shift: EVENING },
        { userId: 7, date: monday, kind: 'OFF', shift: null },
      ],
    });
    expect(await screen.findByText(text.saved)).toBeInTheDocument();
  });

  it('opens the cards from the names for HR, and says how to put people on it', async () => {
    const HR: Me = { ...LEADER, permissions: ['hr.attendance.view', 'hr.attendance.manage'] };
    const routes = (days: Schemas['HrRosterBoard']) => ({
      [`GET ${PATH}`]: () => json(days),
      [`GET ${SWAPS}`]: () => json([]),
    });
    renderApp(URL, signedIn(HR, routes(board(monday, week(monday)))));
    expect(await screen.findByRole('link', { name: 'Бат Болд' })).toHaveAttribute(
      'href',
      '/hr/staff/7',
    );
    // Everybody listed works by the roster, so HR too reads whom nobody gave a shift.
    expect(
      screen.getByText(text.unplanned.replace('{{people}}', '1').replace('{{days}}', '7')),
    ).toBeInTheDocument();
    cleanup();

    renderApp(URL, signedIn(HR, routes({ ...board(monday, []), people: [] })));
    expect(await screen.findByText(text.nobody)).toBeInTheDocument();
  });

  it('copies the week before onto this one', async () => {
    const user = userEvent.setup();
    const before = addDays(monday, -7);
    const last = week(before);
    last[2] = typed(addDays(before, 2), EVENING);
    last[3] = cell(addDays(before, 3), {
      source: 'ROSTER',
      works: false,
      start: null,
      end: null,
      minutes: 0,
    });
    const fetchMock = signedIn(LEADER, {
      [`GET ${PATH}`]: (request: Request) =>
        json(
          new globalThis.URL(request.url).searchParams.get('from') === before
            ? board(before, last)
            : board(monday, week(monday)),
        ),
      [`GET ${SWAPS}`]: () => json([]),
    });
    renderApp(URL, fetchMock);
    await user.click(await screen.findByRole('button', { name: text.copyWeek }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: nameOf(2) })).toHaveAccessibleName(
        expect.stringContaining('Орой'),
      ),
    );
    expect(screen.getByRole('button', { name: nameOf(3) })).toHaveAccessibleName(
      expect.stringContaining(text.off),
    );
    expect(screen.getByRole('button', { name: nameOf(4) })).toHaveAccessibleName(
      expect.stringContaining(text.none),
    );
  });

  it('shows a swap as what each of the two will work, and approves it', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(LEADER, {
      [`GET ${PATH}`]: () => json(board(monday, week(monday))),
      [`GET ${SWAPS}`]: () => json([swap()]),
      [`POST ${SWAPS}/3/decision`]: () => json(swap({ status: 'APPROVED', mayDecide: false })),
    });
    renderApp(URL, fetchMock);
    await user.click(await screen.findByRole('button', { name: /Ээлж солих хүсэлт: 1/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Эмнэлэг')).toBeInTheDocument();
    expect(within(dialog).getAllByText('Өглөө')).toHaveLength(2);
    await user.click(within(dialog).getByRole('button', { name: mn.hr.requests.approve }));
    await waitFor(() => expect(calls(fetchMock, 'POST', `${SWAPS}/3/decision`)).toHaveLength(1));
    expect(await bodyOf(calls(fetchMock, 'POST', `${SWAPS}/3/decision`)[0])).toEqual({
      approve: true,
      note: null,
    });
  });
});
