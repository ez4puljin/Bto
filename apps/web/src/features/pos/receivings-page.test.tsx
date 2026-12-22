import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { calls } from '@/test/inventory-fixtures';
import { ADMIN_ME, json, type Me, renderApp, signedIn } from '@/test/render-app';
import type { StoreReceivingDetail, StoreReceivingLine } from './receivings-api';

const text = mn.pos.receivings;
const ORGANISER: Me = {
  ...ADMIN_ME,
  id: 40,
  username: 'organiser',
  fullName: 'Зохион байгуулагч Саруул',
  permissions: ['inventory.store_receivings.approve'],
  roles: [],
};
const line = (values: Partial<StoreReceivingLine>): StoreReceivingLine => ({
  id: 71,
  productId: 1,
  productSku: '1001',
  productName: 'Сүү 1 л',
  productUnitId: 1,
  unitName: 'ш',
  barcode: null,
  enteredQty: '5',
  qtyBase: '5',
  unitPrice: '100.00',
  amount: '500.00',
  previous: null,
  priceChanged: false,
  enteredById: 9,
  enteredByName: 'Худалдагч Нараа',
  correctionCount: 0,
  enteredAt: '2026-06-10T02:00:00.000Z',
  qtyBefore: null,
  deletionAsksReason: true,
  ...values,
});
const DETAIL: StoreReceivingDetail = {
  id: 5,
  warehouseId: 3,
  warehouseName: 'Үндсэн заал',
  supplierId: 2,
  supplierName: 'Сүү ХХК',
  status: 'SUBMITTED',
  supplierDocNo: null,
  note: null,
  returnNote: null,
  hasPhoto: false,
  lineCount: 2,
  totalAmount: '1000.00',
  createdByName: 'Худалдагч Нараа',
  createdAt: '2026-06-10T02:00:00.000Z',
  submittedAt: '2026-06-10T03:00:00.000Z',
  approvedAt: null,
  approvedByName: null,
  receiptId: null,
  receiptNumber: null,
  updatedAt: '2026-06-10T03:00:00.000Z',
  batchId: null,
  totalQtyBase: '10',
  priceChangedCount: 0,
  lines: [
    line({}),
    line({ id: 72, productId: 2, productName: 'Тараг', deletionAsksReason: false }),
  ],
};
const routes = () => ({
  'GET /api/v1/store-receivings/context': () =>
    json({ storeWarehouses: [], mayManage: false, mayApprove: true, maySeePrices: false }),
  'GET /api/v1/store-receivings': () => json({ data: [], nextCursor: null }),
  'GET /api/v1/store-receivings/5': () => json(DETAIL),
  'DELETE /api/v1/store-receivings/5/lines/71': () => json(DETAIL),
  'DELETE /api/v1/store-receivings/5/lines/72': () => json(DETAIL),
});
const deleteIn = async (product: string) =>
  within((await screen.findByText(product)).closest('tr') as HTMLElement).getByRole('button', {
    name: text.removeLine,
  });

describe('deleting a receiving’s line (ADR-0392)', () => {
  it('asks why a seller’s line goes, and the answer deletes it', async () => {
    const fetchMock = signedIn(ORGANISER, routes());
    renderApp('/pos/receivings?tab=notes&receiving=5', fetchMock);
    const user = userEvent.setup();
    const sent = () => calls(fetchMock, 'DELETE', '/api/v1/store-receivings/5/lines/71');
    await user.click(await deleteIn('Сүү 1 л'));
    const dialog = within(await screen.findByRole('dialog', { name: text.deleteReason.title }));
    expect(dialog.getByText(/Худалдагч Нараа оруулсан/)).toBeInTheDocument();
    expect(sent()).toHaveLength(0);
    await user.click(dialog.getByRole('button', { name: text.deleteReason.NOT_DELIVERED }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(new URL(sent()[0]!.url).searchParams.get('reason')).toBe('NOT_DELIVERED');
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: text.deleteReason.title })).toBeNull(),
    );
  });

  it('deletes the caller’s own line at once', async () => {
    const fetchMock = signedIn(ORGANISER, routes());
    renderApp('/pos/receivings?tab=notes&receiving=5', fetchMock);
    await userEvent.setup().click(await deleteIn('Тараг'));
    await waitFor(() =>
      expect(calls(fetchMock, 'DELETE', '/api/v1/store-receivings/5/lines/72')).toHaveLength(1),
    );
    expect(screen.queryByRole('dialog', { name: text.deleteReason.title })).toBeNull();
  });
});
