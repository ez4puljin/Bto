import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { ADMIN_ME, json, renderApp, signedIn } from '@/test/render-app';

const s = mn.inventory.stockOuts;

const ROW = {
  warehouseId: 3,
  warehouseName: 'Үндсэн заал',
  warehouseKind: 'STORE',
  productId: 10,
  sku: 'A1',
  name: 'Сүү 1л',
  unit: 'ш',
  outAt: '2026-12-08T02:00:00.000Z',
  backAt: null,
  outDocType: 'POS',
  hoursOut: 53,
  minQty: '3',
  orderedQty: '6',
  homeOnHand: '24',
  orders: [{ kind: 'SALES', id: 41, number: 'ХШ-0041' }],
  suggestQty: '6',
  peak: true,
  late: false,
  charges: [{ id: 5, userId: 7, name: 'Сараа' }],
};

const REPORT = {
  view: 'current',
  days: 30,
  at: '2026-12-10T07:00:00.000Z',
  nextOffset: null,
  rows: [ROW],
  locations: [
    { warehouseId: 3, warehouseName: 'Үндсэн заал', warehouseKind: 'STORE', count: 1 },
    { warehouseId: 1, warehouseName: 'Төв агуулах', warehouseKind: 'WHOLESALE', count: 0 },
  ],
  unsetHalls: [],
};

describe('«Агуулах → Тасарсан бараа» (ADR-0334)', () => {
  it('shows since when and how long a location has been out', async () => {
    renderApp(
      '/inventory/stock-outs',
      signedIn(ADMIN_ME, { 'GET /api/v1/reports/stock-outs': () => json(REPORT) }),
    );
    expect(await screen.findByText('Сүү 1л')).toBeInTheDocument();
    expect(screen.getByText('2 өдөр 5 цаг')).toBeInTheDocument();
    expect(screen.getByText('2026-12-08 10:00')).toBeInTheDocument();
    expect(screen.getByText(mn.inventory.movements.docTypes.POS)).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Үндсэн заал (1)' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: s.views.history })).toBeInTheDocument();
    // ADR-0337: a hall's outage in its peak hours, already charged to a person.
    expect(screen.getAllByText(s.times.peak).length).toBeGreaterThan(0);
    expect(screen.getByText('Сараа')).toBeInTheDocument();
  });

  it('charges a hall’s outage to the staff chosen by hand (ADR-0337)', async () => {
    const user = userEvent.setup();
    let sent: unknown = null;
    renderApp(
      '/inventory/stock-outs',
      signedIn(ADMIN_ME, {
        'GET /api/v1/reports/stock-outs': () =>
          json({ ...REPORT, rows: [{ ...ROW, charges: [] }] }),
        'GET /api/v1/pos/stock-outs/staff': () =>
          json([
            { id: 7, fullName: 'Сараа' },
            { id: 8, fullName: 'Бат' },
          ]),
        'POST /api/v1/pos/stock-outs/charges': async (request) => {
          sent = await request.json();
          return json({ ids: [9] });
        },
      }),
    );
    await user.click(await screen.findByRole('button', { name: s.charge.open }));
    await user.click(await screen.findByLabelText('Бат'));
    await user.click(screen.getByRole('button', { name: '1 ажилтанд тооцох' }));
    await waitFor(() =>
      expect(sent).toEqual({
        warehouseId: 3,
        productId: 10,
        outAt: ROW.outAt,
        userIds: [8],
        note: null,
      }),
    );
  });

  it('opens the order behind «Захиалсан» and orders the outages nobody ordered', async () => {
    const user = userEvent.setup();
    let sent: unknown = null;
    renderApp(
      '/inventory/stock-outs',
      signedIn(ADMIN_ME, {
        'GET /api/v1/reports/stock-outs': () =>
          json({
            ...REPORT,
            unsetHalls: [{ warehouseId: 4, warehouseName: 'Заалны архи' }],
            rows: [
              ROW,
              { ...ROW, productId: 11, sku: 'B2', name: 'Тараг', orderedQty: null, orders: [] },
            ],
          }),
        'POST /api/v1/pos/stock-outs/orders': async (request) => {
          sent = await request.json();
          return json({
            orders: [{ id: 42, number: 'ХШ-0042', lines: 1 }],
            alreadyOrdered: 0,
            nothingFree: 0,
            notSellable: 0,
          });
        },
      }),
    );
    expect(await screen.findByRole('link', { name: '6 ш' })).toHaveAttribute(
      'href',
      '/sales/orders/41',
    );
    expect(screen.getByText(/Заалны архи: оргил цаг/)).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: s.order.selectAll }));
    await user.click(screen.getByRole('button', { name: 'Захиалга үүсгэх (1)' }));
    await waitFor(() =>
      expect(sent).toEqual({ warehouseId: 3, lines: [{ productId: 11, qty: '6' }] }),
    );
  });

  it('orders goods no hall ever held to the chosen hall, or leaves them out (ADR-0390)', async () => {
    const user = userEvent.setup();
    const sent: unknown[] = [];
    const unsent = {
      productId: 12,
      sku: 'C3',
      name: 'Шинэ цай',
      unit: 'ш',
      warehouseId: 1,
      warehouseName: 'Төв агуулах',
      firstReceivedAt: '2026-12-10T02:00:00.000Z',
      lastReceivedAt: '2026-12-15T02:00:00.000Z',
      daysWaiting: 12,
      homeFree: '40',
      saleReady: true,
      orderedQty: null,
      orders: [],
      suggestQty: '12',
    };
    renderApp(
      '/inventory/stock-outs?view=unsent',
      signedIn(ADMIN_ME, {
        'GET /api/v1/reports/stock-outs/unsent': () =>
          json({
            at: REPORT.at,
            nextOffset: null,
            rows: [
              unsent,
              { ...unsent, productId: 13, sku: 'D4', name: 'Үнэгүй', saleReady: false },
            ],
            locations: [{ warehouseId: 1, warehouseName: 'Төв агуулах', count: 2 }],
            halls: [{ warehouseId: 3, warehouseName: 'Үндсэн заал' }],
            skippedWarehouses: ['Зааланд ирдэг'],
          }),
        'POST /api/v1/pos/stock-outs/orders': async (request) => {
          sent.push(await request.json());
          return json({
            orders: [{ id: 42, number: 'ХШ-0042', lines: 1 }],
            alreadyOrdered: 0,
            nothingFree: 0,
            notSellable: 0,
          });
        },
        'POST /api/v1/pos/stock-outs/hall-skips': async (request) => {
          sent.push(await request.json());
          return json({ changed: 1 });
        },
      }),
    );
    expect(await screen.findByText('Шинэ цай')).toBeInTheDocument();
    expect(screen.getAllByText('12 өдөр')).toHaveLength(2);
    expect(screen.getByRole('row', { name: new RegExp(s.unsent.noPrice) })).toHaveTextContent('D4');
    expect(screen.getByText(/Зааланд ирдэг/)).toBeInTheDocument();
    // Typing a quantity ticks the row.
    const qty = screen.getByRole('textbox', { name: 'Шинэ цай: захиалах тоо' });
    await user.clear(qty);
    await user.type(qty, '24');
    await user.click(screen.getByRole('button', { name: '«Үндсэн заал» руу захиалах (1)' }));
    await waitFor(() =>
      expect(sent).toEqual([{ warehouseId: 3, lines: [{ productId: 12, qty: '24' }] }]),
    );
    await user.click(await screen.findByRole('checkbox', { name: 'D4-г сонгох' }));
    await user.click(screen.getByRole('button', { name: 'Заалд гаргахгүй (1)' }));
    await waitFor(() => expect(sent[1]).toEqual({ productIds: [13], skip: true }));
  });
});
