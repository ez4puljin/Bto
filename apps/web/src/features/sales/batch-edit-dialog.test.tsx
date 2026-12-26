import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { bodyOf, calls, UUID } from '@/test/inventory-fixtures';
import { stubPrinter } from '@/test/printer';
import { json, type Me, renderApp, signedIn } from '@/test/render-app';
import {
  batchProduct,
  batchShare,
  boardRoutes,
  cardOf,
  numberOf,
  OFFICE_ME,
  PIPELINE,
  STAMP,
} from '@/test/sales-fixtures';

type Schemas = components['schemas'];
const { batch: texts } = mn.sales;

const HALL = 'Төв агуулах';
const SPIRITS = 'Архины агуулах';
const CHIPS = 'Чипс 100гр';
const COLA = 'Zero Cola 1.5л';
const TEA = 'Цай 500гр';
const SOAP = 'Dove саван';
const VODKA = 'Архи 0.5л';

/** Orders 31 and 33; the server lists the products by name, Cyrillic before Latin. */
const BATCH: Schemas['SalesBatch'] = {
  id: 77,
  pipelineId: 10,
  pipelineName: PIPELINE.name,
  stageId: 1,
  stageName: 'ХТ Захиалга',
  createdByName: null,
  createdAt: STAMP,
  dissolvedAt: null,
  orders: [31, 33].map((id) => ({
    id,
    number: numberOf(id),
    status: 'PICKING',
    customerName: id === 31 ? 'Номин дэлгүүр' : 'Хан дэлгүүр',
    createdByName: id === 31 ? 'Болормаа' : 'Отгонбаяр',
    total: '20000',
  })),
  warehouses: [
    {
      warehouseId: 1,
      warehouseName: HALL,
      status: 'OPEN',
      pickerNames: [],
      orderIds: [31, 33],
      products: [
        batchProduct(1, TEA, [batchShare(31, 311, '4')]),
        batchProduct(2, CHIPS, [batchShare(31, 312, '5'), batchShare(33, 332, '3')]),
        batchProduct(3, SOAP, [batchShare(33, 333, '6')]),
        batchProduct(4, COLA, [batchShare(31, 314, '12')]),
      ],
    },
    {
      warehouseId: 2,
      warehouseName: SPIRITS,
      status: 'OPEN',
      pickerNames: [],
      orderIds: [33],
      products: [batchProduct(5, VODKA, [batchShare(33, 335, '10')])],
    },
  ],
};
/** «Цай» stands on a shelf, «Чипс» has run out since. */
const shelf = (productId: number, code: string | null): Schemas['SalesBatchPickInfo'] => ({
  productId,
  proposedBinId: code === null ? null : 70 + productId,
  bins: code === null ? [] : [{ id: 70 + productId, code, onHand: '100' }],
});
const SHELVES = {
  1: [shelf(1, 'A-01'), shelf(2, null), shelf(3, 'NOSHELF'), shelf(4, 'NOSHELF')],
  2: [shelf(5, 'NOSHELF')],
};
const IN_SHEET_ORDER = [TEA, SOAP, COLA, CHIPS];

const PICKER: Me = {
  ...OFFICE_ME,
  permissions: [...OFFICE_ME.permissions, 'sales.orders.pick', 'sales.orders.pickLead'],
};

/** The board with the batch on its first stage, and the window opened from the batch's card. */
async function openWindow(kind: Schemas['SalesPipeline']['kind'] = 'SALES') {
  const orders = BATCH.orders.map((order) =>
    cardOf(order.id, {
      status: 'PICKING',
      customerName: order.customerName,
      createdByName: order.createdByName,
      total: order.total,
      batchId: 77,
      batchOrders: 2,
    }),
  );
  const fetchMock = signedIn(
    PICKER,
    boardRoutes({
      'GET /api/v1/sales-pipelines/10': () => json({ ...PIPELINE, kind }),
      'GET /api/v1/sales-pipelines/10/cards': () =>
        json([{ stageId: 1, count: 2, total: '40000', cards: orders }]),
      'GET /api/v1/sales-pipelines/10/authors': () => json([]),
      'GET /api/v1/sales-batches/77': () => json(BATCH),
      'GET /api/v1/sales-batches/77/picks/1/info': () => json(SHELVES[1]),
      'GET /api/v1/sales-batches/77/picks/2/info': () => json(SHELVES[2]),
      'POST /api/v1/sales-batches/77/picks/1/pick': () => json(BATCH),
      'POST /api/v1/sales-batches/77/picks/2/pick': () => json(BATCH),
    }),
  );
  renderApp('/sales/boards', fetchMock);
  const user = userEvent.setup();
  const title = texts.title.replace('{{id}}', '77');
  const card = within(await screen.findByRole('article', { name: title }));
  await user.click(card.getByRole('button', { name: `${texts.edit.open}: ${title}` }));
  const window = await screen.findByRole('dialog', {
    name: texts.edit.title.replace('{{id}}', '77'),
  });
  await within(window).findAllByRole('textbox');
  return { fetchMock, card, window, user };
}

const LABEL = `${texts.edit.picked}: `;
const countOf = (window: HTMLElement, product: string) =>
  within(window).getByRole('textbox', { name: LABEL + product });
const press = (word: 'exclude' | 'restore', product: string) =>
  `${mn.sales.lineEdit[word]}: ${product}`;
/** The window's products, each with the number of its row. */
const listed = (window: HTMLElement) =>
  within(window)
    .getAllByRole('textbox')
    .map((field) => [
      field.closest('tr')?.cells[0]?.textContent,
      field.getAttribute('aria-label')?.replace(LABEL, ''),
    ]);
const picks = (fetchMock: Parameters<typeof calls>[0], warehouseId: number) =>
  calls(fetchMock, 'POST', `/api/v1/sales-batches/77/picks/${warehouseId}/pick`);

describe('«Бараа засах» of a batch (owner 2026-12-26)', () => {
  it('lists a warehouse’s products as its printed sheet does, under the same numbers', async () => {
    const printer = stubPrinter();
    const { card, window, user } = await openWindow();
    expect(listed(window)).toEqual(
      IN_SHEET_ORDER.map((product, index) => [String(index + 1), product]),
    );
    await user.click(within(window).getByRole('button', { name: mn.common.cancel }));
    await waitFor(() => expect(window).not.toBeInTheDocument());
    await user.click(card.getByRole('button', { name: new RegExp(texts.printSheet) }));
    await waitFor(() => expect(printer.printed).toHaveLength(1));
    const paper = printer.printed[0]?.text ?? '';
    const places = IN_SHEET_ORDER.map((product) => paper.indexOf(product));
    expect(places.every((place) => place > 0)).toBe(true);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    printer.restore();
  });

  it('sets a count to 0 with one press and back, and sends what stands there', async () => {
    const { fetchMock, window, user } = await openWindow();
    const chips = countOf(window, CHIPS);
    expect(chips).toHaveValue('8');
    await user.clear(chips);
    await user.type(chips, '6');
    await user.click(within(window).getByRole('button', { name: press('exclude', CHIPS) }));
    expect(chips).toHaveValue('0');
    // Pressed by mistake: the typed count comes back, not the ordered one.
    await user.click(within(window).getByRole('button', { name: press('restore', CHIPS) }));
    expect(chips).toHaveValue('6');
    await user.click(within(window).getByRole('button', { name: press('exclude', COLA) }));
    expect(countOf(window, COLA)).toHaveValue('0');
    expect(
      within(window).getByText(texts.edit.takenOff.replace('{{count}}', '1')),
    ).toBeInTheDocument();
    expect(
      within(window).getByText(texts.edit.otherCount.replace('{{count}}', '1')),
    ).toBeInTheDocument();

    await user.click(within(window).getByRole('button', { name: texts.edit.confirm }));
    // The one warehouse with something typed is confirmed: the window closes.
    await waitFor(() => expect(window).not.toBeInTheDocument());
    const [picked] = picks(fetchMock, 1);
    expect(picked?.headers.get('Idempotency-Key')).toMatch(UUID);
    expect(await bodyOf(picked)).toEqual({
      lines: [
        { lineId: 311, qty: '4', binId: 71 },
        { lineId: 333, qty: '6', binId: 73 },
        { lineId: 314, qty: '0', binId: 74 },
        // Six of eight: the shortage is the last order's. No stock, so no shelf to take it from.
        { lineId: 312, qty: '5', binId: 0 },
        { lineId: 332, qty: '1', binId: 0 },
      ],
    });
    expect(picks(fetchMock, 2)).toHaveLength(0);
  });

  it('keeps the counts of a warehouse while another is confirmed, then turns to it', async () => {
    const { fetchMock, window, user } = await openWindow();
    const tab = (name: string) => within(window).getByRole('button', { name });
    await user.click(tab(SPIRITS));
    await user.clear(countOf(window, VODKA));
    await user.type(countOf(window, VODKA), '9');
    await user.click(tab(HALL));
    await user.click(within(window).getByRole('button', { name: texts.edit.confirm }));
    await waitFor(() => expect(tab(SPIRITS)).toHaveAttribute('aria-pressed', 'true'));
    expect(countOf(window, VODKA)).toHaveValue('9');
    // Enter from its only count goes to «Батлах».
    await user.click(countOf(window, VODKA));
    await user.keyboard('{Enter}');
    expect(within(window).getByRole('button', { name: texts.edit.confirm })).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(window).not.toBeInTheDocument());
    expect(await bodyOf(picks(fetchMock, 2)[0])).toEqual({
      lines: [{ lineId: 335, qty: '9', binId: 75 }],
    });
  });

  it('names each part by its customer, on a transfer board by the employee alone', async () => {
    const named = (name: string) =>
      texts.edit.share
        .replace('{{index}}', '2')
        .replace('{{name}}', name)
        .replace('{{number}}', numberOf(33));
    const sale = await openWindow();
    expect(within(sale.window).getAllByText(named('Хан дэлгүүр'))).toHaveLength(2);
    cleanup();
    const transfer = await openWindow('TRANSFER');
    expect(within(transfer.window).getAllByText(named('Отгонбаяр'))).toHaveLength(2);
    expect(within(transfer.window).queryByText(/дэлгүүр/)).toBeNull();
  });
});
