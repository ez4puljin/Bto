import { cleanup, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import { ORDER_STATUSES } from '@tugeel/shared/sales';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { bodyOf, calls, list, UUID } from '@/test/inventory-fixtures';
import { stubPrinter } from '@/test/printer';
import { findSidebar, json, renderApp, signedIn } from '@/test/render-app';
import {
  boardRoutes,
  CARDS,
  liveBoard,
  OFFICE_ME,
  ORDER,
  PIPELINE,
  STAMP,
} from '@/test/sales-fixtures';

type Schemas = components['schemas'];
const PAPER_KEY = 'tugeel.printFormat.v1';

const unfinished = (count: number) => mn.sales.work.unfinished.replace('{{count}}', String(count));
const queryOf = (request: Request | undefined) =>
  Object.fromEntries(new URL(request?.url ?? 'http://x/').searchParams);

/** The pipeline with its second stage called «Хоосон», printing nothing. */
const withEmptyStage: Schemas['SalesPipeline'] = {
  ...PIPELINE,
  stages: PIPELINE.stages.map((entry) =>
    entry.id === 2 ? { ...entry, name: 'Хоосон', printPickList: false } : entry,
  ),
};
const unfoldEmpty = `${mn.sales.work.unfoldStage.replace('{{name}}', 'Хоосон')} (0)`;

describe('warehouse sales page', () => {
  it('shows the pipelines as tabs, the stage totals, cards and «+» where it may', async () => {
    renderApp('/sales/boards', signedIn(OFFICE_ME, boardRoutes()));
    expect(
      within(await findSidebar()).getByRole('link', { name: mn.nav.salesWarehouse }),
    ).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Бөөний борлуулалт' })).toBeInTheDocument();
    await screen.findByRole('region', { name: 'Нярав Хяналт' });
    // Each with its unfinished orders, nothing beside one that has none (ADR-0404).
    const tabs = screen.getByRole('navigation', { name: mn.sales.work.boards });
    const [shown, other] = within(tabs).getAllByRole('button');
    expect(shown).toHaveAttribute('aria-current', 'page');
    await waitFor(() => expect(shown).toHaveTextContent(`Бөөний борлуулалт2${unfinished(2)}`));
    expect(other).not.toHaveAttribute('aria-current');
    expect(other).toHaveTextContent(/^Орон нутаг$/);
    const confirmed = screen.getByRole('region', { name: 'Нярав Хяналт' });
    expect(await within(confirmed).findAllByText('72,000₮')).toHaveLength(2);
    expect(within(confirmed).getByText('20261015_0006')).toBeInTheDocument();
    expect(screen.getByText(mn.sales.work.count.replace('{{count}}', '3'))).toBeInTheDocument();
    // «+» on the stage without an action only.
    const first = screen.getByRole('region', { name: 'ХТ Захиалга' });
    expect(
      within(first).getByRole('button', { name: `${mn.sales.work.addHere}: ХТ Захиалга` }),
    ).toBeInTheDocument();
    expect(
      within(confirmed).queryByRole('button', { name: `${mn.sales.work.addHere}: Нярав Хяналт` }),
    ).toBeNull();
    // The reserving stage is tinted and marked «Нөөцлөнө» with its hint; a plain one is not.
    expect(confirmed).toHaveAttribute('data-action', 'CONFIRM');
    expect(confirmed).toHaveClass('bg-info-soft');
    expect(
      within(confirmed).getByLabelText(
        `${mn.sales.stageMarks.CONFIRM}: ${mn.sales.stageActionHints.CONFIRM}`,
      ),
    ).toBeInTheDocument();
    expect(first).toHaveClass('bg-fill/60');
    expect(within(first).queryByText(mn.sales.stageMarks.CONFIRM)).toBeNull();
    // Every card: how it is paid and who entered it (ADR-0058).
    expect(within(first).getByText(mn.sales.paymentMethods.CREDIT)).toBeInTheDocument();
    expect(within(confirmed).getByText(mn.sales.paymentMethods.CASH)).toBeInTheDocument();
    expect(
      within(first).getByTitle(
        `${mn.sales.work.cardCreatedBy.replace('{{name}}', 'Оффис Сараа')} · ${mn.sales.channels.ADMIN}`,
      ),
    ).toBeInTheDocument();
  });

  it('opens the boards as a list on the left in place of the tabs, and remembers it', async () => {
    const fetchMock = signedIn(OFFICE_ME, boardRoutes());
    const { router } = renderApp('/sales/boards', fetchMock);
    const user = userEvent.setup();
    await screen.findByRole('navigation', { name: mn.sales.work.boards });
    await user.click(screen.getByRole('button', { name: mn.sales.work.showPanel }));
    const panel = screen.getByRole('navigation', { name: mn.sales.work.panel });
    expect(screen.queryByRole('navigation', { name: mn.sales.work.boards })).toBeNull();
    expect(
      await within(panel).findByRole('button', { name: /^Бөөний борлуулалт.*2 захиалга$/ }),
    ).toHaveAttribute('aria-current', 'page');
    await user.click(within(panel).getByRole('button', { name: 'Орон нутаг' }));
    await waitFor(() => expect(router.state.location.search).toContain('pipeline=11'));
    cleanup();
    renderApp('/sales/boards', fetchMock);
    const kept = await screen.findByRole('navigation', { name: mn.sales.work.panel });
    expect(within(kept).getByRole('button', { name: 'Орон нутаг' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('folds a stage without orders and opens it with the card dropped on it', async () => {
    const pipeline = withEmptyStage;
    const board = liveBoard(pipeline, [
      CARDS[0]!,
      { stageId: 2, count: 0, total: '0', cards: [] },
      ...CARDS.slice(2),
    ]);
    const fetchMock = signedIn(OFFICE_ME, boardRoutes(board.routes));
    renderApp('/sales/boards', fetchMock);
    await screen.findByRole('button', { name: unfoldEmpty });
    const region = screen.getByRole('region', { name: 'Хоосон' });
    expect(region).toHaveAttribute('data-folded', 'true');
    expect(screen.getByRole('region', { name: 'ХТ Захиалга' })).not.toHaveAttribute('data-folded');
    // A card is dropped onto the strip as onto an open column.
    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? '',
    };
    fireEvent.dragStart(screen.getByRole('article', { name: '20261015_0005' }), { dataTransfer });
    const over = createEvent.dragOver(region, { dataTransfer });
    fireEvent(region, over);
    expect(over.defaultPrevented).toBe(true);
    fireEvent.drop(region, { dataTransfer });
    expect(
      await within(region).findByRole('article', { name: '20261015_0005' }),
    ).toBeInTheDocument();
    expect(region).not.toHaveAttribute('data-folded');
    expect(calls(fetchMock, 'POST', '/api/v1/sales-orders/5/move')).toHaveLength(1);
  });

  it('remembers a stage opened by hand until its menu folds it', async () => {
    const fetchMock = signedIn(
      OFFICE_ME,
      boardRoutes({
        'GET /api/v1/sales-pipelines/10': () => json(withEmptyStage),
        'GET /api/v1/sales-pipelines/10/cards': () =>
          json([CARDS[0], { stageId: 2, count: 0, total: '0', cards: [] }, ...CARDS.slice(2)]),
      }),
    );
    renderApp('/sales/boards', fetchMock);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: unfoldEmpty }));
    expect(screen.getByRole('region', { name: 'Хоосон' })).not.toHaveAttribute('data-folded');
    cleanup();
    renderApp('/sales/boards', fetchMock);
    const menuName = mn.sales.work.stageMenu.replace('{{name}}', 'Хоосон');
    await screen.findByRole('article', { name: '20261015_0005' });
    await user.click(screen.getByRole('button', { name: menuName }));
    await user.click(await screen.findByRole('menuitem', { name: mn.sales.work.foldStage }));
    expect(await screen.findByRole('button', { name: unfoldEmpty })).toBeInTheDocument();
  });

  it('moves a card through its menu with a key and offers the stage’s documents', async () => {
    const printer = stubPrinter();
    const fetchMock = signedIn(
      OFFICE_ME,
      boardRoutes({
        'POST /api/v1/sales-orders/5/move': () =>
          json({
            order: { ...ORDER, id: 5, status: 'CONFIRMED', stageId: 2 },
            print: ['PICK_LIST'],
          }),
      }),
    );
    renderApp('/sales/boards', fetchMock);
    const user = userEvent.setup();
    const first = await screen.findByRole('region', { name: 'ХТ Захиалга' });
    await user.click(
      await within(first).findByRole('button', { name: `${mn.sales.boards.move}: 20261015_0005` }),
    );
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: 'Бэлдэх' })).toBeNull();
    await user.click(within(menu).getByRole('menuitem', { name: 'Нярав Хяналт' }));
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/sales-orders/5/move')).toHaveLength(1),
    );
    const [moved] = calls(fetchMock, 'POST', '/api/v1/sales-orders/5/move');
    expect(moved?.headers.get('Idempotency-Key')).toMatch(UUID);
    expect(await bodyOf(moved)).toEqual({ stageId: 2, fromStageId: 1 });
    const dialog = await screen.findByRole('dialog', { name: mn.sales.boards.printTitle });
    const paper = within(dialog).getByRole('tablist', { name: mn.sales.print.paper });
    expect(within(paper).getByRole('tab', { name: mn.sales.print.formats.A4 })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await user.click(within(paper).getByRole('tab', { name: mn.sales.print.formats.MM80 }));
    await user.click(within(dialog).getByRole('button', { name: mn.sales.printKinds.PICK_LIST }));
    expect(localStorage.getItem(PAPER_KEY)).toBe('80mm');
    // Its only document: the dialog is done, the paper prints over the board (ADR-0404).
    await waitFor(() => expect(printer.printed).toHaveLength(1));
    expect(dialog).not.toBeInTheDocument();
    expect(printer.printed[0]).toMatchObject({
      title: `20261015_0005 · ${mn.sales.printKinds.PICK_LIST}`,
      format: 'MM80',
    });
    const printed = calls(fetchMock, 'POST', '/api/v1/sales-orders/pick-lists-printed');
    expect(await bodyOf(printed[0])).toEqual({ orderIds: [5] });
    printer.restore();
  });

  it('sorts a stage, prints its cards and archives the finished ones from its menu', async () => {
    localStorage.setItem(PAPER_KEY, '80mm');
    const printer = stubPrinter();
    const fetchMock = signedIn(
      OFFICE_ME,
      boardRoutes({
        'PUT /api/v1/sales-stages/1/sort': () => json(PIPELINE),
        'POST /api/v1/sales-stages/4/archive-cards': () => json({ archived: 1 }),
      }),
    );
    renderApp('/sales/boards', fetchMock);
    const user = userEvent.setup();
    const stageMenu = async (name: string) => {
      await user.click(
        await screen.findByRole('button', {
          name: mn.sales.work.stageMenu.replace('{{name}}', name),
        }),
      );
      return screen.findByRole('menu');
    };
    // Sort: the stage's own order, for everyone.
    await stageMenu('ХТ Захиалга');
    await user.click(
      await screen.findByRole('menuitemradio', { name: mn.sales.cardSorts.DELIVERY }),
    );
    await waitFor(() =>
      expect(calls(fetchMock, 'PUT', '/api/v1/sales-stages/1/sort')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/sales-stages/1/sort')[0])).toEqual({
      sort: 'DELIVERY',
    });
    // Print: the delivery note leaves the draft out.
    await user.click(
      within(await stageMenu('Нярав Хяналт')).getByRole('menuitem', {
        name: mn.sales.work.printAll,
      }),
    );
    const printing = await screen.findByRole('dialog', {
      name: mn.sales.work.printTitle.replace('{{name}}', 'Нярав Хяналт'),
    });
    await user.click(
      within(printing).getByRole('tab', { name: mn.sales.printKinds.DELIVERY_NOTE }),
    );
    expect(
      within(printing).getByRole('tab', { name: mn.sales.print.formats.MM80 }),
    ).toHaveAttribute('aria-selected', 'true');
    await user.click(
      within(printing).getByRole('button', { name: mn.sales.work.print.replace('{{count}}', '1') }),
    );
    await waitFor(() => expect(printer.printed).toHaveLength(1));
    expect(printer.printed[0]).toMatchObject({
      title: `20261015_0006 · ${mn.sales.printKinds.DELIVERY_NOTE}`,
      format: 'MM80',
    });
    // Archive the orders of «Цуцалсан» after a question; the stage itself only in the settings.
    const menu = await stageMenu('Цуцалсан');
    expect(within(menu).queryByRole('menuitem', { name: mn.sales.work.archiveStage })).toBeNull();
    await user.click(within(menu).getByRole('menuitem', { name: mn.sales.work.archiveAll }));
    const confirm = await screen.findByRole('dialog', {
      name: mn.sales.work.archiveAllTitle.replace('{{name}}', 'Цуцалсан'),
    });
    await user.click(within(confirm).getByRole('button', { name: mn.sales.boards.archive }));
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/sales-stages/4/archive-cards')).toHaveLength(1),
    );
    expect(
      await screen.findByText(mn.sales.work.archivedCards.replace('{{count}}', '1')),
    ).toBeInTheDocument();
    printer.restore();
  });

  it('opens an order in its panel, prints on this computer’s paper and archives it', async () => {
    const printer = stubPrinter();
    const fetchMock = signedIn(
      OFFICE_ME,
      boardRoutes({
        'POST /api/v1/sales-orders/7/archive': () => json({ ...ORDER, archivedAt: STAMP }),
      }),
    );
    renderApp('/sales/boards', fetchMock);
    const user = userEvent.setup();
    const cancelled = await screen.findByRole('region', { name: 'Цуцалсан' });
    await user.click(await within(cancelled).findByRole('button', { name: '20261015_0007' }));
    const panel = await screen.findByRole('dialog', { name: '20261015_0007' });
    // The sections (ADR-0059); «Бэлтгэх» only for pickers of a confirmed order.
    const sections = within(panel).getByRole('tablist', { name: mn.sales.panel.sections });
    expect(
      within(sections)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual([
      mn.sales.panel.tabs.overview,
      mn.sales.panel.tabs.products,
      mn.sales.panel.tabs.activity,
    ]);
    // «Мэдээлэл» stands in «Ерөнхий» since the owner's request of 2026-12-08.
    expect(within(panel).getByText('Мөрөн, 3-р баг')).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: mn.sales.printKinds.PICK_LIST }));
    await waitFor(() => expect(printer.printed).toHaveLength(1));
    expect(printer.printed[0]?.format).toBe('A4');
    await user.click(within(panel).getByRole('button', { name: mn.sales.panel.more }));
    await user.click(await screen.findByRole('menuitem', { name: mn.sales.work.archive }));
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/sales-orders/7/archive')).toHaveLength(1),
    );
    printer.restore();
  });

  it('creates an order in a stage from its «+» and opens it on its products', async () => {
    const created: Schemas['SalesOrderDetail'] = {
      ...ORDER,
      id: 8,
      number: '20261015_0008',
      status: 'DRAFT',
      stageId: 1,
      stageName: 'ХТ Захиалга',
      cancelledAt: null,
      cancelReason: null,
      lines: [],
    };
    const fetchMock = signedIn(
      OFFICE_ME,
      boardRoutes({
        'GET /api/v1/customers': () =>
          list([
            {
              id: 9,
              code: '1001',
              kind: 'COMPANY',
              name: 'Номин дэлгүүр',
              regNo: null,
              tin: null,
              phone: null,
              status: 'ACTIVE',
              creditHold: false,
            },
          ]),
        'POST /api/v1/sales-orders': () => json(created, 201),
        'GET /api/v1/sales-orders/8': () => json(created),
      }),
    );
    renderApp('/sales/boards', fetchMock);
    const user = userEvent.setup();
    const first = await screen.findByRole('region', { name: 'ХТ Захиалга' });
    await user.click(
      within(first).getByRole('button', { name: `${mn.sales.work.addHere}: ХТ Захиалга` }),
    );
    const dialog = await screen.findByRole('dialog', { name: mn.sales.create.title });
    expect(
      await within(dialog).findByText(mn.sales.order.stageFixed.replace('{{name}}', 'ХТ Захиалга')),
    ).toBeInTheDocument();
    await user.type(
      within(dialog).getByPlaceholderText(mn.partners.customerPicker.search),
      'номин',
    );
    await user.click(await within(dialog).findByRole('button', { name: /Номин дэлгүүр/ }));
    await user.click(within(dialog).getByRole('button', { name: mn.sales.create.create }));
    await waitFor(() => expect(calls(fetchMock, 'POST', '/api/v1/sales-orders')).toHaveLength(1));
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/sales-orders')[0])).toMatchObject({
      customerId: 9,
      pipelineId: 10,
      stageId: 1,
      paymentMethod: 'CASH',
      lines: [],
    });
    const panel = await screen.findByRole('dialog', { name: '20261015_0008' });
    expect(within(panel).getByRole('tab', { name: mn.sales.panel.tabs.products })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('filters the cards and shows the list view, remembered for the user', async () => {
    const fetchMock = signedIn(OFFICE_ME, boardRoutes());
    renderApp('/sales/boards', fetchMock);
    const user = userEvent.setup();
    await screen.findByRole('region', { name: 'ХТ Захиалга' });
    await user.click(screen.getByRole('button', { name: mn.sales.filters.menu }));
    await user.click(await screen.findByRole('menuitem', { name: mn.sales.filters.fields.mine }));
    await waitFor(() =>
      expect(
        calls(fetchMock, 'GET', '/api/v1/sales-pipelines/10/cards').some(
          (request) => queryOf(request).mine === 'true',
        ),
      ).toBe(true),
    );
    expect(
      screen.getByRole('button', {
        name: mn.sales.filters.clear.replace('{{name}}', mn.sales.filters.fields.mine),
      }),
    ).toBeInTheDocument();
    // «Харуулах» → «Жагсаалтаар».
    await user.click(screen.getByRole('button', { name: mn.sales.work.display }));
    await user.click(await screen.findByRole('menuitemradio', { name: mn.sales.work.views.LIST }));
    expect(await screen.findByRole('button', { name: '20261015_0005' })).toBeInTheDocument();
    expect(
      screen.getByRole('columnheader', { name: mn.sales.work.columns.payment }),
    ).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: mn.sales.paymentMethods.CREDIT })).toBeInTheDocument();
    const listed = calls(fetchMock, 'GET', '/api/v1/sales-orders').at(-1);
    expect(queryOf(listed)).toMatchObject({ pipeline: '10', mine: 'true', archived: 'exclude' });
    expect(localStorage.getItem(`tugeel.salesWork.v1:${OFFICE_ME.id}`)).toContain('"view":"LIST"');
  });

  it('opens the list view for the old orders address', async () => {
    renderApp('/sales/orders', signedIn(OFFICE_ME, boardRoutes()));
    expect(await screen.findByRole('button', { name: '20261015_0005' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: mn.sales.work.scope })).toHaveValue('PIPELINE');
  });

  it('keeps the list’s filters in the URL, offers every status and opens a row on a click', async () => {
    const fetchMock = signedIn(
      OFFICE_ME,
      boardRoutes({
        'GET /api/v1/sales-orders/5': () =>
          json({ ...ORDER, id: 5, number: '20261015_0005', status: 'DRAFT' }),
      }),
    );
    const { router } = renderApp('/sales/boards?view=list', fetchMock);
    const user = userEvent.setup();
    expect(await screen.findByRole('button', { name: '20261015_0005' })).toBeInTheDocument();
    // Every status an order can have, invoiced ones too (ADR-0066).
    const status = screen.getByRole('combobox', { name: mn.sales.order.status });
    expect(within(status).getAllByRole('option')).toHaveLength(ORDER_STATUSES.length + 1);
    await user.selectOptions(status, 'INVOICED');
    await waitFor(() => expect(router.state.location.search).toContain('status=INVOICED'));
    await waitFor(() =>
      expect(queryOf(calls(fetchMock, 'GET', '/api/v1/sales-orders').at(-1))).toMatchObject({
        status: 'INVOICED',
      }),
    );
    // A click beside the number opens the order too.
    await user.click(screen.getByRole('cell', { name: mn.sales.paymentMethods.CREDIT }));
    expect(await screen.findByRole('dialog', { name: '20261015_0005' })).toBeInTheDocument();
    // The URL names the open order by its number.
    await waitFor(() => expect(router.state.location.search).toContain('order=20261015_0005'));
  });

  it('opens a stage’s other cards as the list narrowed to that stage', async () => {
    const fetchMock = signedIn(
      OFFICE_ME,
      boardRoutes({
        'GET /api/v1/sales-pipelines/10/cards': () =>
          json([{ ...CARDS[0]!, count: 3 }, ...CARDS.slice(1)]),
      }),
    );
    const { router } = renderApp('/sales/boards', fetchMock);
    const user = userEvent.setup();
    const first = await screen.findByRole('region', { name: 'ХТ Захиалга' });
    await user.click(
      await within(first).findByRole('button', {
        name: mn.sales.boards.more.replace('{{count}}', '2'),
      }),
    );
    await waitFor(() => expect(router.state.location.search).toContain('view=list'));
    expect(router.state.location.search).toContain('lstage=1');
    expect(await screen.findByRole('combobox', { name: mn.sales.boards.stage })).toHaveValue('1');
    await waitFor(() =>
      expect(queryOf(calls(fetchMock, 'GET', '/api/v1/sales-orders').at(-1))).toMatchObject({
        pipeline: '10',
        stageId: '1',
      }),
    );
  });

  it('opens a card on a click anywhere on it', async () => {
    renderApp('/sales/boards', signedIn(OFFICE_ME, boardRoutes()));
    const user = userEvent.setup();
    const cancelled = await screen.findByRole('region', { name: 'Цуцалсан' });
    await user.click(await within(cancelled).findByText('Номин дэлгүүр'));
    expect(await screen.findByRole('dialog', { name: '20261015_0007' })).toBeInTheDocument();
  });

  it('shows a reader the empty state when no pipeline is open to them', async () => {
    renderApp(
      '/sales/boards',
      signedIn(OFFICE_ME, { ...boardRoutes(), 'GET /api/v1/sales-boards': () => json([]) }),
    );
    expect(await screen.findByText(mn.sales.work.empty)).toBeInTheDocument();
  });
});
