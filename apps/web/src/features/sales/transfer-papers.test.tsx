import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bodyOf, calls } from '@/test/inventory-fixtures';
import { stubPrinter } from '@/test/printer';
import { json, type Me, renderApp, signedIn } from '@/test/render-app';
import { boardRoutes, cardOf, lineOf, numberOf, OFFICE_ME, orderOf } from '@/test/sales-fixtures';

type Paper = components['schemas']['TransferPaper'];
const T = mn.sales.papers;
const LIST = '/api/v1/printing/transfer-papers';
const TAKE = `${LIST}/take`;
const LEAD: Me = {
  ...OFFICE_ME,
  permissions: [...OFFICE_ME.permissions, 'sales.boards.overview'],
};
const paper = (id: number, over: Partial<Paper> = {}): Paper => ({
  id,
  kind: 'MOVEMENT',
  orderId: 11,
  orderNumber: numberOf(11),
  batchId: null,
  orders: 1,
  pipelineId: 10,
  urgent: false,
  warehouseId: 5,
  warehouseName: 'Архи агуулах',
  hallName: 'Үндсэн заал',
  orderedByName: 'Худалдагч Сараа',
  target: 'WAREHOUSE',
  state: 'lead',
  closed: false,
  createdAt: '2026-12-27T03:00:00.000Z',
  printedAt: null,
  ...over,
});

/** A server that hands a waiting paper out once. */
function server(papers: Paper[]) {
  let now = papers;
  return {
    [`GET ${LIST}`]: (request: Request) =>
      json(
        new URL(request.url).searchParams.has('waiting')
          ? now.filter((one) => !['printed', 'printing', 'taken'].includes(one.state))
          : now,
      ),
    [`POST ${TAKE}`]: async (request: Request) => {
      const { ids } = (await request.clone().json()) as { ids: number[] };
      const mine = now.filter((one) => ids.includes(one.id) && one.state !== 'taken');
      now = now.map((one) => (mine.includes(one) ? { ...one, state: 'taken' as const } : one));
      return json(mine);
    },
    'GET /api/v1/sales-boards/overview': () => json({ pipelines: [], next: [], watch: [] }),
    'GET /api/v1/sales-orders/batch': () => {
      const order = orderOf(cardOf(11, { status: 'PICKING', total: '10000' }));
      return json([
        {
          ...order,
          note: 'Хоёр давхар',
          lines: [
            {
              ...lineOf(1, 5),
              productName: 'Бэлдсэн дарс',
              qtyBase: '6',
              qtyPicked: '4',
            },
            {
              ...lineOf(2, 5),
              productName: 'Дутсан дарс',
              qtyBase: '6',
              qtyPicked: '0',
            },
            { ...lineOf(3, 6), productName: 'Өөр агуулахын ус', qtyPicked: '2' },
          ],
        },
      ]);
    },
  };
}

describe('the hall movements’ papers on the lead’s PC (ADR-0411)', () => {
  let printer: ReturnType<typeof stubPrinter>;
  beforeEach(() => {
    window.localStorage.clear();
    printer = stubPrinter();
  });
  afterEach(() => {
    printer.restore();
    window.localStorage.clear();
  });

  it('prints one warehouse’s papers at a press from above the board', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(
      LEAD,
      boardRoutes(
        server([
          paper(1),
          paper(2, { warehouseId: 6, warehouseName: 'Усны агуулах', state: 'not_ready' }),
        ]),
      ),
    );
    renderApp('/sales/boards?pipeline=10&view=board', fetchMock);
    await user.click(
      await screen.findByRole('button', {
        name: T.printWarehouse.replace('{{warehouse}}', 'Архи агуулах').replace('{{count}}', '1'),
      }),
    );
    await waitFor(() => expect(printer.printed).toHaveLength(1));
    const text = printer.printed[0]?.text ?? '';
    expect(text).toContain(mn.sales.movementPaper.title);
    expect(text).toContain('Архи агуулах → Үндсэн заал');
    expect(text).toContain('Худалдагч Сараа');
    expect(text).toContain('Бэлдсэн дарс');
    expect(text).toContain(mn.sales.movementPaper.ordered.replace('{{qty}}', '6'));
    // Nothing prepared, and another warehouse's goods.
    expect(text).not.toContain('Дутсан дарс');
    expect(text).not.toContain('Өөр агуулахын ус');
    expect(await bodyOf(calls(fetchMock, 'POST', TAKE)[0])).toEqual({ ids: [1] });
  });

  it('shows the lead where every paper stands, and prints a printed one again without taking it', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(
      LEAD,
      boardRoutes(
        server([
          paper(3, { state: 'printed', urgent: true }),
          paper(4, { state: 'failed', kind: 'PICK_LIST' }),
        ]),
      ),
    );
    renderApp('/sales/boards?view=overview', fetchMock);
    const table = await screen.findByRole('table', { name: T.title });
    const [, first, second] = within(table).getAllByRole('row');
    // What needs a hand stands first.
    expect(within(first as HTMLElement).getByText(T.states.failed)).toBeVisible();
    expect(within(second as HTMLElement).getByText(T.states.printed)).toBeVisible();
    await user.click(
      within(second as HTMLElement).getByRole('button', {
        name: T.printAgain.replace('{{number}}', numberOf(11) ?? ''),
      }),
    );
    await waitFor(() => expect(printer.printed).toHaveLength(1));
    expect(printer.printed[0]?.text).toContain(mn.sales.priority.urgent);
    expect(calls(fetchMock, 'POST', TAKE)).toHaveLength(0);
  });

  it('prints by itself, once, on the PC where it is switched on', async () => {
    const user = userEvent.setup();
    const fetchMock = signedIn(LEAD, boardRoutes(server([paper(7)])));
    renderApp('/sales/boards?view=overview', fetchMock);
    await screen.findByText(T.states.lead);
    expect(printer.printed).toHaveLength(0);
    await user.click(screen.getByRole('switch', { name: T.auto }));
    await waitFor(() => expect(printer.printed).toHaveLength(1));
    expect(await screen.findByText(T.states.taken)).toBeVisible();
    await act(async () => {
      await Promise.resolve();
    });
    expect(printer.printed).toHaveLength(1);
    expect(calls(fetchMock, 'POST', TAKE)).toHaveLength(1);
  });

  it('is not for those who do not oversee the boards', async () => {
    const fetchMock = signedIn(OFFICE_ME, boardRoutes(server([paper(1)])));
    renderApp('/sales/boards', fetchMock);
    await screen.findByRole('region', { name: 'ХТ Захиалга' });
    if (!OFFICE_ME.permissions.includes('sales.boards.overview')) {
      expect(calls(fetchMock, 'GET', LIST)).toHaveLength(0);
    }
  });
});
