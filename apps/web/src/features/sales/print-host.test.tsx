import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bodyOf, calls } from '@/test/inventory-fixtures';
import { stubPrinter } from '@/test/printer';
import { json, problem, renderApp, signedIn } from '@/test/render-app';
import { boardRoutes, cardOf, numberOf, OFFICE_ME, orderOf } from '@/test/sales-fixtures';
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
