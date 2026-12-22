import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { ADMIN_ME, json, renderApp, signedIn } from '@/test/render-app';

const s = mn.inventory.stockOuts;
const d = mn.inventory.stockDecisions;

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
  orders: [{ kind: 'SALES', id: 41, number: 'ХШ-0041', createdAt: '2026-12-08T03:00:00.000Z' }],
  suggestQty: '6',
  peak: true,
  late: false,
  decidable: true,
  decision: { id: 5, byName: 'Золбоо', charged: ['Сараа'] },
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
};

const PEOPLE = [
  { userId: 7, fullName: 'Сараа', atStake: '80000.00', charged: '5000.00' },
  { userId: 8, fullName: 'Бат', atStake: '80000.00', charged: '0.00' },
];

const OVERSTOCK = {
  nextOffset: null,
  halls: [{ warehouseId: 3, warehouseName: 'Үндсэн заал', count: 2, amount: '180000.00' }],
  rows: [
    {
      warehouseId: 3,
      warehouseName: 'Үндсэн заал',
      productId: 21,
      sku: 'E5',
      name: 'Угаалгын нунтаг',
      unit: 'ш',
      onHand: '90.000',
      soldPerDay: '1.000',
      daysLeft: 90,
      excess: '30.000',
      amount: '150000.00',
      arrivedAt: '2026-11-20T02:00:00.000Z',
      decisionId: null,
      charged: [],
    },
    {
      warehouseId: 3,
      warehouseName: 'Үндсэн заал',
      productId: 22,
      sku: 'F6',
      name: 'Лаа',
      unit: 'ш',
      onHand: '10.000',
      soldPerDay: '0.000',
      daysLeft: null,
      excess: '10.000',
      amount: '30000.00',
      arrivedAt: null,
      decisionId: null,
      charged: [],
    },
  ],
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
    // ADR-0337: a hall's outage in its peak hours, already decided by the floor organiser (ADR-0395).
    expect(screen.getAllByText(s.times.peak).length).toBeGreaterThan(0);
    expect(screen.getByText('Сараа')).toBeInTheDocument();
  });

  it('charges a hall’s outage in tugrik to the person chosen by hand (ADR-0395)', async () => {
    const user = userEvent.setup();
    let sent: unknown = null;
    renderApp(
      '/inventory/stock-outs',
      signedIn(ADMIN_ME, {
        'GET /api/v1/reports/stock-outs': () =>
          json({ ...REPORT, rows: [{ ...ROW, decision: null }] }),
        'GET /api/v1/store-kpi/stock-decisions/people': () => json(PEOPLE),
        'POST /api/v1/store-kpi/stock-decisions': async (request) => {
          sent = await request.json();
          return json({ ids: [9], skipped: 0 });
        },
      }),
    );
    await user.click(await screen.findByRole('button', { name: d.decide }));
    expect(await screen.findByText(/75,000₮/)).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /Бат/ }));
    // A ticked person without an amount is not charged yet.
    expect(screen.getByRole('button', { name: /хасах/ })).toBeDisabled();
    await user.type(screen.getByRole('textbox', { name: /Бат/ }), '8000');
    await user.click(screen.getByRole('button', { name: /8,000₮/ }));
    await waitFor(() =>
      expect(sent).toEqual({
        kind: 'OUTAGE',
        items: [{ warehouseId: 3, productId: 10, outAt: ROW.outAt }],
        charges: [{ userId: 8, amount: '8000' }],
        note: null,
      }),
    );
  });

  it('closes many overstocked products as nobody’s (ADR-0395)', async () => {
    const user = userEvent.setup();
    let sent: unknown = null;
    renderApp(
      '/inventory/stock-outs?view=overstock',
      signedIn(ADMIN_ME, {
        'GET /api/v1/reports/overstock': () => json(OVERSTOCK),
        'POST /api/v1/store-kpi/stock-decisions': async (request) => {
          sent = await request.json();
          return json({ ids: [9, 10], skipped: 0 });
        },
      }),
    );
    expect(await screen.findByText('Угаалгын нунтаг')).toBeInTheDocument();
    expect(screen.getByText(d.overstock.unsold)).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: s.unsent.selectAll }));
    await user.click(screen.getByRole('button', { name: d.nobody }));
    await waitFor(() =>
      expect(sent).toEqual({
        kind: 'OVERSTOCK',
        items: [
          { warehouseId: 3, productId: 21 },
          { warehouseId: 3, productId: 22 },
        ],
        charges: [],
        note: null,
      }),
    );
  });

  it('lists a month’s charges and takes one back (ADR-0395)', async () => {
    const user = userEvent.setup();
    let undone = 0;
    renderApp(
      '/inventory/stock-outs?view=charges&month=2026-12',
      signedIn(ADMIN_ME, {
        'GET /api/v1/store-kpi/stock-decisions': () =>
          json({
            month: '2026-12',
            locked: false,
            people: [{ userId: 8, name: 'Бат', total: '8000.00', count: 1 }],
            rows: [
              {
                id: 9,
                kind: 'OUTAGE',
                warehouseId: 3,
                warehouseName: 'Үндсэн заал',
                productId: 10,
                sku: 'A1',
                productName: 'Сүү 1л',
                outAt: ROW.outAt,
                facts: {},
                note: 'Захиалаагүй',
                decidedAt: '2026-12-10T07:00:00.000Z',
                decidedByName: 'Золбоо',
                charges: [{ userId: 8, name: 'Бат', amount: '8000.00' }],
              },
            ],
          }),
        'POST /api/v1/store-kpi/stock-decisions/9/cancel': () => {
          undone += 1;
          return json({ id: 9 });
        },
      }),
    );
    expect(await screen.findByText('Захиалаагүй')).toBeInTheDocument();
    expect(screen.getAllByText(/8,000₮/)).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: /Сүү 1л/ }));
    await user.click(await screen.findByRole('button', { name: d.list.undo }));
    await waitFor(() => expect(undone).toBe(1));
  });

  it('keeps the money views from a person who may not decide (ADR-0395)', async () => {
    renderApp(
      '/inventory/stock-outs',
      signedIn(
        {
          ...ADMIN_ME,
          permissions: ADMIN_ME.permissions.filter((p) => p !== 'pos.stockouts.charge'),
        },
        {
          'GET /api/v1/reports/stock-outs': () =>
            json({ ...REPORT, rows: [{ ...ROW, decision: null }] }),
        },
      ),
    );
    expect(await screen.findByText('Сүү 1л')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: s.views.overstock })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: d.decide })).not.toBeInTheDocument();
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
    await user.click(screen.getByRole('checkbox', { name: s.unsent.selectAll }));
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
