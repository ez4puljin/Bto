import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bodyOf, calls } from '@/test/inventory-fixtures';
import { stubPrinter } from '@/test/printer';
import { json, problem, renderApp, signedIn } from '@/test/render-app';
import { boardRoutes, cardOf, lineOf, numberOf, OFFICE_ME, orderOf } from '@/test/sales-fixtures';
import { printOrders, reprintOrder } from './print-jobs';

type Extra = Parameters<typeof boardRoutes>[0];
const PICK_LISTS = '/api/v1/sales-orders/pick-lists-printed';
const priced = (id: number) => orderOf(cardOf(id, { status: 'CONFIRMED', total: '10000' }));

/** Any page of the shell: the printing goes on whichever page asked for it. */
async function openShell(extra: Extra = {}) {
  const fetchMock = signedIn(OFFICE_ME, boardRoutes(extra));
  renderApp('/sales/boards', fetchMock);
  await screen.findByRole('region', { name: 'ХТ Захиалга' });
  return fetchMock;
}

describe('printing over the page (ADR-0404)', () => {
  let printer: ReturnType<typeof stubPrinter>;
  beforeEach(() => {
    printer = stubPrinter();
  });
  afterEach(() => printer.restore());

  it('prints one job after another and tells the server of the pick lists alone', async () => {
    const fetchMock = await openShell();
    const title = document.title;
    act(() => {
      printOrders('PICK_LIST', [11, 12], 'A4');
      printOrders('DELIVERY_NOTE', [13], 'MM80');
    });
    await waitFor(() => expect(printer.printed).toHaveLength(2));
    const [lists, note] = printer.printed;
    expect(lists).toMatchObject({
      title: `${mn.sales.print.batchTitle.replace('{{count}}', '2')} · ${mn.sales.printKinds.PICK_LIST}`,
      format: 'A4',
    });
    expect(lists?.text).toContain(numberOf(11));
    expect(lists?.text).toContain(numberOf(12));
    expect(note).toMatchObject({ format: 'MM80' });
    expect(note?.text).toContain(numberOf(13));
    const told = calls(fetchMock, 'POST', PICK_LISTS);
    expect(told).toHaveLength(1);
    expect(await bodyOf(told[0])).toEqual({ orderIds: [11, 12] });
    // Nothing is left behind on the page.
    await waitFor(() => expect(document.querySelector('[data-print-job]')).toBeNull());
    expect(document.title).toBe(title);
  });

  it('leaves the drafts out of a delivery note, and says so when nothing is left', async () => {
    await openShell({
      'GET /api/v1/sales-orders/batch': (request) =>
        json(
          (new URL(request.url).searchParams.get('ids') ?? '')
            .split(',')
            .map((id) => (id === '11' ? orderOf(cardOf(11)) : priced(Number.parseInt(id, 10)))),
        ),
    });
    act(() => printOrders('DELIVERY_NOTE', [11, 12], 'A4'));
    await waitFor(() => expect(printer.printed).toHaveLength(1));
    expect(printer.printed[0]?.text).not.toContain(numberOf(11));
    act(() => printOrders('DELIVERY_NOTE', [11], 'A4'));
    expect(await screen.findByText(mn.sales.work.printDraftsSkipped)).toBeInTheDocument();
    expect(printer.printed).toHaveLength(1);
  });

  it('says what went wrong and prints once it can be read', async () => {
    let answers = false;
    await openShell({
      'GET /api/v1/sales-orders/batch': () =>
        answers ? json([priced(11)]) : problem('INTERNAL_ERROR', 500),
    });
    act(() => printOrders('PICK_LIST', [11], 'A4'));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(mn.errors.INTERNAL_ERROR);
    expect(printer.printed).toHaveLength(0);
    answers = true;
    await userEvent.setup().click(within(alert).getByRole('button', { name: mn.common.retry }));
    await waitFor(() => expect(printer.printed).toHaveLength(1));
  });

  it('prints a sales document again from what was prepared (ADR-0313)', async () => {
    const fetchMock = await openShell({
      'POST /api/v1/sales-orders/11/reprint': () => json(priced(11)),
    });
    act(() => reprintOrder(11, 'A4'));
    await waitFor(() => expect(printer.printed).toHaveLength(1));
    expect(calls(fetchMock, 'GET', '/api/v1/sales-orders/batch')).toHaveLength(0);
  });
});

const PRINT = 'POST /api/v1/printing/pick-lists';
const W = mn.sales.print.warehousePrinters;
/** The order's goods stand in two warehouses, as on a third of the real pick lists. */
const twoWarehouses = (id: number) => ({
  ...orderOf(cardOf(id)),
  lines: [lineOf(1, 4, { productName: 'Архи' }), lineOf(2, 5, { productName: 'Ундаа' })],
});
const slip = (jobId: number, warehouseId: number, warehouseName: string) => ({
  jobId,
  warehouseId,
  warehouseName,
  stationName: `${warehouseName} 80 мм`,
  orderIds: [11],
});
const jobIs = (status: string) => () =>
  json({ id: 1, status, error: status === 'failed' ? 'PRINTER_OFFLINE' : null, labels: 1 });

describe('pick lists on the warehouses’ own printers (ADR-0410)', () => {
  let printer: ReturnType<typeof stubPrinter>;
  beforeEach(() => {
    printer = stubPrinter();
  });
  afterEach(() => printer.restore());

  it('sends an 80 mm pick list there and opens no print dialog', async () => {
    const fetchMock = await openShell({
      [PRINT]: () => json({ jobs: [slip(1, 4, 'Архи'), slip(2, 5, 'Ундаа')], left: [] }, 201),
      'GET /api/v1/print-jobs/1': jobIs('done'),
      'GET /api/v1/print-jobs/2': jobIs('done'),
    });
    act(() => printOrders('PICK_LIST', [11], 'MM80'));
    expect(
      await screen.findByText(W.sent.replace('{{warehouses}}', 'Архи, Ундаа')),
    ).toBeInTheDocument();
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/printing/pick-lists')[0])).toEqual({
      orderIds: [11],
    });
    await waitFor(() => expect(calls(fetchMock, 'POST', PICK_LISTS)).toHaveLength(1));
    expect(await bodyOf(calls(fetchMock, 'POST', PICK_LISTS)[0])).toEqual({ orderIds: [11] });
    expect(printer.printed).toHaveLength(0);
    expect(screen.queryByText(W.sending)).not.toBeInTheDocument();
  });

  it('prints here only the part whose printer is not ready or did not print', async () => {
    const fetchMock = await openShell({
      'GET /api/v1/sales-orders/batch': () => json([twoWarehouses(11)]),
      [PRINT]: () =>
        json(
          {
            jobs: [slip(1, 4, 'Архи')],
            left: [{ warehouseId: 5, warehouseName: 'Ундаа', reason: 'not_ready', orderIds: [11] }],
          },
          201,
        ),
      'GET /api/v1/print-jobs/1': jobIs('done'),
    });
    act(() => printOrders('PICK_LIST', [11], 'MM80'));
    expect(await screen.findByText(W.here.replace('{{warehouses}}', 'Ундаа'))).toBeInTheDocument();
    await waitFor(() => expect(printer.printed).toHaveLength(1));
    expect(printer.printed[0]?.text).toContain('Ундаа');
    expect(printer.printed[0]?.text).not.toContain('Архи');
    // The server is told once, by the paper that ends the printout.
    expect(calls(fetchMock, 'POST', PICK_LISTS)).toHaveLength(1);
  });

  it('prints a failed slip here', async () => {
    await openShell({
      'GET /api/v1/sales-orders/batch': () => json([twoWarehouses(11)]),
      [PRINT]: () => json({ jobs: [slip(1, 4, 'Архи'), slip(2, 5, 'Ундаа')], left: [] }, 201),
      'GET /api/v1/print-jobs/1': jobIs('failed'),
      'GET /api/v1/print-jobs/2': jobIs('done'),
    });
    act(() => printOrders('PICK_LIST', [11], 'MM80'));
    await waitFor(() => expect(printer.printed).toHaveLength(1));
    expect(printer.printed[0]?.text).toContain('Архи');
    expect(printer.printed[0]?.text).not.toContain('Ундаа');
  });

  it('prints everything here without such printers, and when the server cannot be asked', async () => {
    let answers = true;
    await openShell({
      'GET /api/v1/sales-orders/batch': () => json([twoWarehouses(11)]),
      [PRINT]: () =>
        answers
          ? json(
              {
                jobs: [],
                left: [
                  { warehouseId: 4, warehouseName: 'Архи', reason: 'no_printer', orderIds: [11] },
                  { warehouseId: 5, warehouseName: 'Ундаа', reason: 'no_printer', orderIds: [11] },
                ],
              },
              201,
            )
          : problem('INTERNAL_ERROR', 500),
    });
    act(() => printOrders('PICK_LIST', [11], 'MM80'));
    await waitFor(() => expect(printer.printed).toHaveLength(1));
    answers = false;
    act(() => printOrders('PICK_LIST', [11], 'MM80'));
    await waitFor(() => expect(printer.printed).toHaveLength(2));
    for (const paper of printer.printed) {
      expect(paper.text).toContain('Архи');
      expect(paper.text).toContain('Ундаа');
    }
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('asks no printer for A4 or a sales document', async () => {
    const fetchMock = await openShell({
      'GET /api/v1/sales-orders/batch': () => json([priced(11)]),
    });
    act(() => {
      printOrders('PICK_LIST', [11], 'A4');
      printOrders('DELIVERY_NOTE', [11], 'MM80');
    });
    await waitFor(() => expect(printer.printed).toHaveLength(2));
    expect(calls(fetchMock, 'POST', '/api/v1/printing/pick-lists')).toHaveLength(0);
  });
});

describe('without the shell', () => {
  it('opens the printable page in a new tab', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    printOrders('PICK_LIST', [11], 'A4');
    printOrders('DELIVERY_NOTE', [11, 12], 'MM80');
    expect(open.mock.calls.map(([address]) => address)).toEqual([
      '/sales/orders/11/print/PICK_LIST?format=a4',
      '/sales/print/DELIVERY_NOTE?ids=11,12&format=80mm',
    ]);
    open.mockRestore();
  });
});
