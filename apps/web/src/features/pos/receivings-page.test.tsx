import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { calls } from '@/test/inventory-fixtures';
import { ADMIN_ME, json, type Me, renderApp, signedIn } from '@/test/render-app';
import type {
  StoreReceivingBatchDetail,
  StoreReceivingBatchSupplier,
  StoreReceivingDetail,
  StoreReceivingLine,
} from './receivings-api';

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

const note = (values: Partial<StoreReceivingBatchSupplier>): StoreReceivingBatchSupplier => ({
  receivingId: 5,
  supplierId: 2,
  supplierName: 'Сүү ХХК',
  status: 'OPEN',
  supplierDocNo: null,
  noteNo: null,
  lineCount: 2,
  totalQtyBase: '10',
  totalAmount: '1000.00',
  enteredByNames: ['Худалдагч Нараа'],
  corrections: 0,
  approvedAt: null,
  approvedByName: null,
  receiptId: null,
  receiptNumber: null,
  ...values,
});
const DAY: StoreReceivingBatchDetail = {
  id: 15,
  warehouseId: 4,
  warehouseName: 'Заалны архи',
  businessDate: '2026-06-10',
  note: null,
  status: 'OPEN',
  createdByName: 'Зохион байгуулагч Саруул',
  createdAt: '2026-06-10T01:00:00.000Z',
  closedAt: null,
  archivedAt: null,
  supplierCount: 3,
  matchedCount: 1,
  lineCount: 4,
  totalAmount: '3000.00',
  suppliers: [
    note({ noteNo: 1 }),
    note({ receivingId: 6, supplierId: 3, supplierName: 'Талх ХХК', lineCount: 1 }),
    note({
      receivingId: 7,
      noteNo: 2,
      supplierDocNo: 'П-2',
      lineCount: 1,
      status: 'APPROVED',
      approvedAt: '2026-06-10T04:00:00.000Z',
      receiptId: 90,
      receiptNumber: 'R-1',
    }),
  ],
  lines: [],
};
const OTHER_DAY = {
  ...DAY,
  id: 14,
  warehouseId: 3,
  warehouseName: 'Үндсэн заал',
  matchedCount: 0,
};
const dayRoutes = (day: StoreReceivingBatchDetail = DAY) => ({
  ...routes(),
  'GET /api/v1/store-receivings/context': () =>
    json({
      storeWarehouses: [
        { id: 3, name: 'Үндсэн заал' },
        { id: 4, name: 'Заалны архи' },
      ],
      mayManage: false,
      mayApprove: true,
      maySeePrices: false,
    }),
  'GET /api/v1/store-receiving-batches': () => json({ data: [day, OTHER_DAY], nextCursor: null }),
  'GET /api/v1/store-receiving-batches/15': () => json(day),
  'GET /api/v1/store-receiving-batches/15/work': () => json({ staff: [], corrections: [] }),
  'GET /api/v1/store-receivings/5': () => json({ ...DETAIL, status: 'OPEN', batchId: 15 }),
  'GET /api/v1/pricing/reviews/receiving-days': () =>
    json([
      {
        batchId: 15,
        receivingId: 7,
        receiptId: 90,
        checked: true,
        reviewed: 2,
        waiting: 0,
        reviewedByNames: ['Нягтлан Туяа'],
        lastReviewedAt: '2026-06-11T02:00:00.000Z',
      },
    ]),
  'POST /api/v1/store-receiving-batches/15/move-lines': () => json({ batchId: 15, receivingId: 8 }),
  'POST /api/v1/store-receiving-batches/15/move-notes': () => json({ batchId: 14 }),
  'POST /api/v1/store-receiving-batches/15/archive': () => json(day),
});
const days = mn.pos.receivingDays;

describe('several notes, moves and the archive (ADR-0403)', () => {
  it('ticked suppliers go to another open day; a matched one has no tick', async () => {
    const fetchMock = signedIn(ORGANISER, dayRoutes());
    renderApp('/pos/receivings/days/15', fetchMock);
    const user = userEvent.setup();
    expect(await screen.findByText('2-р падаан · №П-2')).toBeInTheDocument();
    expect(await screen.findByText(days.review.done)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /№П-2/ })).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: 'Талх ХХК-г сонгох' }));
    await user.click(screen.getByRole('button', { name: days.moveNotes.open }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByRole('option', { name: /Үндсэн заал/ })).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: days.move.open }));
    const sent = () => calls(fetchMock, 'POST', '/api/v1/store-receiving-batches/15/move-notes');
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(await sent()[0]!.clone().json()).toEqual({ receivingIds: [6], toBatchId: 14 });
  });

  it('ticked goods become a new note with one press', async () => {
    const fetchMock = signedIn(ORGANISER, dayRoutes());
    renderApp('/pos/receivings/days/15?receiving=5', fetchMock);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('checkbox', { name: 'Тараг-г сонгох' }));
    await user.click(screen.getByRole('button', { name: days.move.toNew }));
    const sent = () => calls(fetchMock, 'POST', '/api/v1/store-receiving-batches/15/move-lines');
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(await sent()[0]!.clone().json()).toEqual({ lineIds: [72] });
  });

  it('a closed day goes to the archive; its price review stays readable', async () => {
    const fetchMock = signedIn(
      ORGANISER,
      dayRoutes({ ...DAY, status: 'CLOSED', closedAt: '2026-06-10T09:00:00.000Z' }),
    );
    renderApp('/pos/receivings/days/15', fetchMock);
    expect(await screen.findByText(/Нягтлан Туяа/)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).toBeNull();
    await userEvent.setup().click(screen.getByRole('button', { name: days.archive.put }));
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/store-receiving-batches/15/archive')).toHaveLength(
        1,
      ),
    );
  });
});
