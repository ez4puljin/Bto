import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { ADMIN_ME, json, renderApp, signedIn } from '@/test/render-app';

// Cancelling a posted «Хөдөлгөөн» with its reason (ADR-0425).

type Schemas = components['schemas'];
const STAMP = '2026-12-28T09:20:51.000Z';
const copy = mn.inventory.locationMoves;

const POSTED: Schemas['LocationMoveDetail'] = {
  id: 7,
  number: 'MV-2026-000007',
  status: 'POSTED',
  stage: 'POSTED',
  note: null,
  sources: { confirmed: 1, total: 1 },
  dests: { confirmed: 1, total: 1 },
  createdAt: STAMP,
  createdByName: 'Нярав Дорж',
  sentAt: STAMP,
  sentByName: 'Нярав Дорж',
  postedAt: STAMP,
  cancelledAt: null,
  cancelledByName: null,
  cancelReason: null,
  canCancel: true,
  lines: [
    {
      id: 70,
      productId: 10,
      productSku: '102061',
      productName: 'Кола 500мл',
      unitName: 'ш',
      sourceWarehouseId: 1,
      sourceWarehouseName: 'Төв агуулах',
      destWarehouseId: 2,
      destWarehouseName: 'Заал',
      homeWarehouseName: 'Төв агуулах',
      sourceOnHand: '100',
      qty: '60',
      sentQty: '60',
      receivedQty: '60',
      mismatch: false,
      transferId: 969,
      transferNumber: 'TR-2026-000969',
    },
  ],
  signoffs: [
    {
      warehouseId: 1,
      warehouseName: 'Төв агуулах',
      side: 'SOURCE',
      confirmedAt: STAMP,
      confirmedByName: 'Нярав Дорж',
      mine: true,
    },
    {
      warehouseId: 2,
      warehouseName: 'Заал',
      side: 'DEST',
      confirmedAt: STAMP,
      confirmedByName: 'Худалдагч Сараа',
      mine: true,
    },
  ],
};

describe('cancelling a posted move', () => {
  it('asks why, sends the reason and shows who cancelled it', async () => {
    const user = userEvent.setup();
    let move = POSTED;
    let reason: unknown;
    const fetchMock = signedIn(ADMIN_ME, {
      'GET /api/v1/location-moves/7': () => json(move),
      'POST /api/v1/location-moves/7/cancel': async (request) => {
        reason = await request.json();
        move = {
          ...POSTED,
          status: 'CANCELLED',
          stage: 'CANCELLED',
          postedAt: null,
          cancelledAt: STAMP,
          cancelledByName: 'Ахлах Болд',
          cancelReason: 'Буруу бараа бичсэн',
          canCancel: false,
        };
        return json(move);
      },
    });
    renderApp('/inventory/location-moves/7', fetchMock);
    await user.click(await screen.findByRole('button', { name: copy.cancel }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(copy.cancelPostedHint)).toBeInTheDocument();
    const confirm = within(dialog).getByRole('button', { name: copy.cancel });
    await user.type(within(dialog).getByLabelText(copy.cancelReason), '  ');
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText(copy.cancelReason), 'Буруу бараа бичсэн');
    await user.click(confirm);
    expect(await screen.findByText('Буруу бараа бичсэн')).toBeInTheDocument();
    expect(screen.getByText(/Ахлах Болд/)).toBeInTheDocument();
    expect(screen.getByText(copy.cancelledReturned)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: copy.cancel })).not.toBeInTheDocument(),
    );
    expect(reason).toEqual({ reason: 'Буруу бараа бичсэн' });
  });

  it('offers no cancelling to who may not write every location of it', async () => {
    renderApp(
      '/inventory/location-moves/7',
      signedIn(ADMIN_ME, {
        'GET /api/v1/location-moves/7': () => json({ ...POSTED, canCancel: false }),
      }),
    );
    await screen.findByText('Кола 500мл', { exact: false });
    expect(screen.queryByRole('button', { name: copy.cancel })).not.toBeInTheDocument();
  });
});
