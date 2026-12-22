import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { bodyOf, calls } from '@/test/inventory-fixtures';
import { ADMIN_ME, json, type Me, renderApp, signedIn } from '@/test/render-app';
import type { FacilityPhoto, HandoverDay } from './api';

const text = mn.facility.handover;
const ORGANISER: Me = {
  ...ADMIN_ME,
  id: 40,
  username: 'organiser',
  fullName: 'Зохион байгуулагч Саруул',
  permissions: ['facility.checks.record'],
  roles: [],
};
const video = (values: Partial<FacilityPhoto> = {}): FacilityPhoto => ({
  id: 7,
  checkDate: '2026-06-10',
  kind: 'SHELF',
  taskId: null,
  taskName: 'Лангууны бичлэг',
  reviewId: null,
  media: 'VIDEO',
  sizeBytes: 5_000_000,
  url: '/files/7.mp4',
  takenAt: '2026-06-10T07:30:00.000Z',
  takenById: 9,
  takenByName: 'Худалдагч Нараа',
  clockSkewed: false,
  rating: null,
  ratingNote: null,
  ratedAt: null,
  ratedByName: null,
  rateable: true,
  ...values,
});
const day = (values: Partial<HandoverDay> = {}): HandoverDay => ({
  date: '2026-06-10',
  today: '2026-06-12',
  criteria: [],
  sellers: [],
  reviews: [],
  shelf: [video()],
  unratedDays: [
    { date: '2026-06-09', count: 3 },
    { date: '2026-06-10', count: 1 },
  ],
  ...values,
});
const routes = (shown: HandoverDay) => ({
  'GET /api/v1/facility/handover': () => json(shown),
  'PUT /api/v1/facility/photos/7/rating': () => json(shown.shelf[0]),
});
const group = async () =>
  within(await screen.findByRole('group', { name: text.rate.replace('{{time}}', '15:30') }));

describe('«Ээлжийн үнэлгээ» in the office: the counter videos (ADR-0392)', () => {
  it('keeps «Сайн» at one press, and asks why before «Муу» is kept', async () => {
    const fetchMock = signedIn(ORGANISER, routes(day()));
    renderApp('/hr/handover?date=2026-06-10', fetchMock);
    const user = userEvent.setup();
    const sent = () => calls(fetchMock, 'PUT', '/api/v1/facility/photos/7/rating');
    await user.click((await group()).getByRole('button', { name: text.rating.POOR }));
    expect(sent()).toHaveLength(0);
    const save = screen.getByRole('button', { name: mn.common.save });
    expect(save).toBeDisabled();
    await user.type(screen.getByRole('textbox', { name: text.why }), ' Шошго дутуу ');
    await user.click(save);
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(await bodyOf(sent()[0])).toEqual({ rating: 'POOR', note: 'Шошго дутуу' });

    await user.click((await group()).getByRole('button', { name: text.rating.GOOD }));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(await bodyOf(sent()[1])).toEqual({ rating: 'GOOD', note: null });
  });

  it('names the month’s days that still wait, and opens one', async () => {
    const fetchMock = signedIn(ORGANISER, routes(day()));
    const { router } = renderApp('/hr/handover?date=2026-06-10', fetchMock);
    const label = (date: string, count: string) =>
      text.unratedDay.replace('{{day}}', date).replace('{{count}}', count);
    expect(await screen.findByRole('button', { name: label('06-10', '1') })).toHaveAttribute(
      'aria-current',
      'date',
    );
    await userEvent.setup().click(screen.getByRole('button', { name: label('06-09', '3') }));
    await waitFor(() => expect(router.state.location.search).toBe('?date=2026-06-09'));
  });

  it('shows a rating given and its reason, and nothing to press once the days have passed', async () => {
    const old = video({ rating: 'FAIR', ratingNote: 'Дутуу өрсөн', rateable: false });
    renderApp(
      '/hr/handover?date=2026-06-10',
      signedIn(ORGANISER, routes(day({ shelf: [old], unratedDays: [] }))),
    );
    expect(await screen.findByText(text.rating.FAIR)).toBeInTheDocument();
    expect(screen.getByText('Дутуу өрсөн')).toBeInTheDocument();
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.queryByText(text.unrated)).toBeNull();
  });
});
