import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { bodyOf, calls, list, WH1 } from '@/test/inventory-fixtures';
import { ADMIN_ME, json, renderApp, signedIn } from '@/test/render-app';

type Station = components['schemas']['PrintStation'];
const T = mn.printing;
const first = WH1;
const second = { ...WH1, id: 2, code: 'WH2', name: 'Ундааны агуулах' };

const station = (fields: Partial<Station> = {}): Station => ({
  id: 1,
  name: 'Архи 80 мм',
  kind: 'bridge',
  host: null,
  port: null,
  printerName: 'XP-80C',
  widthDots: 576,
  status: 'active',
  online: true,
  lastSeenAt: '2026-12-27T05:00:00.000Z',
  health: 'no_paper',
  warehouses: [{ id: first.id, name: first.name }],
  createdAt: '2026-12-27T01:00:00.000Z',
  ...fields,
});

describe('«Систем → Принтер» (ADR-0410)', () => {
  it('shows whose slips a printer prints and how it stands', async () => {
    renderApp(
      '/system/printers',
      signedIn(ADMIN_ME, { 'GET /api/v1/printing/stations': () => json([station()]) }),
    );
    const row = await screen.findByRole('row', { name: /Архи 80 мм/ });
    expect(row).toHaveTextContent(first.name);
    expect(row).toHaveTextContent(T.health.no_paper);
  });

  it('adds a warehouse’s printer, named after it, and shows its PowerShell line once', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(ADMIN_ME, {
      'GET /api/v1/printing/stations': () => json([station()]),
      'GET /api/v1/warehouses': () => list([first, second]),
      'POST /api/v1/printing/stations': () =>
        json({ station: station({ id: 2, name: 'Шинэ' }), key: `bps_2_${'k'.repeat(32)}` }, 201),
    });
    renderApp('/system/printers', fetchMock);
    await user.click(await screen.findByRole('button', { name: T.add }));
    const dialog = await screen.findByRole('dialog');
    // The warehouse another printer serves says so: ticking it here moves it.
    expect(
      await within(dialog).findByText(T.warehouseTaken.replace('{{name}}', 'Архи 80 мм')),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('checkbox', { name: new RegExp(second.name) }));
    const name = T.autoName.replace('{{warehouse}}', second.name);
    expect(within(dialog).getByLabelText(T.fields.name)).toHaveValue(name);
    await user.click(within(dialog).getByRole('button', { name: mn.common.save }));
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/printing/stations')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/printing/stations')[0])).toMatchObject({
      name,
      kind: 'bridge',
      warehouseIds: [second.id],
    });
    expect(await screen.findByText(/install\.ps1.*bps_2_k/)).toBeInTheDocument();
  });
});
