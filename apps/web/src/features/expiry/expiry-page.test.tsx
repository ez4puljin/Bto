import { focusManager, onlineManager } from '@tanstack/react-query';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ColumnSpec, columnLayout, fitColumns } from '@/lib/column-layout';
import { bodyOf, calls, COLA_BOX, list, UUID } from '@/test/inventory-fixtures';
import { ADMIN_ME, json, problem, renderApp, signedIn, WORKER_ME } from '@/test/render-app';
import { wedgeScan } from '@/test/scan';
import {
  CHEVRON_COLUMN,
  DEFAULT_HIDDEN_EXPIRY_COLUMNS,
  EXPIRY_COLUMN_KEYS,
  EXPIRY_COLUMN_SPECS,
  type ExpiryColumnKey,
  expiryColumnSpecs,
  FULL_DEFAULT_HIDDEN_EXPIRY_COLUMNS,
  FULL_SCREEN,
  WIDE_DEFAULT_HIDDEN_EXPIRY_COLUMNS,
} from './expiry-columns';

type Item = components['schemas']['ExpiryItemDto'];

const PAGE = '/inventory/expiry';
const today = '2026-11-07';
/** The two counts' labels once a product's base unit is known. */
const FLOOR = 'Заал (ш)';
const WAREHOUSE = 'Агуулах (ш)';

/** A second product on the shelf, its barcode the piece's. */
const OTHER: components['schemas']['BarcodeResolution'] = {
  product: { ...COLA_BOX.product, id: 20, sku: '20', name: 'Туршилтын ус' },
  unit: { id: 78, uomId: 1, uomName: 'ш', factorToBase: '1', isBase: true },
  barcode: {
    ...COLA_BOX.barcode,
    id: 6,
    code: '5901234123457',
    gtin14: '05901234123457',
  },
};

/** What a wedge scan must wait for after real typing: its first key has to read as a new burst. */
const afterTyping = () => new Promise((resolve) => setTimeout(resolve, 60));

const ITEM: Item = {
  id: 1,
  product: { id: 10, sku: '10', name: 'Туршилтын сүү', baseUomName: 'ш', thumbUrl: null },
  supplier: { id: 5, name: 'Альфа ХХК' },
  homeWarehouse: { id: 3, name: 'Төв агуулах' },
  expiryDate: '2026-11-04',
  daysLeft: -3,
  urgency: 'EXPIRED',
  qtyFloor: '12',
  qtyWarehouse: '3',
  qtyTotal: '15',
  qtyRemaining: '15',
  status: 'REVIEW',
  liability: { type: 'NONE', roles: [], users: [], note: null },
  note: 'Лангуун дээр',
  editVersion: 1,
  createdAt: '2026-11-01T02:00:00.000Z',
  createdByName: 'Болд',
  updatedAt: '2026-11-01T02:00:00.000Z',
  archivedAt: null,
  archivedByName: null,
};

const SECOND: Item = {
  ...ITEM,
  id: 2,
  product: { id: 11, sku: '11', name: 'Туршилтын тос', baseUomName: 'ш', thumbUrl: null },
  expiryDate: '2026-12-20',
  daysLeft: 43,
  urgency: 'OK',
  note: null,
};

const SUMMARY: components['schemas']['ExpirySummaryDto'] = {
  today,
  soonDays: 30,
  urgentDays: 7,
  active: 321,
  expired: 4,
  urgent: 2,
  soon: 17,
  soldOutCheck: 0,
  archived: 88,
  byStatus: { REVIEW: 300, CITY_RETURN: 20, INTERNAL_SALE: 1 },
};

const FILTERS: components['schemas']['ExpiryFiltersDto'] = {
  suppliers: [{ id: 5, name: 'Альфа ХХК' }],
  warehouses: [{ id: 3, name: 'Төв агуулах' }],
  creators: ['Болд'],
};

const page = (data: Item[], nextCursor: string | null = null) => json({ data, nextCursor });

const NO_PLACES = {
  warehouseLeft: '0',
  hallLeft: '0',
  moved: '0',
  waiting: '0',
  soldRetail: '0',
  soldWholesale: '0',
  movable: '0',
  hallEmpty: false,
  halls: [{ warehouseId: 4, name: 'Заал' }],
  moves: [],
};

const ROUTES = {
  'GET /api/v1/expiry/items/1/sales-history': () => json({ data: [], nextCursor: null }),
  'GET /api/v1/expiry/items/2/sales-history': () => json({ data: [], nextCursor: null }),
  'GET /api/v1/expiry/items/1/prices': () =>
    json({ productUnitId: 77, qty: '1', catalogUnitPrice: null, data: [] }),
  'GET /api/v1/expiry/items/2/prices': () =>
    json({ productUnitId: 77, qty: '1', catalogUnitPrice: null, data: [] }),
  'GET /api/v1/expiry/items/1/commerce': () =>
    json({
      itemVersion: 1,
      source: null,
      sourceQtyBase: null,
      sourceVersion: 0,
      liabilityFingerprint: 'a'.repeat(64),
      liableUsers: [],
      markdowns: [],
      exceptions: [],
    }),
  'GET /api/v1/expiry/items/2/commerce': () =>
    json({
      itemVersion: 1,
      source: null,
      sourceQtyBase: null,
      sourceVersion: 0,
      liabilityFingerprint: 'a'.repeat(64),
      liableUsers: [],
      markdowns: [],
      exceptions: [],
    }),
  'GET /api/v1/expiry/items/1/receipt-sources': () => json({ data: [] }),
  'GET /api/v1/expiry/items/2/receipt-sources': () => json({ data: [] }),
  'GET /api/v1/expiry/items/1/places': () => json(NO_PLACES),
  'GET /api/v1/expiry/items/2/places': () => json(NO_PLACES),
  'GET /api/v1/expiry/summary': () => json(SUMMARY),
  'GET /api/v1/expiry/filters': () => json(FILTERS),
  'GET /api/v1/expiry/items': () => page([ITEM, SECOND]),
  'GET /api/v1/expiry/items/1': () => json(ITEM),
  'GET /api/v1/expiry/items/1/history': () =>
    json({
      data: [
        {
          id: 1,
          kind: 'CREATE',
          qtyFloorOld: '0',
          qtyFloorNew: '10',
          qtyWarehouseOld: '0',
          qtyWarehouseNew: '3',
          changedAt: '2026-11-01T02:00:00.000Z',
          changedByName: 'Болд',
        },
        {
          id: 2,
          kind: 'UPDATE',
          qtyFloorOld: '10',
          qtyFloorNew: '12',
          qtyWarehouseOld: '3',
          qtyWarehouseNew: '3',
          changedAt: '2026-11-02T02:00:00.000Z',
          changedByName: 'Дорж',
        },
      ],
    }),
};

const RECEIPT_SOURCE = {
  receiptLineId: 9,
  receiptId: 4,
  receiptNumber: 'IN-0004',
  receiptDate: '2026-10-15',
  warehouseId: 3,
  qtyBase: '20',
  first: { version: 1, qtyBase: '20', grossAmount: '0', discountAmount: '0', freeGoods: true },
  current: {
    version: 2,
    accountingAmount: '20000',
    unitCost: '1000',
    grossAmount: '0',
    discountAmount: '0',
    supplierNetAmount: '0',
    freeGoods: true,
  },
  promotionEvidence: 'FREE_GOODS',
};
const commerceOf = (source: typeof RECEIPT_SOURCE | null = null) => ({
  itemVersion: 1,
  liabilityFingerprint: 'a'.repeat(64),
  liableUsers: [],
  source,
  sourceQtyBase: source ? '10' : null,
  sourceVersion: source ? 1 : 0,
  markdowns: [],
  exceptions: [],
});

const queryOf = (request: Request) => new URL(request.url).searchParams;

/** Whether the browser would ask before a reload or a closed tab. */
const browserAsks = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};
const leaveQuestion = () => screen.findByRole('dialog', { name: mn.common.discard.title });

/** The new-record dialog with a product scanned into it. */
async function scannedDialog(fetchMock: ReturnType<typeof signedIn>) {
  const rendered = renderApp(`${PAGE}?new=1`, fetchMock);
  const dialog = within(await screen.findByRole('dialog'));
  await waitFor(() => expect(dialog.getByLabelText(mn.scan.label)).toHaveFocus());
  await wedgeScan(COLA_BOX.barcode.code);
  await dialog.findByText(COLA_BOX.product.name);
  return { dialog, ...rendered };
}

async function fillRecord(
  dialog: ReturnType<typeof within>,
  user: ReturnType<typeof userEvent.setup>,
) {
  await user.type(dialog.getByLabelText(mn.expiry.columns.expiryDate), '2026-12-01');
  await user.type(dialog.getByLabelText(FLOOR), '6');
}

const SCANS = {
  [`GET /api/v1/barcodes/${COLA_BOX.barcode.code}`]: () => json(COLA_BOX),
  [`GET /api/v1/barcodes/${OTHER.barcode.code}`]: () => json(OTHER),
};

describe('ExpiryPage', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    focusManager.setFocused(undefined);
    onlineManager.setOnline(true);
    vi.restoreAllMocks();
    // Not `unstubAllGlobals`: the test setup's ResizeObserver is a stub too.
    vi.stubGlobal('matchMedia', undefined);
  });

  it('refreshes remaining quantity, commerce and sales on focus, including an accepted return', async () => {
    let current: Item = {
      ...ITEM,
      qtyFloor: '30',
      qtyWarehouse: '6',
      qtyTotal: '36',
      qtyRemaining: '36',
    };
    let history: components['schemas']['ExpirySalesRowDto'][] = [];
    const fetchMock = signedIn(ADMIN_ME, {
      ...ROUTES,
      'GET /api/v1/expiry/items': () => page([current]),
      'GET /api/v1/expiry/items/1': () => json(current),
      'GET /api/v1/expiry/items/1/sales-history': () => json({ data: history, nextCursor: null }),
    });
    renderApp(`${PAGE}?item=1`, fetchMock);
    const panel = within(await screen.findByRole('dialog'));
    const remaining = (await panel.findByText(mn.expiry.columns.qtyRemaining)).parentElement!;
    expect(within(remaining).getByText('36')).toBeInTheDocument();
    await panel.findByText(mn.expiry.salesHistory.empty);
    const commerceReads = calls(fetchMock, 'GET', '/api/v1/expiry/items/1/commerce').length;
    current = { ...current, qtyRemaining: '34' };
    history = [
      {
        id: 1,
        kind: 'SALE',
        occurredAt: '2026-12-11T02:00:00Z',
        qtyBase: '2',
        unitPrice: '1000',
        totalAmount: '2000',
        warehouseId: 3,
        warehouseName: 'Төв агуулах',
        channel: 'RETAIL',
        contextId: 1,
        contextName: 'Касс 1',
        saleId: '1',
      },
    ];
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(within(remaining).getByText('34')).toBeInTheDocument());
    const listRow = screen
      .getAllByText(ITEM.product.name)
      .find((node) => node.closest('tr'))!
      .closest('tr')!;
    expect(within(listRow).getByText('34')).toBeInTheDocument();
    expect(await panel.findByText(/Касс 1/)).toBeInTheDocument();
    expect(calls(fetchMock, 'GET', '/api/v1/expiry/items/1/commerce').length).toBeGreaterThan(
      commerceReads,
    );
    current = { ...current, qtyRemaining: '35' };
    history = [
      ...history,
      { ...history[0]!, id: 2, kind: 'RETURN', qtyBase: '1', unitPrice: null, totalAmount: null },
    ];
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(within(remaining).getByText('35')).toBeInTheDocument());
    expect(within(listRow).getByText('35')).toBeInTheDocument();
    expect(await panel.findByText(mn.expiry.salesHistory.RETURN)).toBeInTheDocument();
    expect(panel.getByLabelText(FLOOR)).toHaveValue('30');
    expect(panel.getByLabelText(WAREHOUSE)).toHaveValue('6');
  });

  it('refreshes on re-entry and reconnect without periodic requests', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let current = ITEM;
    const fetchMock = signedIn(ADMIN_ME, {
      ...ROUTES,
      'GET /api/v1/expiry/items': () => page([current]),
    });
    const { router } = renderApp(PAGE, fetchMock);
    await screen.findByText(ITEM.product.name);
    const reads = () => calls(fetchMock, 'GET', '/api/v1/expiry/items').length;
    const initial = reads();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(reads()).toBe(initial);
    await act(async () => {
      await router.navigate('/');
    });
    current = { ...ITEM, qtyRemaining: '13' };
    await act(async () => {
      await router.navigate(PAGE);
    });
    await waitFor(() => expect(reads()).toBeGreaterThan(initial));
    const row = (await screen.findByText(ITEM.product.name)).closest('tr')!;
    await waitFor(() => expect(within(row).getByText('13')).toBeInTheDocument());
    const reopened = reads();
    act(() => onlineManager.setOnline(false));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(reads()).toBe(reopened);
    current = { ...ITEM, qtyRemaining: '14' };
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(within(row).getByText('14')).toBeInTheDocument());
    cleanup();
    const unmounted = reads();
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(reads()).toBe(unmounted);
  });
  it('shows itemless return diagnostics without implying acknowledgement repairs an employee charge', async () => {
    let acknowledged = false;
    const fetchMock = signedIn(ADMIN_ME, {
      ...ROUTES,
      'GET /api/v1/expiry/commerce-exceptions': () =>
        json({
          data: [
            {
              origin: 'POS_EXCEPTION',
              id: 71,
              operation: 'RETURN',
              documentId: '81',
              lineId: '1',
              originalSaleId: '80',
              originalLineId: '1',
              barcode: 'BTOEXP-999999999',
              productId: 10,
              warehouseId: 3,
              reason: 'EXPIRY_RETURN_SOURCE_MISSING',
              qtyBase: '1.000',
              occurredAt: '2026-11-24T02:00:00Z',
              createdAt: '2026-11-24T02:00:00Z',
              acknowledgedAt: acknowledged ? '2026-11-24T03:00:00Z' : null,
              acknowledgementNote: acknowledged ? 'Synthetic review note' : null,
              financialEffect: 'RETURN_REVERSAL_UNRESOLVED',
            },
          ],
          nextCursor: null,
        }),
      'POST /api/v1/expiry/commerce-exceptions/71/acknowledge': () => {
        acknowledged = true;
        return json({});
      },
    });
    renderApp(PAGE, fetchMock);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: mn.expiry.posExceptions.title }));
    expect(
      await screen.findByText(mn.expiry.posExceptions.RETURN_REVERSAL_UNRESOLVED),
    ).toBeInTheDocument();
    expect(screen.getByText(/BTOEXP-999999999/)).toBeInTheDocument();
    await user.type(
      screen.getByRole('textbox', { name: mn.expiry.posExceptions.note }),
      'Synthetic review note',
    );
    await user.click(screen.getByRole('button', { name: mn.expiry.posExceptions.acknowledge }));
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: mn.expiry.posExceptions.acknowledge }),
      ).not.toBeInTheDocument(),
    );
    expect(
      screen.getByText(mn.expiry.posExceptions.RETURN_REVERSAL_UNRESOLVED),
    ).toBeInTheDocument();
  });

  it('does not request financial exception diagnostics for a shelf worker', async () => {
    const fetchMock = signedIn(WORKER_ME, ROUTES);
    renderApp(PAGE, fetchMock);
    await screen.findByRole('link', { name: 'Туршилтын сүү' });
    expect(
      screen.queryByRole('button', { name: mn.expiry.posExceptions.title }),
    ).not.toBeInTheDocument();
    expect(calls(fetchMock, 'GET', '/api/v1/expiry/commerce-exceptions')).toHaveLength(0);
  });

  it('lists the records with the four counts, each count setting the view', async () => {
    const fetchMock = signedIn(ADMIN_ME, ROUTES);
    renderApp(PAGE, fetchMock);
    const user = userEvent.setup();
    const row = (await screen.findByRole('link', { name: 'Туршилтын сүү' })).closest(
      'tr',
    ) as HTMLElement;
    expect(within(row).getByText('10')).toBeInTheDocument();
    expect(within(row).getByText('2026-11-04')).toBeInTheDocument();
    expect(within(row).getByText('3 хоног өнгөрсөн')).toHaveClass('text-destructive');
    expect(within(row).getByText(mn.expiry.status.REVIEW)).toBeInTheDocument();
    expect(row).toHaveClass('bg-danger-soft/50');

    // The old page's four cards and its count line.
    expect(
      await screen.findByRole('button', { name: `${mn.expiry.tiles.active}: 321` }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: `${mn.expiry.tiles.soon}: 17` })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: `${mn.expiry.tiles.archived}: 88` }),
    ).toBeInTheDocument();
    expect(screen.getByText('321 бараа')).toBeInTheDocument();
    // The cards say what the page is about: the header keeps only the count.

    await user.click(screen.getByRole('button', { name: `${mn.expiry.tiles.expired}: 4` }));
    await waitFor(() =>
      expect(queryOf(calls(fetchMock, 'GET', '/api/v1/expiry/items').at(-1)!).get('view')).toBe(
        'EXPIRED',
      ),
    );
    expect(await screen.findByText('4 бараа')).toBeInTheDocument();
  });

  it('sends a filter click and the typed search to the server, and keeps them for the print', async () => {
    const fetchMock = signedIn(ADMIN_ME, ROUTES);
    const { router } = renderApp(PAGE, fetchMock);
    const user = userEvent.setup();
    const panel = within(
      await screen.findByRole('complementary', { name: mn.expiry.filters.label }),
    );
    await user.click(panel.getByRole('button', { name: mn.expiry.views.URGENT }));
    await user.click(await panel.findByRole('button', { name: 'Альфа ХХК' }));
    await waitFor(() => {
      const query = queryOf(calls(fetchMock, 'GET', '/api/v1/expiry/items').at(-1)!);
      expect(query.get('view')).toBe('URGENT');
      expect(query.get('supplierId')).toBe('5');
    });
    expect(router.state.location.search).toContain('view=URGENT');
    expect(router.state.location.search).toContain('supplier=5');

    const box = screen.getByRole('searchbox', { name: mn.common.search });
    await user.type(box, 'сүү');
    await waitFor(() =>
      expect(queryOf(calls(fetchMock, 'GET', '/api/v1/expiry/items').at(-1)!).get('q')).toBe('сүү'),
    );
    expect(box).toHaveValue('сүү');
    const print = screen.getByRole('link', { name: mn.expiry.print });
    expect(print).toHaveAttribute('target', '_blank');
    expect(print.getAttribute('href')).toContain('/inventory/expiry/print?');
    expect(print.getAttribute('href')).toContain('view=URGENT');
    expect(print.getAttribute('href')).toContain('supplier=5');
  });

  it('opens a row’s record in the panel, with its history as a timeline', async () => {
    const fetchMock = signedIn(ADMIN_ME, ROUTES);
    const { router } = renderApp(PAGE, fetchMock);
    const user = userEvent.setup();
    await user.click(await screen.findByText('2026-11-04'));
    const panel = within(await screen.findByRole('dialog'));
    expect(router.state.location.search).toBe('?item=1');
    expect(await panel.findByText(mn.expiry.history.created, { exact: false })).toBeInTheDocument();
    expect(panel.getByText('Альфа ХХК')).toBeInTheDocument();
    const before = await panel.findByText('10', { selector: 's' });
    expect(before).toBeInTheDocument();
    expect(panel.getByText('12', { selector: 'b' })).toBeInTheDocument();
  });

  it('shows where the units are, and reminds to move more when the hall ran out (ADR-0358 #3)', async () => {
    const places = {
      ...NO_PLACES,
      warehouseLeft: '6',
      hallLeft: '0',
      moved: '4',
      soldRetail: '4',
      movable: '6',
      hallEmpty: true,
      moves: [
        {
          id: 9,
          hallWarehouseId: 4,
          hallName: 'Заал',
          qty: '4',
          state: 'MOVED',
          movedQty: '4',
          orderId: 31,
          orderNumber: 'SO-31',
          transfers: [{ id: 41, number: 'TR-41' }],
          createdAt: '2026-11-02T02:00:00.000Z',
          createdByName: 'Болд',
        },
      ],
    };
    const fetchMock = signedIn(ADMIN_ME, {
      ...ROUTES,
      'GET /api/v1/expiry/items/1/places': () => json(places),
      'POST /api/v1/expiry/items/1/moves': () =>
        json({ ...places, waiting: '2', movable: '4', hallEmpty: false }),
    });
    renderApp(`${PAGE}?item=1`, fetchMock);
    const panel = within(await screen.findByRole('dialog'));
    expect(await panel.findByText(mn.expiry.moves.hallEmpty.title)).toBeInTheDocument();
    expect(panel.getByText(mn.expiry.moves.states.MOVED)).toBeInTheDocument();
    expect(panel.getByRole('link', { name: /SO-31/ })).toHaveAttribute('href', '/sales/orders/31');
    expect(panel.getByRole('link', { name: /TR-41/ })).toHaveAttribute(
      'href',
      '/inventory/transfers/41',
    );
    const user = userEvent.setup();
    const qty = panel.getByLabelText(/Заал руу шилжүүлэх тоо/);
    await user.type(qty, '7');
    expect(panel.getByRole('button', { name: mn.expiry.moves.submit })).toBeDisabled();
    await user.clear(qty);
    await user.type(qty, '2');
    await user.click(panel.getByRole('button', { name: mn.expiry.moves.submit }));
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/expiry/items/1/moves')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/expiry/items/1/moves')[0])).toEqual({
      qty: '2',
    });
    await waitFor(() => expect(panel.queryByText(mn.expiry.moves.hallEmpty.title)).toBeNull());
  });

  it('offers no move to someone without the right to manage records (ADR-0358 #3)', async () => {
    const fetchMock = signedIn(WORKER_ME, {
      ...ROUTES,
      'GET /api/v1/expiry/items/1/places': () => json({ ...NO_PLACES, movable: '5' }),
    });
    renderApp(`${PAGE}?item=1`, fetchMock);
    const panel = within(await screen.findByRole('dialog'));
    await panel.findByText(mn.expiry.moves.warehouseLeft);
    expect(panel.queryByRole('button', { name: mn.expiry.moves.submit })).toBeNull();
  });

  it('asks to check a record whose markdown sold every entered unit, and archives it on «Дууссан» (ADR-0358 #2)', async () => {
    const soldOut: Item = { ...ITEM, qtyRemaining: '0', soldOutCheck: true };
    const fetchMock = signedIn(ADMIN_ME, {
      ...ROUTES,
      'GET /api/v1/expiry/items': () => page([soldOut]),
      'GET /api/v1/expiry/items/1': () => json(soldOut),
      'PUT /api/v1/expiry/items/1/status': () => json({ ...soldOut, status: 'ARCHIVED' }),
    });
    renderApp(`${PAGE}?item=1`, fetchMock);
    const panel = within(await screen.findByRole('dialog'));
    expect(await panel.findByText(mn.expiry.soldOut.title)).toBeInTheDocument();
    await userEvent.click(panel.getByRole('button', { name: mn.expiry.soldOut.archive }));
    await waitFor(() =>
      expect(calls(fetchMock, 'PUT', '/api/v1/expiry/items/1/status')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/expiry/items/1/status')[0])).toEqual({
      status: 'ARCHIVED',
    });
  });

  it('lets a shelf worker answer the sold-out check only by correcting the quantity', async () => {
    const soldOut: Item = { ...ITEM, qtyRemaining: '0', soldOutCheck: true };
    const fetchMock = signedIn(WORKER_ME, {
      ...ROUTES,
      'GET /api/v1/expiry/items': () => page([soldOut]),
      'GET /api/v1/expiry/items/1': () => json(soldOut),
    });
    renderApp(`${PAGE}?item=1`, fetchMock);
    const panel = within(await screen.findByRole('dialog'));
    await panel.findByText(mn.expiry.soldOut.title);
    expect(panel.queryByRole('button', { name: mn.expiry.soldOut.archive })).toBeNull();
    await userEvent.click(panel.getByRole('button', { name: mn.expiry.soldOut.correct }));
    expect(panel.getByLabelText(FLOOR)).toHaveFocus();
  });

  it('empties the search box when the menu’s own link clears the address', async () => {
    const { router } = renderApp(`${PAGE}?q=сүү`, signedIn(ADMIN_ME, ROUTES));
    const box = await screen.findByRole('searchbox', { name: mn.common.search });
    expect(box).toHaveValue('сүү');
    await act(() => router.navigate(PAGE));
    await waitFor(() => expect(box).toHaveValue(''));
  });

  it('keeps a filter ticked in a view whose records lack it, so it can be lifted there', async () => {
    const fetchMock = signedIn(ADMIN_ME, {
      ...ROUTES,
      'GET /api/v1/expiry/filters': (request) =>
        json(
          queryOf(request).get('view') === 'ARCHIVED'
            ? { suppliers: [], warehouses: [], creators: [] }
            : FILTERS,
        ),
    });
    const { router } = renderApp(`${PAGE}?supplier=5`, fetchMock);
    const user = userEvent.setup();
    const panel = within(
      await screen.findByRole('complementary', { name: mn.expiry.filters.label }),
    );
    await panel.findByRole('button', { name: 'Альфа ХХК', pressed: true });
    await user.click(
      await screen.findByRole('button', { name: `${mn.expiry.tiles.archived}: 88` }),
    );

    // The view's own choices are in, and the supplier that is on is still named among them.
    expect((await panel.findAllByText(mn.expiry.filters.noOptions)).length).toBeGreaterThan(0);
    const chosen = panel.getByRole('button', { name: 'Альфа ХХК', pressed: true });
    expect(screen.getByRole('combobox', { name: mn.expiry.filters.supplier })).toHaveValue('5');
    await user.click(chosen);
    await waitFor(() => expect(router.state.location.search).toBe('?view=ARCHIVED'));
    await waitFor(() => expect(panel.queryByRole('button', { name: 'Альфа ХХК' })).toBeNull());
  });

  it('names a filter it never saw a name for by its number', async () => {
    const fetchMock = signedIn(ADMIN_ME, {
      ...ROUTES,
      'GET /api/v1/expiry/filters': () => json({ suppliers: [], warehouses: [], creators: [] }),
    });
    renderApp(`${PAGE}?view=ARCHIVED&supplier=9`, fetchMock);
    const panel = within(
      await screen.findByRole('complementary', { name: mn.expiry.filters.label }),
    );
    expect(
      await panel.findByRole('button', { name: 'Сонгосон (#9)', pressed: true }),
    ).toBeInTheDocument();
  });

  it('says a failed read failed, not that nothing is there', async () => {
    const fetchMock = signedIn(ADMIN_ME, {
      ...ROUTES,
      'GET /api/v1/expiry/items': () => problem('INTERNAL_ERROR', 500),
    });
    renderApp(PAGE, fetchMock);
    expect(await screen.findByRole('button', { name: mn.common.retry })).toBeInTheDocument();
    expect(screen.queryByText(mn.expiry.empty)).toBeNull();
  });

  it('counts nothing in a narrowed list until it has read one', async () => {
    let fail = true;
    const fetchMock = signedIn(ADMIN_ME, {
      ...ROUTES,
      'GET /api/v1/expiry/items': () =>
        fail ? problem('INTERNAL_ERROR', 500) : page([ITEM, SECOND]),
    });
    renderApp(`${PAGE}?q=сүү`, fetchMock);
    const retry = await screen.findByRole('button', { name: mn.common.retry });
    expect(screen.queryByText('0 бараа')).toBeNull();

    fail = false;
    await userEvent.setup().click(retry);
    expect(await screen.findByText('2 бараа')).toBeInTheDocument();
  });

  describe('the columns', () => {
    /**
     * The rem the table has beside the filter panel: the page's gutters (2rem each side), the panel
     * (16rem) and the gap (1rem) go out, and the scrollbars of the page and of the card (about 26px).
     */
    const room = (windowPx: number, rootPx: number) => (windowPx - 26) / rootPx - 4 - 16 - 1;
    const specs = (hidden: readonly ExpiryColumnKey[]): ColumnSpec[] => [
      ...EXPIRY_COLUMN_KEYS.filter((key) => !hidden.includes(key)).map(
        (key) => EXPIRY_COLUMN_SPECS[key],
      ),
      CHEVRON_COLUMN,
    ];
    const needs = (hidden: readonly ExpiryColumnKey[]) => columnLayout(specs(hidden)).minWidth;

    it('fit each screen’s default set beside the filter panel', () => {
      expect(needs(DEFAULT_HIDDEN_EXPIRY_COLUMNS)).toBeLessThanOrEqual(room(1366, 17));
      expect(needs(WIDE_DEFAULT_HIDDEN_EXPIRY_COLUMNS)).toBeLessThanOrEqual(room(1600, 18));
      expect(needs(FULL_DEFAULT_HIDDEN_EXPIRY_COLUMNS)).toBeLessThanOrEqual(room(1900, 19));
      // The reason the fullest set waits for 1900px.
      expect(needs(FULL_DEFAULT_HIDDEN_EXPIRY_COLUMNS)).toBeGreaterThan(room(1600, 18));
    });

    it('fit a till PC whole without the filter panel, and a tablet without the split and the status', () => {
      // No panel beside the list below 1280px: the gutters and the scrollbars alone go out.
      const alone = (windowPx: number) => (windowPx - 26) / 17 - 4;
      const shown = EXPIRY_COLUMN_KEYS.filter(
        (key) => !DEFAULT_HIDDEN_EXPIRY_COLUMNS.includes(key),
      );
      const compact = expiryColumnSpecs(shown, { compact: true, untouched: true });
      const tillPc = fitColumns(compact, alone(1024));
      expect(tillPc.fits).toBe(true);
      expect(tillPc.dropped).toEqual([]);
      const tablet = fitColumns(compact, alone(768));
      expect(tablet.fits).toBe(true);
      expect(tablet.kept.map((index) => compact[index]?.key)).toEqual([
        'product',
        'expiryDate',
        'daysLeft',
        'qtyRemaining',
        'chevron',
      ]);
      // A set the user chose is shown as chosen: nothing leaves it.
      const chosen = expiryColumnSpecs(shown, { compact: true, untouched: false });
      expect(fitColumns(chosen, alone(768)).dropped).toEqual([]);
    });

    it('keep a seven-character count whole, as its cell has no other way to read it', () => {
      // 1.5rem of a 5.5rem cell is padding; «123,456» takes about 3.65rem at 17px.
      for (const key of ['qtyFloor', 'qtyWarehouse', 'qtyTotal', 'qtyRemaining'] as const) {
        expect(EXPIRY_COLUMN_SPECS[key].width).toBeGreaterThanOrEqual(5.5);
      }
    });

    it('shows the supplier, the note and the author on a full screen', async () => {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query === FULL_SCREEN || query === '(min-width: 1600px)',
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }));
      renderApp(PAGE, signedIn(ADMIN_ME, ROUTES));
      const names = [
        mn.expiry.columns.supplier,
        mn.expiry.columns.note,
        mn.expiry.columns.createdBy,
      ];
      for (const name of names) {
        expect(await screen.findByRole('columnheader', { name })).toBeInTheDocument();
      }
      expect(screen.queryByRole('columnheader', { name: mn.expiry.columns.liability })).toBeNull();
      expect(screen.queryByRole('columnheader', { name: mn.expiry.columns.createdAt })).toBeNull();
    });
  });

  describe('creating', () => {
    it('posts with an Idempotency-Key, and a new key after «Хадгалаад шинэ»', async () => {
      const created: Item = { ...ITEM, id: 9, product: { ...ITEM.product, name: 'Кока кола' } };
      const fetchMock = signedIn(ADMIN_ME, {
        ...ROUTES,
        [`GET /api/v1/barcodes/${COLA_BOX.barcode.code}`]: () => json(COLA_BOX),
        'POST /api/v1/expiry/items': () => json(created, 201),
      });
      const { dialog } = await scannedDialog(fetchMock);
      const user = userEvent.setup();
      // A product's open records come first.
      expect(await dialog.findByText(mn.expiry.new.openTitle)).toBeInTheDocument();
      const open = await dialog.findByRole('link', { name: /2026-11-04/ });
      expect(open).toHaveAttribute('href', expect.stringContaining('item=1'));
      expect(open.getAttribute('href')).not.toContain('new=');
      expect(
        queryOf(calls(fetchMock, 'GET', '/api/v1/expiry/items').at(-1)!).get('productId'),
      ).toBe('10');

      await fillRecord(dialog, user);
      // The days as they are typed, against the server's today.
      expect(dialog.getByText('24 хоног үлдсэн')).toBeInTheDocument();
      await user.click(dialog.getByRole('button', { name: mn.common.saveAndNew }));

      await waitFor(() => expect(calls(fetchMock, 'POST', '/api/v1/expiry/items')).toHaveLength(1));
      const [post] = calls(fetchMock, 'POST', '/api/v1/expiry/items');
      const key = post!.headers.get('Idempotency-Key');
      expect(key).toMatch(UUID);
      expect(await bodyOf(post)).toEqual({
        productId: COLA_BOX.product.id,
        expiryDate: '2026-12-01',
        qtyFloor: '6',
        qtyWarehouse: '0',
      });

      // The dialog stays for the next product on the shelf, emptied, and says what was added.
      expect(await dialog.findByText('Кока кола бүртгэгдлээ')).toBeInTheDocument();
      expect(dialog.getByLabelText(mn.expiry.columns.qtyFloor)).toHaveValue('');
      await waitFor(() => expect(dialog.getByLabelText(mn.scan.label)).toHaveFocus());
      await wedgeScan(COLA_BOX.barcode.code);
      await dialog.findByText(COLA_BOX.product.name);
      await fillRecord(dialog, user);
      await user.click(dialog.getByRole('button', { name: mn.common.save }));
      await waitFor(() => expect(calls(fetchMock, 'POST', '/api/v1/expiry/items')).toHaveLength(2));
      expect(
        calls(fetchMock, 'POST', '/api/v1/expiry/items')[1]!.headers.get('Idempotency-Key'),
      ).not.toBe(key);
    });

    it('offers to add anyway after a repeat, posting allowDuplicate under the same key', async () => {
      let posted = 0;
      const fetchMock = signedIn(ADMIN_ME, {
        ...ROUTES,
        [`GET /api/v1/barcodes/${COLA_BOX.barcode.code}`]: () => json(COLA_BOX),
        'POST /api/v1/expiry/items': () => {
          posted += 1;
          return posted === 1
            ? problem('EXPIRY_ITEM_EXISTS', 409, { itemId: 1 })
            : json({ ...ITEM, id: 9 }, 201);
        },
      });
      const { dialog, router } = await scannedDialog(fetchMock);
      const user = userEvent.setup();
      await fillRecord(dialog, user);
      await user.click(dialog.getByRole('button', { name: mn.common.save }));
      await user.click(await dialog.findByRole('button', { name: mn.expiry.new.addAnyway }));

      await waitFor(() => expect(calls(fetchMock, 'POST', '/api/v1/expiry/items')).toHaveLength(2));
      const [first, second] = calls(fetchMock, 'POST', '/api/v1/expiry/items');
      expect(first!.headers.get('Idempotency-Key')).toBe(second!.headers.get('Idempotency-Key'));
      expect(await bodyOf(first)).not.toHaveProperty('allowDuplicate');
      expect(await bodyOf(second)).toMatchObject({ allowDuplicate: true, qtyFloor: '6' });
      // «Хадгалах» was pressed, so the dialog closes once it is in.
      await waitFor(() => expect(router.state.location.search).toBe(''));
    });

    it('offers to open that record after a repeat, adding nothing', async () => {
      const fetchMock = signedIn(ADMIN_ME, {
        ...ROUTES,
        [`GET /api/v1/barcodes/${COLA_BOX.barcode.code}`]: () => json(COLA_BOX),
        'POST /api/v1/expiry/items': () => problem('EXPIRY_ITEM_EXISTS', 409, { itemId: 1 }),
      });
      const { dialog, router } = await scannedDialog(fetchMock);
      const user = userEvent.setup();
      await fillRecord(dialog, user);
      await user.click(dialog.getByRole('button', { name: mn.common.save }));
      await user.click(await dialog.findByRole('button', { name: mn.expiry.new.openRecord }));
      // What is typed goes with the dialog, so it asks like the dialog's other exits.
      expect(await screen.findByText(mn.common.discard.title)).toBeInTheDocument();
      expect(router.state.location.search).toBe('?new=1');
      await user.click(screen.getByRole('button', { name: mn.common.discard.confirm }));

      await waitFor(() => expect(router.state.location.search).toBe('?item=1'));
      const panel = within(await screen.findByRole('dialog'));
      expect(await panel.findByRole('heading', { name: 'Туршилтын сүү' })).toBeInTheDocument();
      expect(calls(fetchMock, 'POST', '/api/v1/expiry/items')).toHaveLength(1);
    });

    it('asks before a listed record’s link leaves what is typed, and not before', async () => {
      const fetchMock = signedIn(ADMIN_ME, { ...ROUTES, ...SCANS });
      const { dialog, router } = await scannedDialog(fetchMock);
      const user = userEvent.setup();
      await fillRecord(dialog, user);
      await user.click(await dialog.findByRole('link', { name: /2026-11-04/ }));
      expect(await screen.findByText(mn.common.discard.title)).toBeInTheDocument();
      expect(router.state.location.search).toBe('?new=1');
      await user.click(screen.getByRole('button', { name: mn.common.discard.keep }));
      expect(dialog.getByLabelText(FLOOR)).toHaveValue('6');
      expect(router.state.location.search).toBe('?new=1');
      await user.click(dialog.getByRole('link', { name: /2026-11-04/ }));
      await user.click(await screen.findByRole('button', { name: mn.common.discard.confirm }));
      await waitFor(() => expect(router.state.location.search).toBe('?item=1'));

      cleanup();
      const quiet = await scannedDialog(signedIn(ADMIN_ME, { ...ROUTES, ...SCANS }));
      await user.click(await quiet.dialog.findByRole('link', { name: /2026-11-04/ }));
      await waitFor(() => expect(quiet.router.state.location.search).toBe('?item=1'));
      expect(screen.queryByText(mn.common.discard.title)).toBeNull();
    });

    describe('leaving with something typed', () => {
      /** How many times the question came up so far, however briefly. */
      let asked = 0;
      let watcher: MutationObserver;
      beforeEach(() => {
        asked = 0;
        let showing = false;
        watcher = new MutationObserver(() => {
          const now = document.body.textContent.includes(mn.common.discard.title);
          if (now && !showing) asked += 1;
          showing = now;
        });
        watcher.observe(document.body, { childList: true, subtree: true });
      });
      afterEach(() => watcher.disconnect());

      /** Opened by the page's own button, so closing it steps back: `scannedDialog` drops `?new=1`. */
      async function pushedDialog(fetchMock: ReturnType<typeof signedIn>) {
        const rendered = renderApp(PAGE, fetchMock);
        const create = await screen.findByRole('button', { name: mn.expiry.create });
        await userEvent.setup().click(create);
        const dialog = within(await screen.findByRole('dialog'));
        await waitFor(() => expect(dialog.getByLabelText(mn.scan.label)).toHaveFocus());
        await wedgeScan(COLA_BOX.barcode.code);
        await dialog.findByText(COLA_BOX.product.name);
        return { dialog, ...rendered };
      }
      const OPEN_WAYS = [
        ['the page’s button', pushedDialog],
        ['a link', scannedDialog],
      ] as const;
      const closed = async (router: ReturnType<typeof renderApp>['router']) => {
        await waitFor(() => expect(router.state.location.search).toBe(''));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      };

      it('asks before Back and stays when told to, then before another page and a reload', async () => {
        const { dialog, router } = await pushedDialog(signedIn(ADMIN_ME, { ...ROUTES, ...SCANS }));
        const user = userEvent.setup();
        expect(browserAsks()).toBe(false);
        await fillRecord(dialog, user);
        expect(browserAsks()).toBe(true);

        await act(() => router.navigate(-1));
        const back = within(await leaveQuestion());
        expect(router.state.location.search).toBe('?new=1');
        await user.click(back.getByRole('button', { name: mn.common.cancel }));
        await waitFor(() =>
          expect(screen.queryByRole('dialog', { name: mn.common.discard.title })).toBeNull(),
        );
        expect(router.state.location.search).toBe('?new=1');
        expect(dialog.getByText(COLA_BOX.product.name)).toBeInTheDocument();
        expect(dialog.getByLabelText(mn.expiry.columns.expiryDate)).toHaveValue('2026-12-01');
        expect(dialog.getByLabelText(FLOOR)).toHaveValue('6');
        expect(browserAsks()).toBe(true);

        // The palette and any other link go to another page.
        await act(() => router.navigate('/'));
        const away = within(await leaveQuestion());
        expect(router.state.location.pathname).toBe(PAGE);
        await user.click(away.getByRole('button', { name: mn.common.discard.confirm }));
        await waitFor(() => expect(router.state.location.pathname).toBe('/'));
        expect(browserAsks()).toBe(false);
        expect(asked).toBe(2);
      });

      it('goes back when told to, with the dialog gone', async () => {
        const { dialog, router } = await pushedDialog(signedIn(ADMIN_ME, { ...ROUTES, ...SCANS }));
        const user = userEvent.setup();
        await fillRecord(dialog, user);
        await act(() => router.navigate(-1));
        await user.click(
          within(await leaveQuestion()).getByRole('button', { name: mn.common.discard.confirm }),
        );
        await closed(router);
        expect(browserAsks()).toBe(false);
        expect(asked).toBe(1);
      });

      it('lets Back close at once with only a product chosen, as nothing is typed', async () => {
        const { router } = await pushedDialog(signedIn(ADMIN_ME, { ...ROUTES, ...SCANS }));
        expect(browserAsks()).toBe(false);
        await act(() => router.navigate(-1));
        await closed(router);
        expect(asked).toBe(0);
      });

      it.each(OPEN_WAYS)('closes without asking once saved, opened by %s', async (_way, open) => {
        const fetchMock = signedIn(ADMIN_ME, {
          ...ROUTES,
          ...SCANS,
          'POST /api/v1/expiry/items': () => json({ ...ITEM, id: 9 }, 201),
        });
        const { dialog, router } = await open(fetchMock);
        const user = userEvent.setup();
        await fillRecord(dialog, user);
        await user.click(dialog.getByRole('button', { name: mn.common.save }));
        await closed(router);
        expect(calls(fetchMock, 'POST', '/api/v1/expiry/items')).toHaveLength(1);
        expect(browserAsks()).toBe(false);
        expect(asked).toBe(0);
      });

      it('asks nothing after «Хадгалаад шинэ», and Back then closes at once', async () => {
        const created: Item = { ...ITEM, id: 9, product: { ...ITEM.product, name: 'Кока кола' } };
        const fetchMock = signedIn(ADMIN_ME, {
          ...ROUTES,
          ...SCANS,
          'POST /api/v1/expiry/items': () => json(created, 201),
        });
        const { dialog, router } = await pushedDialog(fetchMock);
        const user = userEvent.setup();
        await fillRecord(dialog, user);
        await user.click(dialog.getByRole('button', { name: mn.common.saveAndNew }));
        expect(await dialog.findByText('Кока кола бүртгэгдлээ')).toBeInTheDocument();
        expect(router.state.location.search).toBe('?new=1');
        await waitFor(() => expect(browserAsks()).toBe(false));

        await act(() => router.navigate(-1));
        await closed(router);
        expect(asked).toBe(0);
      });

      it.each([
        ['«Болих»', 'the page’s button', pushedDialog],
        ['«Болих»', 'a link', scannedDialog],
        ['✕', 'a link', scannedDialog],
        ['Esc', 'the page’s button', pushedDialog],
      ] as const)('asks once only before %s closes it, opened by %s', async (exit, _way, open) => {
        const { dialog, router } = await open(signedIn(ADMIN_ME, { ...ROUTES, ...SCANS }));
        const user = userEvent.setup();
        await fillRecord(dialog, user);
        if (exit === 'Esc') await user.keyboard('{Escape}');
        else {
          const name = exit === '✕' ? mn.common.close : mn.common.cancel;
          await user.click(dialog.getByRole('button', { name }));
        }
        const question = within(await leaveQuestion());
        expect(router.state.location.search).toBe('?new=1');
        await user.click(question.getByRole('button', { name: mn.common.discard.confirm }));
        await closed(router);
        expect(browserAsks()).toBe(false);
        expect(asked).toBe(1);
      });

      it('asks once only before a listed record’s link, and that record opens', async () => {
        const { dialog, router } = await pushedDialog(signedIn(ADMIN_ME, { ...ROUTES, ...SCANS }));
        const user = userEvent.setup();
        await fillRecord(dialog, user);
        await user.click(await dialog.findByRole('link', { name: /2026-11-04/ }));
        await user.click(
          within(await leaveQuestion()).getByRole('button', { name: mn.common.discard.confirm }),
        );
        await waitFor(() => expect(router.state.location.search).toBe('?item=1'));
        const panel = within(await screen.findByRole('dialog'));
        expect(await panel.findByRole('heading', { name: 'Туршилтын сүү' })).toBeInTheDocument();
        expect(browserAsks()).toBe(false);
        expect(asked).toBe(1);
      });
    });

    describe('a scan with something typed', () => {
      /** Product A with its date and count typed, the cursor in the count, then product B's scan. */
      async function heldScan(fetchMock: ReturnType<typeof signedIn>) {
        const { dialog, router } = await scannedDialog(fetchMock);
        const user = userEvent.setup();
        await fillRecord(dialog, user);
        await afterTyping();
        await wedgeScan(OTHER.barcode.code);
        const question = within(
          await screen.findByRole('dialog', {
            name: mn.expiry.new.heldTitle.replace('{{name}}', COLA_BOX.product.name),
          }),
        );
        expect(
          question.getByText(mn.expiry.new.heldDescription.replace('{{name}}', OTHER.product.name)),
        ).toBeInTheDocument();
        // The scan is held: nothing is saved, and the count did not take the barcode.
        expect(calls(fetchMock, 'POST', '/api/v1/expiry/items')).toHaveLength(0);
        expect(dialog.getByLabelText(FLOOR)).toHaveValue('6');
        return { dialog, question, router, user };
      }

      it('saves this product first when told to, then goes on to the scanned one', async () => {
        const created: Item = { ...ITEM, id: 9, product: { ...ITEM.product, name: 'Кока кола' } };
        const fetchMock = signedIn(ADMIN_ME, {
          ...ROUTES,
          ...SCANS,
          'POST /api/v1/expiry/items': () => json(created, 201),
        });
        const { dialog, question, user } = await heldScan(fetchMock);
        await user.click(question.getByRole('button', { name: mn.expiry.new.heldSave }));

        await waitFor(() =>
          expect(calls(fetchMock, 'POST', '/api/v1/expiry/items')).toHaveLength(1),
        );
        const [first] = calls(fetchMock, 'POST', '/api/v1/expiry/items');
        expect(await bodyOf(first)).toEqual({
          productId: COLA_BOX.product.id,
          expiryDate: '2026-12-01',
          qtyFloor: '6',
          qtyWarehouse: '0',
        });
        expect(await dialog.findByText('Кока кола бүртгэгдлээ')).toBeInTheDocument();
        expect(await dialog.findByText(OTHER.product.name)).toBeInTheDocument();
        // Nothing of the first product comes along, and the date is what comes next.
        const date = dialog.getByLabelText(mn.expiry.columns.expiryDate);
        expect(date).toHaveValue('');
        expect(dialog.getByLabelText(FLOOR)).toHaveValue('');
        await waitFor(() => expect(date).toHaveFocus());

        await fillRecord(dialog, user);
        await user.click(dialog.getByRole('button', { name: mn.common.save }));
        await waitFor(() =>
          expect(calls(fetchMock, 'POST', '/api/v1/expiry/items')).toHaveLength(2),
        );
        const second = calls(fetchMock, 'POST', '/api/v1/expiry/items')[1];
        expect(await bodyOf(second)).toMatchObject({ productId: OTHER.product.id });
        expect(second!.headers.get('Idempotency-Key')).not.toBe(
          first!.headers.get('Idempotency-Key'),
        );
      });

      it('opens on «Болих», so the tail of another scan cannot save', async () => {
        const fetchMock = signedIn(ADMIN_ME, {
          ...ROUTES,
          ...SCANS,
          'POST /api/v1/expiry/items': () => json({ ...ITEM, id: 9 }, 201),
        });
        const { dialog, question, user } = await heldScan(fetchMock);
        const cancel = question.getByRole('button', { name: mn.common.cancel });
        await waitFor(() => expect(cancel).toHaveFocus());
        expect(question.getByRole('button', { name: mn.expiry.new.heldSave })).not.toHaveFocus();

        // The last keys of a read cut short by the question, too few to read as a scan.
        await user.keyboard('12{Enter}');
        await waitFor(() =>
          expect(
            screen.queryByRole('dialog', {
              name: mn.expiry.new.heldTitle.replace('{{name}}', COLA_BOX.product.name),
            }),
          ).toBeNull(),
        );
        expect(calls(fetchMock, 'POST', '/api/v1/expiry/items')).toHaveLength(0);
        expect(dialog.getByText(COLA_BOX.product.name)).toBeInTheDocument();
        expect(dialog.getByLabelText(FLOOR)).toHaveValue('6');
      });

      it('stays on this product when its save is refused, its scan given up', async () => {
        const fetchMock = signedIn(ADMIN_ME, {
          ...ROUTES,
          ...SCANS,
          'POST /api/v1/expiry/items': () => problem('INTERNAL_ERROR', 500),
        });
        const { dialog, question, user } = await heldScan(fetchMock);
        await user.click(question.getByRole('button', { name: mn.expiry.new.heldSave }));
        expect(await dialog.findByText(mn.errors.INTERNAL_ERROR)).toBeInTheDocument();
        const floor = dialog.getByLabelText(FLOOR);
        expect(floor).toHaveValue('6');
        expect(dialog.queryByText(OTHER.product.name)).toBeNull();
        // The cursor is back in the field it left, so the keyboard still works.
        await waitFor(() => expect(floor).toHaveFocus());
      });

      it('still goes on to the scanned one after a repeat is added anyway', async () => {
        let posted = 0;
        const fetchMock = signedIn(ADMIN_ME, {
          ...ROUTES,
          ...SCANS,
          'POST /api/v1/expiry/items': () => {
            posted += 1;
            return posted === 1
              ? problem('EXPIRY_ITEM_EXISTS', 409, { itemId: 1 })
              : json({ ...ITEM, id: 9 }, 201);
          },
        });
        const { dialog, question, user } = await heldScan(fetchMock);
        await user.click(question.getByRole('button', { name: mn.expiry.new.heldSave }));
        await user.click(await dialog.findByRole('button', { name: mn.expiry.new.addAnyway }));
        expect(await dialog.findByText(OTHER.product.name)).toBeInTheDocument();
        expect(dialog.getByLabelText(FLOOR)).toHaveValue('');
        expect(posted).toBe(2);
      });

      it('keeps this product and shows why when what is typed cannot be saved', async () => {
        const fetchMock = signedIn(ADMIN_ME, { ...ROUTES, ...SCANS });
        const { dialog } = await scannedDialog(fetchMock);
        const user = userEvent.setup();
        await user.type(dialog.getByLabelText(FLOOR), '6');
        await afterTyping();
        await wedgeScan(OTHER.barcode.code);
        await user.click(await screen.findByRole('button', { name: mn.expiry.new.heldSave }));

        expect(await dialog.findByText(mn.validation.date)).toBeInTheDocument();
        expect(dialog.getByText(COLA_BOX.product.name)).toBeInTheDocument();
        expect(dialog.queryByText(OTHER.product.name)).toBeNull();
        expect(dialog.getByLabelText(FLOOR)).toHaveValue('6');
        expect(calls(fetchMock, 'POST', '/api/v1/expiry/items')).toHaveLength(0);
        // The cursor goes to what must be fixed.
        await waitFor(() =>
          expect(dialog.getByLabelText(mn.expiry.columns.expiryDate)).toHaveFocus(),
        );
      });

      it('drops what is typed when told to, saving nothing', async () => {
        const fetchMock = signedIn(ADMIN_ME, { ...ROUTES, ...SCANS });
        const { dialog, question, user } = await heldScan(fetchMock);
        await user.click(question.getByRole('button', { name: mn.expiry.new.heldDrop }));

        expect(await dialog.findByText(OTHER.product.name)).toBeInTheDocument();
        const date = dialog.getByLabelText(mn.expiry.columns.expiryDate);
        expect(date).toHaveValue('');
        expect(dialog.getByLabelText(FLOOR)).toHaveValue('');
        await waitFor(() => expect(date).toHaveFocus());
        expect(calls(fetchMock, 'POST', '/api/v1/expiry/items')).toHaveLength(0);
      });

      it('stays on this product with what is typed when the question is cancelled', async () => {
        const fetchMock = signedIn(ADMIN_ME, { ...ROUTES, ...SCANS });
        const { dialog, question, user } = await heldScan(fetchMock);
        await user.click(question.getByRole('button', { name: mn.common.cancel }));

        await waitFor(() => expect(screen.queryByText(/хадгалагдаагүй/)).toBeNull());
        expect(dialog.getByText(COLA_BOX.product.name)).toBeInTheDocument();
        expect(dialog.queryByText(OTHER.product.name)).toBeNull();
        expect(dialog.getByLabelText(mn.expiry.columns.expiryDate)).toHaveValue('2026-12-01');
        const floor = dialog.getByLabelText(FLOOR);
        expect(floor).toHaveValue('6');
        await waitFor(() => expect(floor).toHaveFocus());
        expect(calls(fetchMock, 'POST', '/api/v1/expiry/items')).toHaveLength(0);
      });
    });

    it('moves on at once with nothing typed, and a re-scan of a product changes no value', async () => {
      const fetchMock = signedIn(ADMIN_ME, { ...ROUTES, ...SCANS });
      const { dialog } = await scannedDialog(fetchMock);
      const user = userEvent.setup();
      // The cursor is in the date box now, where the next scan lands.
      const date = dialog.getByLabelText(mn.expiry.columns.expiryDate);
      await waitFor(() => expect(date).toHaveFocus());
      await wedgeScan(OTHER.barcode.code);
      expect(await dialog.findByText(OTHER.product.name)).toBeInTheDocument();
      expect(dialog.queryByText(COLA_BOX.product.name)).toBeNull();
      expect(date).toHaveValue('');
      expect(dialog.queryByText(mn.validation.date)).toBeNull();
      expect(calls(fetchMock, 'POST', '/api/v1/expiry/items')).toHaveLength(0);

      await user.type(dialog.getByLabelText(FLOOR), '4');
      await afterTyping();
      await wedgeScan(OTHER.barcode.code);
      await waitFor(() =>
        expect(calls(fetchMock, 'GET', `/api/v1/barcodes/${OTHER.barcode.code}`)).toHaveLength(2),
      );
      expect(dialog.getByLabelText(FLOOR)).toHaveValue('4');
      expect(screen.queryByText(/хадгалагдаагүй/)).toBeNull();
    });

    it('takes a scan in the date box or the note for the next product, never for text', async () => {
      const fetchMock = signedIn(ADMIN_ME, { ...ROUTES, ...SCANS });
      const { dialog } = await scannedDialog(fetchMock);
      const user = userEvent.setup();
      await fillRecord(dialog, user);
      const question = () =>
        screen.findByRole('dialog', {
          name: mn.expiry.new.heldTitle.replace('{{name}}', COLA_BOX.product.name),
        });

      // The date and the count are typed, the cursor back in the date box: the Enter saves nothing.
      const date = dialog.getByLabelText(mn.expiry.columns.expiryDate);
      await user.click(date);
      await afterTyping();
      await wedgeScan(OTHER.barcode.code);
      await user.click(within(await question()).getByRole('button', { name: mn.common.cancel }));
      await waitFor(() => expect(date).toHaveValue('2026-12-01'));
      expect(calls(fetchMock, 'POST', '/api/v1/expiry/items')).toHaveLength(0);

      const note = dialog.getByLabelText(mn.expiry.new.note);
      await user.type(note, 'Партиас');
      await afterTyping();
      await wedgeScan(OTHER.barcode.code);
      await question();
      expect(note).toHaveValue('Партиас');
      expect(calls(fetchMock, 'POST', '/api/v1/expiry/items')).toHaveLength(0);
    });

    it('says when a box was scanned, and which unit the counts are in', async () => {
      const fetchMock = signedIn(ADMIN_ME, { ...ROUTES, ...SCANS });
      const { dialog } = await scannedDialog(fetchMock);
      // Before a product is chosen no unit is known; COLA_BOX is one box of 24 pieces.
      expect(dialog.getByText('1 хайрцаг = 24 ш')).toBeInTheDocument();
      expect(dialog.getByLabelText(FLOOR)).toBeInTheDocument();
      expect(dialog.getByLabelText(WAREHOUSE)).toBeInTheDocument();

      await wedgeScan(OTHER.barcode.code);
      expect(await dialog.findByText(OTHER.product.name)).toBeInTheDocument();
      expect(dialog.queryByText(/хайрцаг/)).toBeNull();
    });

    it('says an earlier save landed when its key comes back refused, and adds only when told', async () => {
      // The first save went in although its answer never came, and the person changed the date.
      let posted = 0;
      const fetchMock = signedIn(ADMIN_ME, {
        ...ROUTES,
        ...SCANS,
        'POST /api/v1/expiry/items': () => {
          posted += 1;
          if (posted <= 2) return problem('IDEMPOTENCY_KEY_REUSED', 409);
          if (posted === 3) return problem('EXPIRY_ITEM_EXISTS', 409, { itemId: 1 });
          return json({ ...ITEM, id: 9 }, 201);
        },
      });
      const { dialog, router } = await scannedDialog(fetchMock);
      const user = userEvent.setup();
      await dialog.findByRole('link', { name: /2026-11-04/ });
      await fillRecord(dialog, user);
      const openReads = () =>
        calls(fetchMock, 'GET', '/api/v1/expiry/items').filter((read) =>
          queryOf(read).has('productId'),
        ).length;
      const readsBefore = openReads();
      const save = dialog.getByRole('button', { name: mn.common.save });
      const posts = () => calls(fetchMock, 'POST', '/api/v1/expiry/items');
      const keyOf = (index: number) => posts()[index]!.headers.get('Idempotency-Key');
      await user.click(save);

      // Nothing is posted again by itself: the product's list is read again and the person is told.
      expect(await dialog.findByText(mn.expiry.new.landed)).toBeInTheDocument();
      await waitFor(() => expect(openReads()).toBeGreaterThan(readsBefore));
      expect(dialog.queryByText(mn.errors.IDEMPOTENCY_KEY_REUSED)).toBeNull();
      expect(posted).toBe(1);
      expect(router.state.location.search).toBe('?new=1');
      expect(dialog.getByLabelText(FLOOR)).toHaveValue('6');

      // Saving again is the same save, not a second record.
      await user.click(save);
      await waitFor(() => expect(posted).toBe(2));
      expect(keyOf(1)).toBe(keyOf(0));

      // Only the choice draws a new key; the server may then tell of the record it holds.
      await waitFor(() => expect(dialog.getByText(mn.expiry.new.landed)).toBeInTheDocument());
      await user.click(dialog.getByRole('button', { name: mn.expiry.new.addAnyway }));
      await waitFor(() => expect(posted).toBe(3));
      expect(keyOf(2)).toMatch(UUID);
      expect(keyOf(2)).not.toBe(keyOf(0));
      expect(await bodyOf(posts()[2])).toEqual(await bodyOf(posts()[0]));
      expect(dialog.queryByText(mn.expiry.new.landed)).toBeNull();

      await user.click(await dialog.findByRole('button', { name: mn.expiry.new.addAnyway }));
      await waitFor(() => expect(posted).toBe(4));
      expect(keyOf(3)).toBe(keyOf(2));
      await waitFor(() => expect(router.state.location.search).toBe(''));
    });

    it('takes a short date still in the box along when a scan lands there', async () => {
      const fetchMock = signedIn(ADMIN_ME, {
        ...ROUTES,
        ...SCANS,
        'POST /api/v1/expiry/items': () => json({ ...ITEM, id: 9 }, 201),
      });
      const { dialog } = await scannedDialog(fetchMock);
      const user = userEvent.setup();
      // Only the date is typed, in the short form that goes out on leaving the box.
      const date = dialog.getByLabelText(mn.expiry.columns.expiryDate);
      await user.type(date, '2026.12.1');
      await afterTyping();
      await wedgeScan(OTHER.barcode.code);

      // That date is something typed, so the scan asks; and it is still there afterwards.
      const question = within(
        await screen.findByRole('dialog', {
          name: mn.expiry.new.heldTitle.replace('{{name}}', COLA_BOX.product.name),
        }),
      );
      expect(date).toHaveValue('2026-12-01');
      await user.click(question.getByRole('button', { name: mn.common.cancel }));
      await waitFor(() => expect(screen.queryByText(/хадгалагдаагүй/)).toBeNull());
      expect(date).toHaveValue('2026-12-01');

      await user.type(dialog.getByLabelText(FLOOR), '6');
      await user.click(dialog.getByRole('button', { name: mn.common.save }));
      await waitFor(() => expect(calls(fetchMock, 'POST', '/api/v1/expiry/items')).toHaveLength(1));
      expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/expiry/items')[0])).toMatchObject({
        expiryDate: '2026-12-01',
        qtyFloor: '6',
      });
    });

    it('leaves no false error under a count a scan landed in', async () => {
      const fetchMock = signedIn(ADMIN_ME, { ...ROUTES, ...SCANS });
      const { dialog } = await scannedDialog(fetchMock);
      const user = userEvent.setup();
      // A refused save: from now on every change is checked, a burst's digits too.
      await user.click(dialog.getByRole('button', { name: mn.common.save }));
      await dialog.findByText(mn.validation.date);
      await fillRecord(dialog, user);
      await afterTyping();
      await wedgeScan(COLA_BOX.barcode.code);

      await waitFor(() =>
        expect(calls(fetchMock, 'GET', `/api/v1/barcodes/${COLA_BOX.barcode.code}`)).toHaveLength(
          2,
        ),
      );
      expect(dialog.getByLabelText(FLOOR)).toHaveValue('6');
      await waitFor(() => expect(dialog.queryByText(mn.validation.expiryQty)).toBeNull());
    });

    it('closes the calendar’s days outside the shared range', async () => {
      const fetchMock = signedIn(ADMIN_ME, { ...ROUTES, ...SCANS });
      const { dialog } = await scannedDialog(fetchMock);
      const user = userEvent.setup();
      await screen.findByText('321 бараа');
      await user.type(dialog.getByLabelText(mn.expiry.columns.expiryDate), '2041-11-20');
      await user.click(dialog.getByRole('button', { name: mn.common.calendar.open }));
      expect(await screen.findByRole('gridcell', { name: '2041 оны 11-р сарын 7' })).toBeEnabled();
      expect(screen.getByRole('gridcell', { name: '2041 оны 11-р сарын 8' })).toBeDisabled();
    });

    it('finds an inactive product by search and marks it', async () => {
      const inactive = { ...OTHER.product, status: 'INACTIVE' as const };
      const fetchMock = signedIn(ADMIN_ME, {
        ...ROUTES,
        'GET /api/v1/products': () => list([inactive]),
      });
      renderApp(`${PAGE}?new=1`, fetchMock);
      const user = userEvent.setup();
      const dialog = within(await screen.findByRole('dialog'));
      await user.type(dialog.getByLabelText(mn.expiry.new.product), 'ус');
      const hit = await screen.findByRole('button', {
        name: `${mn.expiry.new.pick}: ${inactive.name}`,
      });
      expect(within(hit).getByText(mn.catalog.products.status.INACTIVE)).toBeInTheDocument();
      expect(queryOf(calls(fetchMock, 'GET', '/api/v1/products').at(-1)!).has('status')).toBe(
        false,
      );
      await user.click(hit);
      expect(await dialog.findByText(inactive.name)).toBeInTheDocument();
    });

    it('says a failed read of the product’s open records failed, not that it has none', async () => {
      const fetchMock = signedIn(ADMIN_ME, {
        ...ROUTES,
        ...SCANS,
        'GET /api/v1/expiry/items': (request) =>
          queryOf(request).has('productId') ? problem('INTERNAL_ERROR', 500) : page([]),
      });
      const { dialog } = await scannedDialog(fetchMock);
      expect(await dialog.findByRole('button', { name: mn.common.retry })).toBeInTheDocument();
      expect(dialog.queryByText(mn.expiry.new.noOpen)).toBeNull();
    });
  });

  describe('correcting', () => {
    it('sends the version and only what changed; a refused save keeps what was typed', async () => {
      // Someone else counts the warehouse (version 2) while this person types the floor.
      const newer: Item = { ...ITEM, qtyWarehouse: '5', qtyTotal: '17', editVersion: 2 };
      let current = ITEM;
      let patches = 0;
      const fetchMock = signedIn(ADMIN_ME, {
        ...ROUTES,
        'GET /api/v1/expiry/items/1': () => json(current),
        'PATCH /api/v1/expiry/items/1': () => {
          patches += 1;
          if (patches === 1) {
            current = newer;
            return problem('EXPIRY_ITEM_CHANGED', 409, { currentVersion: 2 });
          }
          return json({ ...newer, qtyFloor: '20', qtyTotal: '25', editVersion: 3 });
        },
      });
      renderApp(`${PAGE}?item=1`, fetchMock);
      const user = userEvent.setup();
      const panel = within(await screen.findByRole('dialog'));
      const floor = await panel.findByLabelText(FLOOR);
      const warehouse = panel.getByLabelText(WAREHOUSE);
      const save = panel.getByRole('button', { name: mn.common.save });
      expect(save).toBeDisabled();

      await user.clear(floor);
      await user.type(floor, '20');
      await user.click(save);

      expect(await panel.findByText(mn.errors.EXPIRY_ITEM_CHANGED)).toBeInTheDocument();
      const first = calls(fetchMock, 'PATCH', '/api/v1/expiry/items/1')[0];
      expect(await bodyOf(first)).toEqual({ expectedVersion: 1, qtyFloor: '20' });
      // Reloaded: what was typed stays, the field left alone takes what now stands.
      await waitFor(() => expect(warehouse).toHaveValue('5'));
      expect(floor).toHaveValue('20');
      expect(panel.getByText('Одоогийн утга: 12')).toBeInTheDocument();

      await user.click(save);
      await waitFor(() => expect(patches).toBe(2));
      const second = calls(fetchMock, 'PATCH', '/api/v1/expiry/items/1')[1];
      expect(await bodyOf(second)).toEqual({ expectedVersion: 2, qtyFloor: '20' });
      await waitFor(() => expect(panel.queryByText(mn.errors.EXPIRY_ITEM_CHANGED)).toBeNull());
    });

    it('stays on the version it read while something is typed, so a save cannot overwrite', async () => {
      let current = ITEM;
      const fetchMock = signedIn(ADMIN_ME, {
        ...ROUTES,
        'GET /api/v1/expiry/items/1': () => json(current),
        'PATCH /api/v1/expiry/items/1': () =>
          problem('EXPIRY_ITEM_CHANGED', 409, { currentVersion: 2 }),
      });
      renderApp(`${PAGE}?item=1`, fetchMock);
      const user = userEvent.setup();
      const panel = within(await screen.findByRole('dialog'));
      const note = await panel.findByLabelText(mn.expiry.columns.note);
      const warehouse = panel.getByLabelText(WAREHOUSE);
      await user.clear(note);
      await user.type(note, 'Шинэ тайлбар');

      // A newer record arrives in the background while the person types.
      current = { ...ITEM, qtyWarehouse: '5', qtyTotal: '17', qtyRemaining: '13', editVersion: 2 };
      const reads = calls(fetchMock, 'GET', '/api/v1/expiry/items/1').length;
      act(() => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      await waitFor(() =>
        expect(calls(fetchMock, 'GET', '/api/v1/expiry/items/1').length).toBeGreaterThan(reads),
      );
      const remaining = panel.getByText(mn.expiry.columns.qtyRemaining).parentElement!;
      expect(within(remaining).getByText('13')).toBeInTheDocument();
      expect(note).toHaveValue('Шинэ тайлбар');
      expect(warehouse).toHaveValue('3');

      await user.click(panel.getByRole('button', { name: mn.common.save }));
      await waitFor(() =>
        expect(calls(fetchMock, 'PATCH', '/api/v1/expiry/items/1')).toHaveLength(1),
      );
      expect(await bodyOf(calls(fetchMock, 'PATCH', '/api/v1/expiry/items/1')[0])).toEqual({
        expectedVersion: 1,
        note: 'Шинэ тайлбар',
      });
      // Refused: only now does the form move on, keeping the typed note.
      await waitFor(() => expect(warehouse).toHaveValue('5'));
      expect(note).toHaveValue('Шинэ тайлбар');
    });

    it('asks before closing with something typed, and closes at once with nothing typed', async () => {
      const fetchMock = signedIn(ADMIN_ME, ROUTES);
      const { router } = renderApp(`${PAGE}?item=1`, fetchMock);
      const user = userEvent.setup();
      const panel = within(await screen.findByRole('dialog'));
      const note = await panel.findByLabelText(mn.expiry.columns.note);
      await user.type(note, ' нэмэлт');
      await user.keyboard('{Escape}');
      expect(await screen.findByText(mn.common.discard.title)).toBeInTheDocument();
      expect(router.state.location.search).toBe('?item=1');
      await user.click(screen.getByRole('button', { name: mn.common.discard.confirm }));
      await waitFor(() => expect(router.state.location.search).toBe(''));

      cleanup();
      const quiet = renderApp(`${PAGE}?item=1`, signedIn(ADMIN_ME, ROUTES));
      await within(await screen.findByRole('dialog')).findByLabelText(mn.expiry.columns.note);
      await user.keyboard('{Escape}');
      await waitFor(() => expect(quiet.router.state.location.search).toBe(''));
    });

    it('shows an archived record read-only, with restore putting it back in review', async () => {
      const archived: Item = {
        ...ITEM,
        status: 'ARCHIVED',
        archivedAt: '2026-11-03T02:00:00.000Z',
        archivedByName: 'Дорж',
      };
      let current = archived;
      const fetchMock = signedIn(ADMIN_ME, {
        ...ROUTES,
        'GET /api/v1/expiry/items/1': () => json(current),
        'PUT /api/v1/expiry/items/1/status': () => {
          current = { ...ITEM };
          return json(current);
        },
      });
      renderApp(`${PAGE}?item=1`, fetchMock);
      const user = userEvent.setup();
      const panel = within(await screen.findByRole('dialog'));
      expect(await panel.findByText(mn.expiry.panel.archivedNote)).toBeInTheDocument();
      expect(panel.queryByLabelText(FLOOR)).toBeNull();
      expect(panel.queryByRole('button', { name: mn.common.save })).toBeNull();
      expect(panel.queryByRole('combobox', { name: mn.expiry.panel.statusLabel })).toBeNull();

      await user.click(panel.getByRole('button', { name: mn.expiry.panel.restore }));
      await waitFor(async () =>
        expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/expiry/items/1/status')[0])).toEqual({
          status: 'REVIEW',
        }),
      );
      expect(await panel.findByLabelText(FLOOR)).toBeInTheDocument();
    });

    it('keeps the refusal and what was typed when the save meets an archived record', async () => {
      let current = ITEM;
      const fetchMock = signedIn(ADMIN_ME, {
        ...ROUTES,
        'GET /api/v1/expiry/items/1': () => json(current),
        // Someone archived it while this person typed.
        'PATCH /api/v1/expiry/items/1': () => {
          current = { ...ITEM, status: 'ARCHIVED', archivedAt: '2026-11-03T02:00:00.000Z' };
          return problem('EXPIRY_ITEM_ARCHIVED', 409);
        },
        'PUT /api/v1/expiry/items/1/status': () => {
          current = ITEM;
          return json(current);
        },
      });
      renderApp(`${PAGE}?item=1`, fetchMock);
      const user = userEvent.setup();
      const panel = within(await screen.findByRole('dialog'));
      const floor = await panel.findByLabelText(FLOOR);
      await user.clear(floor);
      await user.type(floor, '5');
      await user.click(panel.getByRole('button', { name: mn.common.save }));

      expect(await panel.findByText(mn.expiry.panel.archivedNote)).toBeInTheDocument();
      expect(panel.getByText(mn.expiry.panel.typedNotSaved)).toBeInTheDocument();
      expect(panel.getByText('Таны оруулсан: Заал 5')).toBeInTheDocument();

      // A restore gives the form back with the count in it, and the refusal is over.
      await user.click(panel.getByRole('button', { name: mn.expiry.panel.restore }));
      expect(await panel.findByLabelText(FLOOR)).toHaveValue('5');
      expect(panel.queryByText(mn.expiry.panel.typedNotSaved)).toBeNull();
      expect(panel.queryByText(mn.errors.EXPIRY_ITEM_ARCHIVED)).toBeNull();
    });

    it('holds what was typed when the archive arrives without a save, and asks before it goes', async () => {
      let current = ITEM;
      const fetchMock = signedIn(
        { ...WORKER_ME, permissions: [] },
        { ...ROUTES, 'GET /api/v1/expiry/items/1': () => json(current) },
      );
      const { router } = renderApp(`${PAGE}?item=1`, fetchMock);
      const user = userEvent.setup();
      const panel = within(await screen.findByRole('dialog'));
      const floor = await panel.findByLabelText(FLOOR);
      await user.clear(floor);
      await user.type(floor, '5');

      // Someone archives it, and a reconnect's read brings that in while this person types.
      current = { ...ITEM, status: 'ARCHIVED', archivedAt: '2026-11-03T02:00:00.000Z' };
      act(() => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      expect(await panel.findByText(mn.expiry.panel.archivedNote)).toBeInTheDocument();
      focusManager.setFocused(undefined);
      expect(panel.getByText(mn.expiry.panel.typedNotSaved)).toBeInTheDocument();
      expect(panel.getByText('Таны оруулсан: Заал 5')).toBeInTheDocument();
      // No save was refused, and this person has no restore: closing is the only way to lose it.
      expect(panel.queryByRole('button', { name: mn.expiry.panel.restore })).toBeNull();
      await user.keyboard('{Escape}');
      expect(await screen.findByText(mn.common.discard.title)).toBeInTheDocument();
      expect(router.state.location.search).toBe('?item=1');
      await user.click(screen.getByRole('button', { name: mn.common.discard.confirm }));
      await waitFor(() => expect(router.state.location.search).toBe(''));
    });

    it('is refused, not overwriting, when someone edits after an archive met its save', async () => {
      const archived: Item = {
        ...ITEM,
        status: 'ARCHIVED',
        archivedAt: '2026-11-03T02:00:00.000Z',
      };
      const corrected: Item = { ...ITEM, qtyFloor: '7', qtyTotal: '10', editVersion: 2 };
      let current = ITEM;
      let patches = 0;
      const fetchMock = signedIn(ADMIN_ME, {
        ...ROUTES,
        'GET /api/v1/expiry/items/1': () => json(current),
        'PATCH /api/v1/expiry/items/1': () => {
          patches += 1;
          if (patches === 1) {
            current = archived;
            return problem('EXPIRY_ITEM_ARCHIVED', 409);
          }
          if (patches === 2) return problem('EXPIRY_ITEM_CHANGED', 409, { currentVersion: 2 });
          return json({ ...corrected, qtyFloor: '10', qtyTotal: '13', editVersion: 3 });
        },
        // Someone else restored it and corrected the floor: the status stands, and the answer says so.
        'PUT /api/v1/expiry/items/1/status': () => {
          current = corrected;
          return json(current);
        },
      });
      renderApp(`${PAGE}?item=1`, fetchMock);
      const user = userEvent.setup();
      const panel = within(await screen.findByRole('dialog'));
      const typed = await panel.findByLabelText(FLOOR);
      await user.clear(typed);
      await user.type(typed, '10');
      await user.click(panel.getByRole('button', { name: mn.common.save }));
      await panel.findByText(mn.expiry.panel.archivedNote);

      await user.click(panel.getByRole('button', { name: mn.expiry.panel.restore }));
      const floor = await panel.findByLabelText(FLOOR);
      expect(floor).toHaveValue('10');
      const save = panel.getByRole('button', { name: mn.common.save });

      // Still on the version it read, so the first save after the restore cannot overwrite the 7.
      await user.click(save);
      await waitFor(() => expect(patches).toBe(2));
      const sent = calls(fetchMock, 'PATCH', '/api/v1/expiry/items/1');
      expect(await bodyOf(sent[1])).toEqual({ expectedVersion: 1, qtyFloor: '10' });
      expect(await panel.findByText(mn.errors.EXPIRY_ITEM_CHANGED)).toBeInTheDocument();
      expect(await panel.findByText('Одоогийн утга: 7')).toBeInTheDocument();
      expect(floor).toHaveValue('10');

      // Told, and on the new version: only now a second press saves.
      await user.click(save);
      await waitFor(() => expect(patches).toBe(3));
      expect(await bodyOf(calls(fetchMock, 'PATCH', '/api/v1/expiry/items/1')[2])).toEqual({
        expectedVersion: 2,
        qtyFloor: '10',
      });
    });

    it('catches up when a status change is refused because the record is archived', async () => {
      let current = ITEM;
      const fetchMock = signedIn(ADMIN_ME, {
        ...ROUTES,
        'GET /api/v1/expiry/items/1': () => json(current),
        'PUT /api/v1/expiry/items/1/status': () => {
          current = { ...ITEM, status: 'ARCHIVED', archivedAt: '2026-11-03T02:00:00.000Z' };
          return problem('EXPIRY_ITEM_ARCHIVED', 409);
        },
      });
      renderApp(`${PAGE}?item=1`, fetchMock);
      const user = userEvent.setup();
      const panel = within(await screen.findByRole('dialog'));
      await user.selectOptions(
        await panel.findByRole('combobox', { name: mn.expiry.panel.statusLabel }),
        'CITY_RETURN',
      );
      expect(await panel.findByText(mn.errors.EXPIRY_ITEM_ARCHIVED)).toBeInTheDocument();
      // What the refusal says to do is now on the screen.
      expect(
        await panel.findByRole('button', { name: mn.expiry.panel.restore }),
      ).toBeInTheDocument();
    });

    it('titles the panel neutrally when the record’s read failed, not as still loading', async () => {
      renderApp(`${PAGE}?item=999`, signedIn(ADMIN_ME, ROUTES));
      const panel = within(await screen.findByRole('dialog'));
      expect(await panel.findByRole('heading', { name: mn.expiry.title })).toBeInTheDocument();
      expect(panel.queryByRole('heading', { name: mn.common.loading })).toBeNull();
    });

    describe('leaving with something typed', () => {
      const WITH_SECOND = {
        ...ROUTES,
        'GET /api/v1/expiry/items/2': () => json(SECOND),
        'GET /api/v1/expiry/items/2/history': () => json({ data: [] }),
      };

      it('asks before Back and another page, and the browser asks before a reload', async () => {
        const { router } = renderApp(PAGE, signedIn(ADMIN_ME, WITH_SECOND));
        const user = userEvent.setup();
        // The product's link adds a history entry, so Back closes the panel.
        await user.click(await screen.findByRole('link', { name: 'Туршилтын сүү' }));
        const panel = within(await screen.findByRole('dialog'));
        const note = await panel.findByLabelText(mn.expiry.columns.note);
        expect(browserAsks()).toBe(false);
        await user.type(note, ' нэмэлт');
        expect(browserAsks()).toBe(true);

        await act(() => router.navigate(-1));
        const back = within(await leaveQuestion());
        expect(router.state.location.search).toBe('?item=1');
        await user.click(back.getByRole('button', { name: mn.common.cancel }));
        await waitFor(() =>
          expect(screen.queryByRole('dialog', { name: mn.common.discard.title })).toBeNull(),
        );
        expect(note).toHaveValue('Лангуун дээр нэмэлт');
        expect(router.state.location.search).toBe('?item=1');

        // The palette and any other link go to another page.
        await act(() => router.navigate('/'));
        const away = within(await leaveQuestion());
        expect(router.state.location.pathname).toBe(PAGE);
        await user.click(away.getByRole('button', { name: mn.common.discard.confirm }));
        await waitFor(() => expect(router.state.location.pathname).toBe('/'));
        expect(browserAsks()).toBe(false);
      });

      it('asks before another record, and that record starts with nothing left over', async () => {
        const { router } = renderApp(`${PAGE}?item=1`, signedIn(ADMIN_ME, WITH_SECOND));
        const user = userEvent.setup();
        const panel = within(await screen.findByRole('dialog'));
        const note = await panel.findByLabelText(mn.expiry.columns.note);
        await user.type(note, ' нэмэлт');

        await act(() => router.navigate(`${PAGE}?item=2`));
        await user.click(
          within(await leaveQuestion()).getByRole('button', { name: mn.common.discard.confirm }),
        );
        await waitFor(() => expect(router.state.location.search).toBe('?item=2'));
        expect(await panel.findByRole('heading', { name: 'Туршилтын тос' })).toBeInTheDocument();
        await panel.findByLabelText(mn.expiry.columns.note);

        // Nothing is typed in this one, so it closes without a question.
        expect(browserAsks()).toBe(false);
        await user.keyboard('{Escape}');
        await waitFor(() => expect(router.state.location.search).toBe(''));
        expect(screen.queryByRole('dialog', { name: mn.common.discard.title })).toBeNull();
      });

      it('lets a filter in the address change without asking', async () => {
        const { router } = renderApp(`${PAGE}?item=1`, signedIn(ADMIN_ME, WITH_SECOND));
        const user = userEvent.setup();
        const panel = within(await screen.findByRole('dialog'));
        const note = await panel.findByLabelText(mn.expiry.columns.note);
        await user.type(note, ' нэмэлт');
        await act(() => router.navigate(`${PAGE}?item=1&view=URGENT`));
        await waitFor(() => expect(router.state.location.search).toBe('?item=1&view=URGENT'));
        expect(screen.queryByRole('dialog', { name: mn.common.discard.title })).toBeNull();
        expect(note).toHaveValue('Лангуун дээр нэмэлт');
      });
    });

    it('closes the calendar’s days outside the range, and saves other fields of a carried date', async () => {
      const carried: Item = { ...ITEM, expiryDate: '2041-11-20', daysLeft: 5491, urgency: 'OK' };
      const fetchMock = signedIn(ADMIN_ME, {
        ...ROUTES,
        'GET /api/v1/expiry/items/1': () => json(carried),
        'PATCH /api/v1/expiry/items/1': () => json({ ...carried, qtyFloor: '20', editVersion: 2 }),
      });
      renderApp(`${PAGE}?item=1`, fetchMock);
      const user = userEvent.setup();
      const panel = within(await screen.findByRole('dialog'));
      const floor = await panel.findByLabelText(FLOOR);
      await screen.findByText('321 бараа');
      const dateControl = within(panel.getByLabelText(mn.expiry.columns.expiryDate).parentElement!);
      await user.click(dateControl.getByRole('button', { name: mn.common.calendar.open }));
      expect(await screen.findByRole('gridcell', { name: '2041 оны 11-р сарын 7' })).toBeEnabled();
      expect(screen.getByRole('gridcell', { name: '2041 оны 11-р сарын 8' })).toBeDisabled();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('gridcell')).toBeNull());

      await user.clear(floor);
      await user.type(floor, '20');
      await user.click(panel.getByRole('button', { name: mn.common.save }));
      await waitFor(() =>
        expect(calls(fetchMock, 'PATCH', '/api/v1/expiry/items/1')).toHaveLength(1),
      );
      expect(await bodyOf(calls(fetchMock, 'PATCH', '/api/v1/expiry/items/1')[0])).toEqual({
        expectedVersion: 1,
        qtyFloor: '20',
      });
    });
  });

  describe('rights', () => {
    it('gives a person without rights the form, but no status control or liability button', async () => {
      const fetchMock = signedIn({ ...WORKER_ME, permissions: [] }, ROUTES);
      renderApp(`${PAGE}?item=1`, fetchMock);
      const panel = within(await screen.findByRole('dialog'));
      expect(await panel.findByLabelText(FLOOR)).toBeInTheDocument();
      expect(panel.queryByRole('combobox', { name: mn.expiry.panel.statusLabel })).toBeNull();
      expect(panel.queryByRole('button', { name: mn.expiry.panel.archive })).toBeNull();
      expect(panel.queryByRole('button', { name: mn.expiry.liability.assign })).toBeNull();
      expect(calls(fetchMock, 'GET', '/api/v1/expiry/liability-options')).toHaveLength(0);
    });

    it('lets a manager change the status and archive', async () => {
      const fetchMock = signedIn(
        { ...WORKER_ME, permissions: ['expiry.items.manage'] },
        {
          ...ROUTES,
          'PUT /api/v1/expiry/items/1/status': async (request) => {
            const body = (await request.clone().json()) as { status: Item['status'] };
            return json({ ...ITEM, status: body.status });
          },
        },
      );
      renderApp(`${PAGE}?item=1`, fetchMock);
      const user = userEvent.setup();
      const panel = within(await screen.findByRole('dialog'));
      await user.selectOptions(
        await panel.findByRole('combobox', { name: mn.expiry.panel.statusLabel }),
        'CITY_RETURN',
      );
      await waitFor(() =>
        expect(calls(fetchMock, 'PUT', '/api/v1/expiry/items/1/status')).toHaveLength(1),
      );
      expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/expiry/items/1/status')[0])).toEqual({
        status: 'CITY_RETURN',
      });
      expect(panel.queryByRole('button', { name: mn.expiry.liability.assign })).toBeNull();

      await user.click(panel.getByRole('button', { name: mn.expiry.panel.archive }));
      await waitFor(() =>
        expect(calls(fetchMock, 'PUT', '/api/v1/expiry/items/1/status')).toHaveLength(2),
      );
      expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/expiry/items/1/status')[1])).toEqual({
        status: 'ARCHIVED',
      });
      expect(
        await panel.findByRole('button', { name: mn.expiry.panel.restore }),
      ).toBeInTheDocument();
      expect(panel.queryByRole('combobox', { name: mn.expiry.panel.statusLabel })).toBeNull();
    });

    it('asks before archiving over something typed, and drops it only when told to', async () => {
      let current = ITEM;
      const fetchMock = signedIn(
        { ...WORKER_ME, permissions: ['expiry.items.manage'] },
        {
          ...ROUTES,
          'GET /api/v1/expiry/items/1': () => json(current),
          'PUT /api/v1/expiry/items/1/status': async (request) => {
            const body = (await request.clone().json()) as { status: Item['status'] };
            current = { ...ITEM, status: body.status };
            return json(current);
          },
        },
      );
      renderApp(`${PAGE}?item=1`, fetchMock);
      const user = userEvent.setup();
      const panel = within(await screen.findByRole('dialog', { name: 'Туршилтын сүү' }));
      const floor = await panel.findByLabelText(FLOOR);
      await user.clear(floor);
      await user.type(floor, '5');
      const archive = panel.getByRole('button', { name: mn.expiry.panel.archive });
      const ask = () => screen.findByRole('dialog', { name: mn.expiry.panel.archiveDirtyTitle });

      await user.click(archive);
      await user.click(within(await ask()).getByRole('button', { name: mn.common.cancel }));
      await waitFor(() => expect(floor).toHaveValue('5'));
      expect(calls(fetchMock, 'PUT', '/api/v1/expiry/items/1/status')).toHaveLength(0);

      await user.click(archive);
      await user.click(
        within(await ask()).getByRole('button', { name: mn.expiry.panel.archiveDirtyConfirm }),
      );
      await waitFor(() =>
        expect(calls(fetchMock, 'PUT', '/api/v1/expiry/items/1/status')).toHaveLength(1),
      );
      await user.click(await panel.findByRole('button', { name: mn.expiry.panel.restore }));
      expect(await panel.findByLabelText(FLOOR)).toHaveValue('12');
    });

    it('assigns a liability from the options, naming roles and people', async () => {
      const fetchMock = signedIn(
        { ...WORKER_ME, permissions: ['expiry.liability.manage'] },
        {
          ...ROUTES,
          'GET /api/v1/expiry/liability-options': () =>
            json({
              roles: [
                { id: 4, code: 'WAREHOUSE', name: null },
                { id: 20, code: null, name: 'Лангууны ахлах' },
              ],
              users: [
                { id: 7, fullName: 'Болд' },
                { id: 8, fullName: 'Дорж' },
              ],
            }),
          'PUT /api/v1/expiry/items/1/liability': () =>
            json({
              ...ITEM,
              liability: {
                type: 'SPECIFIC',
                roles: [{ id: 4, code: 'WAREHOUSE', name: null }],
                users: [{ id: 8, fullName: 'Дорж' }],
                note: '50%',
              },
            }),
        },
      );
      renderApp(`${PAGE}?item=1`, fetchMock);
      const user = userEvent.setup();
      const panel = within(await screen.findByRole('dialog'));
      await user.click(await panel.findByRole('button', { name: mn.expiry.liability.assign }));
      const dialog = within(
        await screen.findByRole('dialog', { name: mn.expiry.liability.assign }),
      );
      await user.click(dialog.getByRole('tab', { name: mn.expiry.liabilityType.SPECIFIC }));
      // Nobody ticked yet: the save waits.
      expect(dialog.getByRole('button', { name: mn.common.save })).toBeDisabled();
      await user.click(await dialog.findByRole('checkbox', { name: mn.roles.system.WAREHOUSE }));
      // A search's Enter out of habit saves nothing while a person is still to be ticked.
      await user.type(
        dialog.getByRole('searchbox', { name: mn.expiry.liability.peopleFilter }),
        'дор{Enter}',
      );
      expect(calls(fetchMock, 'PUT', '/api/v1/expiry/items/1/liability')).toHaveLength(0);
      expect(dialog.queryByRole('checkbox', { name: 'Болд' })).toBeNull();
      await user.click(dialog.getByRole('checkbox', { name: 'Дорж' }));
      await user.type(dialog.getByLabelText(mn.expiry.liability.note), '50%');
      await user.click(dialog.getByRole('button', { name: mn.common.save }));

      await waitFor(() =>
        expect(calls(fetchMock, 'PUT', '/api/v1/expiry/items/1/liability')).toHaveLength(1),
      );
      expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/expiry/items/1/liability')[0])).toEqual({
        type: 'SPECIFIC',
        roleIds: [4],
        userIds: [8],
        note: '50%',
      });
    });
  });

  describe('the print page', () => {
    it('reads every page under the list’s filters before it prints', async () => {
      const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
      const fetchMock = signedIn(ADMIN_ME, {
        ...ROUTES,
        'GET /api/v1/expiry/items': (request) =>
          queryOf(request).get('cursor') === 'next' ? page([SECOND]) : page([ITEM], 'next'),
      });
      renderApp(`${PAGE}/print?view=EXPIRED&supplier=5&format=a4`, fetchMock);

      expect(
        await screen.findByRole('heading', { name: mn.expiry.printPage.title }),
      ).toBeInTheDocument();
      expect(screen.getByText('Туршилтын сүү')).toBeInTheDocument();
      expect(screen.getByText('Туршилтын тос')).toBeInTheDocument();
      expect(screen.getByText(`Хэвлэсэн: ${today} · Нийт 2 бараа`)).toBeInTheDocument();
      const asked = calls(fetchMock, 'GET', '/api/v1/expiry/items').map(queryOf);
      expect(asked).toHaveLength(2);
      expect(asked[0]!.get('cursor')).toBeNull();
      expect(asked[1]!.get('cursor')).toBe('next');
      for (const query of asked) {
        expect(query.get('view')).toBe('EXPIRED');
        expect(query.get('supplierId')).toBe('5');
        expect(query.get('limit')).toBe('200');
      }
      expect(screen.getByText(mn.expiry.columns.createdAt)).toBeInTheDocument();
      expect(screen.queryByRole('link')).toBeNull();
      // A4 lying down, once everything is in.
      expect(
        [...document.querySelectorAll('style')].some((style) =>
          style.innerHTML.includes('A4 landscape'),
        ),
      ).toBe(true);
      await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
      cleanup();
    });

    it('calls a record naming its people in the note by its type, «not set» only without', async () => {
      vi.spyOn(window, 'print').mockImplementation(() => undefined);
      const carried: Item = {
        ...ITEM,
        liability: { type: 'SPECIFIC', roles: [], users: [], note: 'Хуучин: ахлах нярав' },
      };
      const unnamed: Item = {
        ...SECOND,
        liability: { type: 'SPECIFIC', roles: [], users: [], note: null },
      };
      const fetchMock = signedIn(ADMIN_ME, {
        ...ROUTES,
        'GET /api/v1/expiry/items': () => page([carried, unnamed]),
      });
      renderApp(`${PAGE}/print?format=a4`, fetchMock);
      const rowOf = async (name: string) =>
        within((await screen.findByText(name)).closest('tr') as HTMLElement);

      const first = await rowOf(carried.product.name);
      expect(first.getByText(mn.expiry.liabilityType.SPECIFIC)).toBeInTheDocument();
      expect(first.getByText('Хуучин: ахлах нярав')).toBeInTheDocument();
      expect(first.queryByText(mn.expiry.liability.unset)).toBeNull();
      const second = await rowOf(unnamed.product.name);
      expect(second.getByText(mn.expiry.liability.unset)).toBeInTheDocument();
      cleanup();
    });
  });
});

describe('expiry receipt provenance and markdown approval', () => {
  it.each(['', '700'])(
    'publishes a buy/get offer with paid-unit price %s and a physical-quantity preview',
    async (price) => {
      const commerce = commerceOf(RECEIPT_SOURCE);
      const fetchMock = signedIn(ADMIN_ME, {
        ...ROUTES,
        'GET /api/v1/expiry/items/1/commerce': () => json(commerce),
        'GET /api/v1/expiry/items/1/receipt-sources': () => json({ data: [RECEIPT_SOURCE] }),
        'GET /api/v1/expiry/items/1/prices': () =>
          json({
            productUnitId: 77,
            qty: '1',
            catalogUnitPrice: '1200',
            data: [
              {
                warehouseId: 3,
                channel: 'RETAIL',
                contextId: 6,
                name: 'Касс 6',
                unitPrice: '1500',
                netUnitPrice: '1363.64',
              },
            ],
          }),
        'POST /api/v1/expiry/items/1/markdowns': () => json(commerce),
      });
      renderApp(`${PAGE}?item=1`, fetchMock);
      const user = userEvent.setup();
      await user.selectOptions(
        await screen.findByLabelText(mn.expiry.commerce.context),
        'RETAIL:6:3',
      );
      await user.type(
        screen.getByLabelText(
          mn.expiry.commerce.markdownQty.replace('{{unit}}', ITEM.product.baseUomName),
        ),
        '6',
      );
      await user.type(screen.getByLabelText(mn.expiry.buyGet.buyQty), '2');
      await user.type(screen.getByLabelText(mn.expiry.buyGet.freeQty), '1');
      if (price)
        await user.type(
          screen.getByLabelText(
            mn.expiry.buyGet.optionalPrice.replace('{{unit}}', ITEM.product.baseUomName),
          ),
          price,
        );
      const toggle = screen.getByRole('checkbox', { name: mn.expiry.commerce.chargeEmployees });
      expect(toggle).not.toBeChecked();
      expect(screen.queryByLabelText(mn.expiry.commerce.payrollMonth)).not.toBeInTheDocument();
      if (!price) {
        await user.click(toggle);
        expect(screen.getByText(mn.expiry.loss.pickPeople)).toBeInTheDocument();
        expect(
          screen.getByRole('button', { name: mn.expiry.commerce.publishOffer }),
        ).toBeDisabled();
        await user.click(toggle);
      }
      expect(screen.getByText('Нийт 6 ш: төлбөртэй 4 ш + үнэгүй 2 ш.')).toBeInTheDocument();
      if (!price) expect(screen.getByText(mn.expiry.buyGet.ordinaryPrice)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: mn.expiry.commerce.publishOffer }));
      await waitFor(() =>
        expect(calls(fetchMock, 'POST', '/api/v1/expiry/items/1/markdowns')).toHaveLength(1),
      );
      const body = await bodyOf(calls(fetchMock, 'POST', '/api/v1/expiry/items/1/markdowns')[0]);
      expect(body).toMatchObject({
        qtyBase: '6',
        buyQty: '2',
        freeQty: '1',
        chargeEmployees: false,
      });
      expect(body).not.toHaveProperty('payrollMonth');
      if (price) expect(body).toHaveProperty('unitPrice', '700');
      else expect(body).not.toHaveProperty('unitPrice');
    },
  );
  it('loads public context prices without requesting private costs for an ordinary employee', async () => {
    const fetchMock = signedIn(WORKER_ME, ROUTES);
    renderApp(`${PAGE}?item=1`, fetchMock);
    await screen.findByText(mn.expiry.commerce.prices);
    expect(screen.queryByText(mn.expiry.commerce.chargeEmployees)).not.toBeInTheDocument();
    expect(screen.queryByText(mn.expiry.commerce.accountingCost)).toBeNull();
    expect(calls(fetchMock, 'GET', '/api/v1/expiry/items/1/commerce')).toHaveLength(0);
    expect(calls(fetchMock, 'GET', '/api/v1/expiry/items/1/receipt-sources')).toHaveLength(0);
    expect(calls(fetchMock, 'GET', '/api/v1/expiry/items/1/sales-history')).toHaveLength(0);
  });

  it('shows no cost or receipt evidence, and a till without a system price cannot publish (ADR-0356)', async () => {
    const fetchMock = signedIn(ADMIN_ME, {
      ...ROUTES,
      'GET /api/v1/expiry/items/1/commerce': () => json(commerceOf(RECEIPT_SOURCE)),
      'GET /api/v1/expiry/items/1/prices': () =>
        json({
          productUnitId: 77,
          qty: '1',
          catalogUnitPrice: '1200',
          data: [
            {
              warehouseId: 3,
              channel: 'RETAIL',
              contextId: 6,
              name: 'Касс 6',
              unitPrice: null,
              netUnitPrice: null,
            },
          ],
        }),
    });
    renderApp(`${PAGE}?item=1`, fetchMock);
    const user = userEvent.setup();
    expect(await screen.findByText(mn.expiry.commerce.priceLossHint)).toBeInTheDocument();
    expect(screen.queryByText(mn.expiry.commerce.originalUnitGross)).toBeNull();
    expect(screen.queryByText(/IN-0004/)).toBeNull();
    expect(screen.queryByText(mn.expiry.commerce.accountingCost)).toBeNull();
    await user.selectOptions(screen.getByLabelText(mn.expiry.commerce.context), 'RETAIL:6:3');
    expect(screen.getByText(mn.expiry.commerce.noSystemPrice)).toBeInTheDocument();
    await user.type(
      screen.getByLabelText(
        mn.expiry.commerce.markdownQty.replace('{{unit}}', ITEM.product.baseUomName),
      ),
      '3',
    );
    await user.type(
      screen.getByLabelText(
        mn.expiry.buyGet.optionalPrice.replace('{{unit}}', ITEM.product.baseUomName),
      ),
      '500',
    );
    await user.click(screen.getByRole('button', { name: mn.expiry.commerce.publishOffer }));
    expect(calls(fetchMock, 'POST', '/api/v1/expiry/items/1/markdowns')).toHaveLength(0);
  });

  it('publishes with no receipt or cost and shows the loss from the unit price step by step (ADR-0358 #4)', async () => {
    const commerce = { ...commerceOf(), liableUsers: [{ id: 2, fullName: 'Worker A' }] };
    const fetchMock = signedIn(ADMIN_ME, {
      ...ROUTES,
      'GET /api/v1/expiry/items/1/commerce': () => json(commerce),
      'GET /api/v1/expiry/items/1/prices': () =>
        json({
          productUnitId: 77,
          qty: '1',
          catalogUnitPrice: '1200',
          data: [
            {
              warehouseId: 3,
              channel: 'RETAIL',
              contextId: 6,
              name: 'Касс 6',
              unitPrice: '1500',
              netUnitPrice: '1363.64',
            },
          ],
        }),
      'POST /api/v1/expiry/items/1/markdowns': () =>
        json({
          ...commerce,
          markdowns: [
            {
              id: 5,
              itemId: 1,
              barcode: 'BTOEXP-5',
              expiryDate: ITEM.expiryDate,
              warehouseId: 3,
              channel: 'RETAIL',
              contextId: 6,
              unitPrice: '500',
              qtyBudget: '3',
              qtySold: '0',
              qtyAvailable: '3',
              accountingUnitCost: '1500',
              lossBasis: 'PRICE',
              startsAt: '2026-12-12T03:00:00Z',
              stoppedAt: null,
              chargeEmployees: false,
              payrollMonth: null,
              liableUserIds: [],
            },
          ],
        }),
    });
    renderApp(`${PAGE}?item=1`, fetchMock);
    const user = userEvent.setup();
    expect(await screen.findByText(mn.expiry.commerce.priceLossHint)).toBeInTheDocument();
    expect(screen.queryByLabelText(mn.expiry.commerce.receipt)).toBeNull();
    expect(screen.queryByRole('button', { name: mn.expiry.commerce.linkSource })).toBeNull();
    expect(screen.getByLabelText(mn.expiry.commerce.context)).toHaveAccessibleDescription(
      mn.expiry.commerce.autoPriceHint,
    );
    expect(calls(fetchMock, 'GET', '/api/v1/expiry/items/1/receipt-sources')).toHaveLength(0);
    await user.selectOptions(screen.getByLabelText(mn.expiry.commerce.context), 'RETAIL:6:3');
    await user.type(
      screen.getByLabelText(
        mn.expiry.commerce.markdownQty.replace('{{unit}}', ITEM.product.baseUomName),
      ),
      '3',
    );
    await user.type(
      screen.getByLabelText(
        mn.expiry.buyGet.optionalPrice.replace('{{unit}}', ITEM.product.baseUomName),
      ),
      '500',
    );
    // The catalogue unit price 1,200 less the 500 charged is 700 a unit; 3 × 700 = 2,100.
    const calc = within(screen.getByRole('region', { name: mn.expiry.loss.previewTitle }));
    expect(calc.getByText('1,200 − 500 = 700₮')).toBeInTheDocument();
    expect(calc.getByText('3 × 700 = 2,100₮')).toBeInTheDocument();
    const toggle = screen.getByRole('checkbox', { name: mn.expiry.commerce.chargeEmployees });
    expect(toggle).not.toBeChecked();
    expect(screen.queryByText('Worker A')).not.toBeInTheDocument();
    await user.click(toggle);
    // The record's people are ticked to start with.
    expect(screen.getByRole('checkbox', { name: 'Worker A' })).toBeChecked();
    expect(calc.getByText('2,100₮')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: mn.expiry.commerce.publishOffer }));
    expect(screen.getByText(mn.expiry.commerce.needMonth)).toBeInTheDocument();
    expect(calls(fetchMock, 'POST', '/api/v1/expiry/items/1/markdowns')).toHaveLength(0);
    await user.type(screen.getByLabelText(mn.expiry.commerce.payrollMonth), '2026-11');
    await user.click(toggle);
    expect(screen.queryByLabelText(mn.expiry.commerce.payrollMonth)).not.toBeInTheDocument();
    expect(screen.queryByText('Worker A')).not.toBeInTheDocument();
    await user.click(toggle);
    expect(screen.getByLabelText(mn.expiry.commerce.payrollMonth)).toHaveValue('');
    await user.click(toggle);
    await user.click(screen.getByRole('button', { name: mn.expiry.commerce.publishOffer }));
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/expiry/items/1/markdowns')).toHaveLength(1),
    );
    const posted = calls(fetchMock, 'POST', '/api/v1/expiry/items/1/markdowns')[0];
    expect(await bodyOf(posted)).toEqual({
      expectedVersion: 1,
      expectedSourceVersion: 0,
      expectedLiabilityFingerprint: 'a'.repeat(64),
      qtyBase: '3',
      warehouseId: 3,
      channel: 'RETAIL',
      contextId: 6,
      unitPrice: '500',
      chargeEmployees: false,
    });
    expect(posted?.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    const status = await screen.findByText(mn.expiry.commerce.chargeEmployees, { selector: 'dt' });
    expect(status.parentElement).toHaveTextContent(mn.common.no);
    expect(screen.queryByText('BTOEXP-5')).not.toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'BTOEXP-5' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: mn.expiry.commerce.printLabel }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(mn.expiry.commerce.frozenPeople)).not.toBeInTheDocument();
    expect(calls(fetchMock, 'GET', '/api/v1/payroll/source-deductions')).toHaveLength(0);
    expect(calls(fetchMock, 'POST', '/api/v1/payroll/source-deductions')).toHaveLength(0);
  });

  it('takes a percent off the hall price, compares 10-50 %, and charges the people picked (ADR-0358 #5-#6)', async () => {
    const commerce = { ...commerceOf(), liableUsers: [{ id: 2, fullName: 'Worker A' }] };
    const fetchMock = signedIn(ADMIN_ME, {
      ...ROUTES,
      'GET /api/v1/expiry/items/1/commerce': () => json(commerce),
      'GET /api/v1/expiry/liability-options': () =>
        json({
          roles: [],
          users: [
            { id: 2, fullName: 'Worker A' },
            { id: 3, fullName: 'Worker B' },
          ],
        }),
      'GET /api/v1/expiry/items/1/prices': () =>
        json({
          productUnitId: 77,
          qty: '1',
          catalogUnitPrice: '1200',
          data: [
            {
              warehouseId: 3,
              channel: 'RETAIL',
              contextId: 6,
              name: 'Касс 6',
              unitPrice: '1500',
              netUnitPrice: '1363.64',
            },
          ],
        }),
      'POST /api/v1/expiry/items/1/markdowns': () => json(commerce),
    });
    renderApp(`${PAGE}?item=1`, fetchMock);
    const user = userEvent.setup();
    await user.selectOptions(
      await screen.findByLabelText(mn.expiry.commerce.context),
      'RETAIL:6:3',
    );
    await user.type(
      screen.getByLabelText(
        mn.expiry.commerce.markdownQty.replace('{{unit}}', ITEM.product.baseUomName),
      ),
      '4',
    );
    // Each usual step: 1,500 less the percent, and the loss on 4 units from the unit price 1,200.
    const table = within(screen.getByRole('table', { name: mn.expiry.loss.compare }));
    const rowOf = (percent: string) =>
      within(table.getByRole('button', { name: percent }).closest('tr') as HTMLElement);
    expect(rowOf('10%').getByText('1,350₮')).toBeInTheDocument();
    expect(rowOf('10%').getByText('0₮')).toBeInTheDocument();
    expect(rowOf('50%').getByText('750₮')).toBeInTheDocument();
    expect(rowOf('50%').getByText('1,800₮')).toBeInTheDocument();
    await user.click(table.getByRole('button', { name: '30%' }));
    expect(screen.getByLabelText(mn.expiry.loss.percentField)).toHaveValue('30');
    const calc = within(screen.getByRole('region', { name: mn.expiry.loss.previewTitle }));
    // 1,500 less 30 % is 1,050; 1,200 − 1,050 = 150 a unit; 4 × 150 = 600.
    expect(calc.getByText('1,050₮')).toBeInTheDocument();
    expect(calc.getByText('1,200 − 1,050 = 150₮')).toBeInTheDocument();
    expect(calc.getByText('4 × 150 = 600₮')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: mn.expiry.commerce.chargeEmployees }));
    expect(screen.getByRole('checkbox', { name: 'Worker A' })).toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: 'Worker B' }));
    // Two people share 600 equally.
    expect(calc.getByText('300₮')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Worker A' }));
    await user.click(screen.getByRole('checkbox', { name: 'Worker B' }));
    expect(screen.getByText(mn.expiry.loss.pickPeople)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: mn.expiry.commerce.publishOffer })).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: 'Worker B' }));
    await user.type(screen.getByLabelText(mn.expiry.commerce.payrollMonth), '2026-12');
    await user.click(screen.getByRole('button', { name: mn.expiry.commerce.publishOffer }));
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/expiry/items/1/markdowns')).toHaveLength(1),
    );
    const body = await bodyOf(calls(fetchMock, 'POST', '/api/v1/expiry/items/1/markdowns')[0]);
    expect(body).toMatchObject({
      qtyBase: '4',
      discountPercent: 30,
      chargeEmployees: true,
      liableUserIds: [3],
      payrollMonth: '2026-12',
    });
    expect(body).not.toHaveProperty('unitPrice');
  });
});

it('pins the approval receipt, date, cost and liable staff through a real background query refresh', async () => {
  const sourceB = {
    ...RECEIPT_SOURCE,
    receiptLineId: 10,
    receiptId: 5,
    receiptNumber: 'IN-0005',
    first: { ...RECEIPT_SOURCE.first, qtyBase: '40' },
    current: { ...RECEIPT_SOURCE.current, version: 3, accountingAmount: '40000', unitCost: '2000' },
  };
  let record = ITEM;
  let commerce = { ...commerceOf(RECEIPT_SOURCE), liableUsers: [{ id: 2, fullName: 'Worker A' }] };
  const fetchMock = signedIn(ADMIN_ME, {
    ...ROUTES,
    'GET /api/v1/expiry/items/1': () => json(record),
    'GET /api/v1/expiry/items/1/commerce': () => json(commerce),
    'GET /api/v1/expiry/items/1/receipt-sources': () => json({ data: [RECEIPT_SOURCE, sourceB] }),
    'GET /api/v1/expiry/items/1/prices': () =>
      json({
        productUnitId: 77,
        qty: '1',
        catalogUnitPrice: '1200',
        data: [
          {
            warehouseId: 3,
            channel: 'RETAIL',
            contextId: 6,
            name: 'Till 6',
            unitPrice: '1500',
            netUnitPrice: '1363.64',
          },
        ],
      }),
    'POST /api/v1/expiry/items/1/markdowns': () => json(commerce),
  });
  renderApp(`${PAGE}?item=1`, fetchMock);
  const user = userEvent.setup();
  await screen.findByText(mn.expiry.commerce.priceLossHint);
  await user.selectOptions(screen.getByLabelText(mn.expiry.commerce.context), 'RETAIL:6:3');
  await user.type(
    screen.getByLabelText(
      mn.expiry.commerce.markdownQty.replace('{{unit}}', ITEM.product.baseUomName),
    ),
    '3',
  );
  await user.type(
    screen.getByLabelText(
      mn.expiry.buyGet.optionalPrice.replace('{{unit}}', ITEM.product.baseUomName),
    ),
    '500',
  );
  await user.click(screen.getByRole('checkbox', { name: mn.expiry.commerce.chargeEmployees }));
  await user.type(screen.getByLabelText(mn.expiry.commerce.payrollMonth), '2026-11');
  const before = calls(fetchMock, 'GET', '/api/v1/expiry/items/1/commerce').length;
  record = { ...ITEM, editVersion: 2, expiryDate: '2026-12-15' };
  commerce = {
    ...commerceOf(sourceB),
    itemVersion: 2,
    sourceVersion: 2,
    sourceQtyBase: '12',
    liabilityFingerprint: 'b'.repeat(64),
    liableUsers: [{ id: 3, fullName: 'Worker B' }],
  };
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await waitFor(() =>
    expect(calls(fetchMock, 'GET', '/api/v1/expiry/items/1/commerce').length).toBeGreaterThan(
      before,
    ),
  );
  await screen.findByText(mn.expiry.commerce.approvalChanged);
  const frozen = within(screen.getByRole('region', { name: mn.expiry.commerce.approvalBasis }));
  expect(frozen.getByText('Worker A')).toBeInTheDocument();
  expect(frozen.getByText(ITEM.expiryDate)).toBeInTheDocument();
  const current = within(screen.getByRole('region', { name: mn.expiry.commerce.currentBasis }));
  expect(current.getByText('Worker B')).toBeInTheDocument();
  expect(current.getByText('2026-12-15')).toBeInTheDocument();
  const publish = screen.getByRole('button', { name: mn.expiry.commerce.publishOffer });
  expect(publish).toBeDisabled();
  await user.click(publish);
  expect(calls(fetchMock, 'POST', '/api/v1/expiry/items/1/markdowns')).toHaveLength(0);
  await user.click(screen.getByRole('button', { name: mn.expiry.commerce.reviewCurrentBasis }));
  await waitFor(() => expect(publish).toBeEnabled());
  expect(
    screen.getByLabelText(
      mn.expiry.commerce.markdownQty.replace('{{unit}}', ITEM.product.baseUomName),
    ),
  ).toHaveValue('3');
  expect(
    screen.getByLabelText(
      mn.expiry.buyGet.optionalPrice.replace('{{unit}}', ITEM.product.baseUomName),
    ),
  ).toHaveValue('500');
  expect(screen.getByLabelText(mn.expiry.commerce.payrollMonth)).toHaveValue('2026-11');
  await user.click(publish);
  await waitFor(() =>
    expect(calls(fetchMock, 'POST', '/api/v1/expiry/items/1/markdowns')).toHaveLength(1),
  );
  expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/expiry/items/1/markdowns')[0])).toEqual({
    expectedVersion: 2,
    expectedSourceVersion: 2,
    expectedLiabilityFingerprint: 'b'.repeat(64),
    qtyBase: '3',
    warehouseId: 3,
    channel: 'RETAIL',
    contextId: 6,
    unitPrice: '500',
    chargeEmployees: true,
    payrollMonth: '2026-11',
  });
  await waitFor(() =>
    expect(
      screen.getByRole('checkbox', { name: mn.expiry.commerce.chargeEmployees }),
    ).not.toBeChecked(),
  );
  expect(screen.queryByLabelText(mn.expiry.commerce.payrollMonth)).not.toBeInTheDocument();
});

it('guards an unsaved exception note on close and clears only that note on cancel or resolve', async () => {
  const exception = {
    id: 27,
    markdownId: 7,
    sourceKind: 'POS',
    saleId: 'sale-7',
    lineId: 'line-1',
    reason: 'EXPIRY_BUDGET_EXCEEDED',
    qtyBase: '2',
    soldAt: ITEM.createdAt,
    resolvedAt: null,
    resolutionNote: null,
  };
  const commerce = { ...commerceOf(RECEIPT_SOURCE), exceptions: [exception] };
  const fetchMock = signedIn(ADMIN_ME, {
    ...ROUTES,
    'GET /api/v1/expiry/items/1/commerce': () => json(commerce),
    'GET /api/v1/expiry/items/1/receipt-sources': () => json({ data: [RECEIPT_SOURCE] }),
    'POST /api/v1/expiry/sale-exceptions/27/resolve': () =>
      json({
        ...commerce,
        exceptions: [
          { ...exception, resolvedAt: ITEM.updatedAt, resolutionNote: 'Checked receipt' },
        ],
      }),
  });
  const { router } = renderApp(`${PAGE}?item=1`, fetchMock);
  const user = userEvent.setup();
  const note = await screen.findByLabelText(mn.expiry.commerce.resolutionNote);
  await user.type(note, 'Check this sale');
  expect(browserAsks()).toBe(true);
  const panel = within(await screen.findByRole('dialog'));
  await user.click(panel.getByRole('button', { name: mn.common.close }));
  const question = within(await leaveQuestion());
  expect(router.state.location.search).toBe('?item=1');
  await user.click(question.getByRole('button', { name: mn.common.cancel }));
  expect(note).toHaveValue('Check this sale');
  const recordNote = screen.getByLabelText(mn.expiry.columns.note);
  await user.type(recordNote, ' pending parent edit');
  await user.click(within(note.closest('form')!).getByRole('button', { name: mn.common.cancel }));
  expect(note).toHaveValue('');
  expect(recordNote).toHaveValue(`${ITEM.note} pending parent edit`);
  expect(browserAsks()).toBe(true);
  await user.type(note, 'Checked receipt');
  await user.click(screen.getByRole('button', { name: mn.expiry.commerce.resolveException }));
  await screen.findByText(new RegExp(mn.expiry.commerce.exceptionResolved));
  expect(screen.queryByText(mn.expiry.commerce.exceptionNoteHeld)).toBeNull();
  expect(recordNote).toHaveValue(`${ITEM.note} pending parent edit`);
  expect(browserAsks()).toBe(true);
  await user.clear(recordNote);
  await user.type(recordNote, ITEM.note ?? '');
  await waitFor(() => expect(browserAsks()).toBe(false));
});

it('shows only linked sale facts with paged returns, real times and no invented refund money', async () => {
  const sold = {
    id: 1,
    kind: 'SALE',
    occurredAt: '2026-11-20T02:15:00.000Z',
    qtyBase: '2',
    unitPrice: '125.0000',
    totalAmount: '250.00',
    warehouseId: 3,
    warehouseName: 'History warehouse',
    channel: 'RETAIL',
    contextId: 6,
    contextName: 'History till / History warehouse',
    saleId: 'actual-sale',
  };
  const returned = {
    ...sold,
    id: 1,
    kind: 'RETURN',
    qtyBase: '1',
    unitPrice: null,
    totalAmount: null,
  };
  const fetchMock = signedIn(ADMIN_ME, {
    ...ROUTES,
    'GET /api/v1/expiry/items/1/sales-history': (request) =>
      queryOf(request).get('cursor')
        ? json({ data: [returned], nextCursor: null })
        : json({ data: [sold], nextCursor: 'next' }),
  });
  renderApp(`${PAGE}?item=1`, fetchMock);
  await screen.findByText(new RegExp('History till'));
  expect(screen.getByText(/History till \/ History warehouse/)).toBeInTheDocument();
  expect(screen.getByText('250')).toBeInTheDocument();
  expect(document.querySelector('time[datetime="2026-11-20T02:15:00.000Z"]')).toHaveTextContent(
    '10:15',
  );
  await userEvent.setup().click(screen.getByRole('button', { name: mn.common.loadMore }));
  await screen.findByText(mn.expiry.salesHistory.refundUnknown);
  expect(screen.getAllByText(mn.expiry.salesHistory.unknownMoney)).toHaveLength(2);
  expect(screen.getAllByText(/History till \/ History warehouse/)).toHaveLength(2);
  expect(screen.queryByRole('button', { name: mn.common.loadMore })).toBeNull();
});
