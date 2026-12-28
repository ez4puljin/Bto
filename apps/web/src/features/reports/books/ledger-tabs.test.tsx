import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { afterEach, expect, it, vi } from 'vitest';
import { ADMIN_ME, json, renderApp, signedIn } from '@/test/render-app';

const labels = mn.reports.prompt;
const originalUrl = window.location.href;

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, '', originalUrl);
});

async function promptFor(path: string) {
  window.history.replaceState(null, '', path);
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  const user = userEvent.setup();
  const { router } = renderApp(
    path,
    signedIn(ADMIN_ME, {
      'GET /api/v1/reports/book-options': () =>
        json({ warehouses: [], users: [], customerCategories: [] }),
      'GET /api/v1/finance/reports/ledger/accounts': () => json({ data: [] }),
      'GET /api/v1/finance/reports/ledger': () =>
        json({ opening: '0', debit: '0', credit: '0', closing: '0', data: [] }),
      'GET /api/v1/suppliers': () =>
        json({ data: [{ id: 8, name: 'Beta', code: '008' }], nextCursor: null }),
    }),
  );
  const dialog = within(await screen.findByRole('dialog', {}, { timeout: 10000 }));
  const submit = dialog.getByRole('button', { name: labels.submit });
  return { user, router, open, dialog, submit };
}

it('opens independent supplier reports and keeps the original filters ready to reuse', async () => {
  const path = '/reports/party-ledger';
  const { user, router, open, dialog, submit } = await promptFor(
    path + '?s=7&sn=Alpha&a=1&a=2&dt=0&d=order',
  );
  const initial = router.state.location;
  await user.click(submit);
  expect(open).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith(
    expect.stringMatching(/^\/reports\/party-ledger\?/),
    '_blank',
    'noopener',
  );
  const first = new URL(String(open.mock.calls[0]![0]), window.location.origin).searchParams;
  expect(first.get('s')).toBe('7');
  expect(first.get('sn')).toBe('Alpha');
  expect(first.getAll('a')).toEqual(['1', '2']);
  expect(first.get('dt')).toBe('0');
  expect(first.get('d')).toBe('order');
  expect(first.get('from')).toBeTruthy();
  expect(first.get('to')).toBeTruthy();
  await user.click(dialog.getByRole('button', { name: labels.change }));
  await user.type(dialog.getByLabelText(mn.reports.ledger.prompt.supplier), 'Beta');
  await user.click(await dialog.findByRole('button', { name: /Beta/ }));
  await user.click(submit);
  expect(open).toHaveBeenCalledTimes(2);
  const second = new URL(String(open.mock.calls[1]![0]), window.location.origin).searchParams;
  first.set('s', '8');
  first.set('sn', 'Beta · 008');
  expect(second.toString()).toBe(first.toString());
  expect(router.state.location).toEqual(initial);
  await user.click(dialog.getByRole('button', { name: labels.currentTab }));
  await waitFor(() => expect(router.state.location.search).toBe('?' + second.toString()));
  expect(open).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('still runs the money ledger in the same tab by default', async () => {
  const { user, router, open, dialog, submit } = await promptFor('/reports/money-ledger');
  expect(dialog.getByRole('button', { name: labels.newTab })).toBeInTheDocument();
  await user.click(submit);
  await waitFor(() => expect(router.state.location.search).toContain('from='));
  expect(open).not.toHaveBeenCalled();
});
