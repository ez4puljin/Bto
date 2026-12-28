import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { businessDate } from '@tugeel/shared/time';
import { describe, expect, it } from 'vitest';
import { shiftDay } from '@/lib/calendar';
import {
  BOX_LINE,
  bodyOf,
  calls,
  COLA,
  DRAFT,
  UUID,
  WAREHOUSE_ME,
  WH1,
  warehouses,
} from '@/test/inventory-fixtures';
import { json, renderApp, signedIn } from '@/test/render-app';

type Schemas = components['schemas'];

const text = mn.inventory.receipt.arrival;
const fill = (template: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce(
    (result, [key, value]) => result.replaceAll(`{{${key}}}`, String(value)),
    template,
  );
const TODAY = businessDate();
const LATER = shiftDay(TODAY, 5);
const COLA_BOXES = `${COLA.name} (${BOX_LINE.unitName})`;

const awaited = (id: number, fields: Partial<Schemas['ReceiptLine']> = {}) =>
  ({
    ...BOX_LINE,
    id,
    enteredQty: '10',
    awaited: true,
    expectedOn: TODAY,
    ...fields,
  }) satisfies Schemas['ReceiptLine'];
const RICE = awaited(2, { productId: 11, productSku: '11', productName: 'Будаа', unitName: 'ш' });

const waiting = (fields: Partial<Schemas['AwaitedReceipt']> = {}): Schemas['AwaitedReceipt'] => ({
  receiptId: 5,
  number: 'R-20261228-0005',
  supplierId: 3,
  supplierName: 'МСМ ХХК',
  note: null,
  expectedOn: TODAY,
  createdByName: 'Нярав Дорж',
  lines: [awaited(1), RICE],
  ...fields,
});

const POSTED: Schemas['ReceiptDetail'] = {
  ...DRAFT,
  number: 'R-20261228-0005',
  status: 'POSTED',
  costingStatus: 'PENDING',
  effectiveDate: TODAY,
  expectedOn: TODAY,
  warehouses: [{ id: WH1.id, name: WH1.name }],
  lines: [awaited(1), RICE],
};

const routes = (list: Schemas['AwaitedReceipt'][]) => ({
  'GET /api/v1/warehouses': warehouses,
  'GET /api/v1/receipts/awaited': () => json(list),
  'POST /api/v1/receipts/5/arrive': () => json(POSTED),
  'POST /api/v1/receipts/5/postpone': () => json(POSTED),
});

describe('goods that arrive later (ADR-0421)', () => {
  it('lists the due receipts open, the later ones folded, and confirms what came', async () => {
    const fetchMock = signedIn(
      WAREHOUSE_ME,
      routes([
        waiting(),
        waiting({
          receiptId: 6,
          number: 'R-20261228-0006',
          supplierName: 'Талх ХХК',
          expectedOn: LATER,
          lines: [awaited(9, { productName: 'Гурил', expectedOn: LATER })],
        }),
      ]),
    );
    renderApp('/inventory/arrivals', fetchMock);
    const user = userEvent.setup();
    const due = within(await screen.findByRole('region', { name: 'МСМ ХХК' }));
    expect(due.getByText(text.today)).toBeInTheDocument();
    expect(due.getByRole('link', { name: 'R-20261228-0005' })).toHaveAttribute(
      'href',
      '/inventory/receipts/5',
    );
    const later = within(screen.getByRole('region', { name: 'Талх ХХК' }));
    expect(later.getByText(fill(text.on, { date: LATER }))).toBeInTheDocument();
    expect(later.queryByText('Гурил')).toBeNull();

    // Everything is ticked and whole: one press confirms the truck.
    await user.click(due.getByRole('button', { name: fill(text.confirm, { count: 2 }) }));
    const dialog = within(await screen.findByRole('dialog', { name: text.confirmTitle }));
    await user.click(dialog.getByRole('button', { name: text.confirmAction }));
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/receipts/5/arrive')).toHaveLength(1),
    );
    const [request] = calls(fetchMock, 'POST', '/api/v1/receipts/5/arrive');
    expect(await bodyOf(request)).toEqual({ lines: [{ lineId: 1 }, { lineId: 2 }] });
    expect(request!.headers.get('Idempotency-Key')).toMatch(UUID);
  });

  it('asks the day of the rest when a part came, and refuses more than is awaited', async () => {
    const fetchMock = signedIn(WAREHOUSE_ME, routes([waiting()]));
    renderApp('/inventory/arrivals', fetchMock);
    const user = userEvent.setup();
    const card = within(await screen.findByRole('region', { name: 'МСМ ХХК' }));
    await user.click(
      card.getByRole('checkbox', { name: fill(text.selectLine, { product: 'Будаа (ш)' }) }),
    );
    const came = card.getByLabelText(fill(text.cameOf, { product: COLA_BOXES }));
    await user.clear(came);
    await user.type(came, '11');
    expect(card.getByText(text.badQty)).toBeInTheDocument();
    const confirm = card.getByRole('button', { name: fill(text.confirm, { count: 1 }) });
    expect(confirm).toBeDisabled();
    await user.clear(came);
    await user.type(came, '4');
    await user.click(confirm);

    const dialog = within(await screen.findByRole('dialog', { name: text.confirmTitle }));
    expect(
      dialog.getByText(
        fill(text.partLine, { product: COLA.name, rest: 6, unit: BOX_LINE.unitName }),
      ),
    ).toBeInTheDocument();
    const go = dialog.getByRole('button', { name: text.confirmAction });
    expect(go).toBeDisabled();
    await user.type(dialog.getByLabelText(text.restOn), LATER);
    await user.click(go);
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/receipts/5/arrive')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/receipts/5/arrive')[0])).toEqual({
      lines: [{ lineId: 1, enteredQty: '4' }],
      restExpectedOn: LATER,
    });
  });

  it('puts only the ticked goods off, to a day from today on', async () => {
    const fetchMock = signedIn(WAREHOUSE_ME, routes([waiting()]));
    renderApp('/inventory/arrivals', fetchMock);
    const user = userEvent.setup();
    const card = within(await screen.findByRole('region', { name: 'МСМ ХХК' }));
    await user.click(
      card.getByRole('checkbox', { name: fill(text.selectLine, { product: COLA_BOXES }) }),
    );
    await user.click(card.getByRole('button', { name: text.postpone }));
    const dialog = within(await screen.findByRole('dialog', { name: text.postponeTitle }));
    const go = dialog.getByRole('button', { name: text.postpone });
    const day = dialog.getByLabelText(text.newDay);
    await user.type(day, shiftDay(TODAY, -1));
    expect(go).toBeDisabled();
    await user.clear(day);
    await user.type(day, LATER);
    await user.type(dialog.getByLabelText(text.reason), 'Машин саатсан');
    await user.click(go);
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/receipts/5/postpone')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/receipts/5/postpone')[0])).toEqual({
      lineIds: [2],
      expectedOn: LATER,
      reason: 'Машин саатсан',
    });
  });

  it('shows the awaited goods on the posted receipt, with its history', async () => {
    renderApp(
      '/inventory/receipts/5',
      signedIn(WAREHOUSE_ME, {
        ...routes([]),
        'GET /api/v1/receipts/5': () =>
          json({
            ...POSTED,
            revisions: [
              {
                revision: 1,
                reason: null,
                createdAt: '2026-12-28T02:00:00.000Z',
                createdByName: 'Нярав Дорж',
                changes: [
                  {
                    kind: 'POSTPONED',
                    productSku: '11',
                    productName: 'Будаа',
                    unitName: 'ш',
                    warehouseName: WH1.name,
                    warehouseNameBefore: null,
                    qtyBefore: null,
                    qtyAfter: '10 ш',
                    priceBefore: null,
                    priceAfter: null,
                    noteBefore: '2026-12-28',
                    noteAfter: '2026-12-30',
                  },
                ],
              },
            ],
          } satisfies Schemas['ReceiptDetail']),
      }),
    );
    const card = within(await screen.findByRole('region', { name: text.title }));
    expect(card.getByText('Будаа')).toBeInTheDocument();
    expect(card.getByText(text.today)).toBeInTheDocument();
    expect(
      await screen.findByText(
        fill(mn.inventory.revision.postponed, {
          product: 'Будаа (11)',
          qty: '10 ш',
          before: '2026-12-28',
          after: '2026-12-30',
        }),
      ),
    ).toBeInTheDocument();
  });

  it('takes the day on a draft and asks for it before confirming', async () => {
    let draft: Schemas['ReceiptDetail'] = {
      ...DRAFT,
      warehouses: [{ id: WH1.id, name: WH1.name }],
      lines: [BOX_LINE],
    };
    const fetchMock = signedIn(WAREHOUSE_ME, {
      ...routes([]),
      'GET /api/v1/receipts/5': () => json(draft),
      'PATCH /api/v1/receipts/5': () => {
        draft = { ...draft, expectedOn: LATER };
        return json(draft);
      },
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('checkbox', { name: text.later }));
    const post = screen.getByRole('button', { name: new RegExp(`^${mn.inventory.receipt.post}`) });
    await user.click(post);
    expect(await screen.findByText(mn.validation.required)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();

    await user.type(screen.getByLabelText(text.expectedOn), LATER);
    await waitFor(() => expect(calls(fetchMock, 'PATCH', '/api/v1/receipts/5')).toHaveLength(1));
    expect(await bodyOf(calls(fetchMock, 'PATCH', '/api/v1/receipts/5')[0])).toEqual({
      expectedOn: LATER,
    });
    await user.click(post);
    expect(
      await screen.findByText(fill(text.postDescription, { date: LATER })),
    ).toBeInTheDocument();
  });
});
