import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { bodyOf, calls } from '@/test/inventory-fixtures';
import { ADMIN_ME, json, type Me, renderApp, signedIn } from '@/test/render-app';
import type { EquipmentCheck, EquipmentMonth } from './api';

const text = mn.facility.equipment;
const ORGANISER: Me = {
  ...ADMIN_ME,
  id: 40,
  username: 'organiser',
  fullName: 'Зохион байгуулагч Саруул',
  permissions: ['facility.checks.record'],
  roles: [],
};
const SENT: EquipmentCheck = {
  id: 9,
  weekDate: '2026-06-13',
  weekFrom: '2026-06-07',
  userId: 12,
  userName: 'Камер хянагч Хулан',
  status: 'SENT',
  note: null,
  sentAt: '2026-06-10T03:00:00.000Z',
  decidedAt: null,
  decidedByName: null,
  decisionNote: null,
  faulty: 1,
  answers: [
    {
      itemId: 1,
      itemName: 'Камер',
      state: 'FAULTY',
      note: 'Зураггүй',
      photoId: null,
      photoUrl: null,
    },
    { itemId: 2, itemName: 'Принтер', state: 'OK', note: null, photoId: null, photoUrl: null },
  ],
};
const MONTH: EquipmentMonth = {
  month: '2026-06',
  today: '2026-06-12',
  weeks: [
    { weekDate: '2026-06-06', weekFrom: '2026-05-31' },
    { weekDate: '2026-06-13', weekFrom: '2026-06-07' },
  ],
  people: [{ id: 12, fullName: 'Камер хянагч Хулан' }],
  checks: [SENT],
};
const open = () =>
  screen.findByRole('button', {
    name: text.open
      .replace('{{name}}', SENT.userName)
      .replace('{{from}}', '06.07')
      .replace('{{to}}', '06.13'),
  });
const shown = () =>
  signedIn(ORGANISER, {
    'GET /api/v1/facility/equipment': () => json(MONTH),
    'PUT /api/v1/facility/equipment/checks/9/decision': () => json(SENT),
  });

describe('«Төхөөрөмжийн шалгалт»', () => {
  it('shows who sent which week, and confirms one with a press', async () => {
    const fetchMock = shown();
    renderApp('/hr/equipment?month=2026-06', fetchMock);
    const user = userEvent.setup();
    const cell = await open();
    expect(cell).toHaveTextContent(text.state.SENT);
    expect(cell).toHaveTextContent(text.faulty.replace('{{count}}', '1'));
    // The week before has passed with nothing sent.
    expect(screen.getByText(text.state.NONE)).toBeInTheDocument();
    await user.click(cell);
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('Зураггүй')).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: text.confirm }));
    const sent = calls(fetchMock, 'PUT', '/api/v1/facility/equipment/checks/9/decision');
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(await bodyOf(sent[0])).toEqual({ status: 'CONFIRMED', note: null });
  });

  it('sends a sheet back only with a reason', async () => {
    const fetchMock = shown();
    renderApp('/hr/equipment?month=2026-06', fetchMock);
    const user = userEvent.setup();
    await user.click(await open());
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: text.return }));
    expect(dialog.getByRole('button', { name: text.return })).toBeDisabled();
    await user.type(dialog.getByRole('textbox', { name: text.why }), ' Хөргөгчийг шалгаагүй ');
    await user.click(dialog.getByRole('button', { name: text.return }));
    const sent = () => calls(fetchMock, 'PUT', '/api/v1/facility/equipment/checks/9/decision');
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(await bodyOf(sent()[0])).toEqual({
      status: 'RETURNED',
      note: 'Хөргөгчийг шалгаагүй',
    });
  });
});
