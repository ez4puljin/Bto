import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bodyOf, calls, UUID } from '@/test/inventory-fixtures';
import { stubPrinter } from '@/test/printer';
import { json, problem, renderApp, signedIn } from '@/test/render-app';
import {
  boardRoutes,
  cardOf,
  liveBoard,
  numberOf,
  OFFICE_ME,
  orderOf,
  PIPELINE,
  stage,
} from '@/test/sales-fixtures';

type Schemas = components['schemas'];
type Handler = (request: Request) => Response | Promise<Response>;

const text = (template: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce(
    (result, [name, value]) => result.replace(`{{${name}}}`, String(value)),
    template,
  );
const { boards } = mn.sales;
/** What a card's foot button is called. */
const nextButton = (stageName: string, id: number) =>
  text(boards.next.label, { stage: stageName, name: numberOf(id) });
const tickOf = (id: number) => text(mn.common.selectRow, { name: numberOf(id) });

const part = (warehouseId: number, warehouseName: string, status: 'OPEN' | 'DONE') => ({
  warehouseId,
  warehouseName,
  status,
  pickerName: null,
});

const SELLING: Schemas['SalesPipeline'] = {
  ...PIPELINE,
  stages: [
    stage(1, 'ХТ Захиалга'),
    stage(2, 'Бэлдэх падаан хэвлэх', { printPickList: true }),
    stage(3, 'Бэлдсэн захиалга'),
    stage(4, 'Баримт хэвлэх', { action: 'SALE', printDeliveryNote: true }),
    stage(5, 'Ачигдсан'),
  ],
};
const ordered = (id: number) => cardOf(id, { status: 'CONFIRMED', total: '10000' });
const columns = (
  cards: Partial<Record<number, Schemas['SalesOrderCard'][]>>,
): Schemas['SalesStageCards'][] =>
  SELLING.stages.map(({ id }) => {
    const own = cards[id] ?? [];
    return { stageId: id, count: own.length, total: '0', cards: own };
  });
const BOARD = columns({
  1: [ordered(15), ordered(14), ordered(13), ordered(12), ordered(11)],
  3: [
    cardOf(32, {
      status: 'PICKING',
      total: '20000',
      picks: [part(1, 'Төв агуулах', 'DONE'), part(2, 'Архины агуулах', 'OPEN')],
    }),
    cardOf(31, {
      status: 'PACKED',
      customerName: 'Хан дэлгүүр',
      total: '50000',
      preparedTotal: '45000',
      picks: [part(1, 'Төв агуулах', 'DONE')],
    }),
  ],
  4: [cardOf(41, { status: 'INVOICED', total: '5000' })],
});

/** The board opened; its requests, what stands on its stages and the user. */
async function openBoard({
  pipeline = SELLING,
  cards = BOARD,
  extra = {},
  me = OFFICE_ME,
}: {
  pipeline?: Schemas['SalesPipeline'];
  cards?: Schemas['SalesStageCards'][];
  extra?: Record<string, Handler>;
  me?: typeof OFFICE_ME;
} = {}) {
  const board = liveBoard(pipeline, cards);
  const fetchMock = signedIn(me, boardRoutes({ ...board.routes, ...extra }));
  renderApp('/sales/boards', fetchMock);
  await screen.findByRole('region', { name: 'ХТ Захиалга' });
  await screen.findAllByRole('article');
  return { board, fetchMock, user: userEvent.setup() };
}

const movesOf = (fetchMock: Parameters<typeof calls>[0], id: number) =>
  calls(fetchMock, 'POST', `/api/v1/sales-orders/${id}/move`);
const standsOn = (stageName: string) =>
  within(screen.getByRole('region', { name: stageName }))
    .queryAllByRole('article')
    .map((card) => card.getAttribute('aria-label'));

/** A request answered when the test says so. */
function held(answer: Handler) {
  const waiting: (() => void)[] = [];
  let open = false;
  return {
    handler: async (request: Request) => {
      if (!open) await new Promise<void>((resolve) => waiting.push(resolve));
      return answer(request);
    },
    release: () => {
      open = true;
      for (const go of waiting) go();
    },
  };
}

describe('sending cards on (ADR-0404)', () => {
  let printer: ReturnType<typeof stubPrinter>;
  beforeEach(() => {
    printer = stubPrinter();
  });
  afterEach(() => printer.restore());

  it('shows an urgent order, its promised hour and that it is late (ADR-0409)', async () => {
    await openBoard({
      cards: columns({
        1: [
          { ...ordered(15), urgent: true, promisedAt: '2020-01-02T04:00:00.000Z', late: true },
          ordered(14),
        ],
      }),
    });
    const { priority } = mn.sales;
    const urgent = await screen.findByRole('article', { name: numberOf(15) });
    expect(within(urgent).getByText(priority.urgent)).toBeVisible();
    expect(within(urgent).getByTitle(`${priority.late}: 2020-01-02 12:00`)).toBeVisible();
    const plain = screen.getByRole('article', { name: numberOf(14) });
    expect(within(plain).queryByText(priority.urgent)).toBeNull();
  });

  it('takes a card to the next stage with one press and prints what the stage prints', async () => {
    let answered = 0;
    const { board, fetchMock, user } = await openBoard({
      extra: {
        // Read once; the reading after the move never comes: the card stands there without it.
        'GET /api/v1/sales-pipelines/10/cards': () =>
          answered++ === 0 ? json(BOARD) : new Promise<Response>(() => undefined),
      },
    });
    await user.click(screen.getByRole('button', { name: nextButton('Бэлдэх падаан хэвлэх', 12) }));
    await waitFor(() => expect(standsOn('Бэлдэх падаан хэвлэх')).toEqual([numberOf(12)]));
    expect(standsOn('ХТ Захиалга')).not.toContain(numberOf(12));
    expect(board.on(2)).toEqual([numberOf(12)]);
    const [moved] = movesOf(fetchMock, 12);
    expect(moved?.headers.get('Idempotency-Key')).toMatch(UUID);
    expect(await bodyOf(moved)).toEqual({ stageId: 2, fromStageId: 1 });
    // Straight to the printer: no dialog to press through.
    await waitFor(() => expect(printer.printed).toHaveLength(1));
    expect(printer.printed[0]?.title).toBe(`${numberOf(12)} · ${mn.sales.printKinds.PICK_LIST}`);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('takes the card back from the message, without printing again', async () => {
    const { board, fetchMock, user } = await openBoard();
    await user.click(screen.getByRole('button', { name: nextButton('Бэлдэх падаан хэвлэх', 12) }));
    const said = text(boards.moved, { number: numberOf(12), stage: 'Бэлдэх падаан хэвлэх' });
    await screen.findByText(said);
    await waitFor(() => expect(printer.printed).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: boards.takeBack }));
    expect(
      await screen.findByText(
        text(boards.movedBack, { number: numberOf(12), stage: 'ХТ Захиалга' }),
      ),
    ).toBeInTheDocument();
    expect(board.on(1)).toContain(numberOf(12));
    expect(await bodyOf(movesOf(fetchMock, 12)[1])).toEqual({ stageId: 1, fromStageId: 2 });
    // One message at a time, and nothing to take back of a card taken back.
    expect(screen.queryByText(said)).toBeNull();
    expect(screen.queryByRole('button', { name: boards.takeBack })).toBeNull();
    expect(printer.printed).toHaveLength(1);
  });

  it('asks before a sale, for what was prepared, and only sells a prepared order', async () => {
    const { board, fetchMock, user } = await openBoard();
    // «Архины агуулах» has not finished: the button waits and says for whom.
    const waits = text(boards.next.waits, { names: 'Архины агуулах' });
    expect(
      screen.getByRole('button', { name: `${nextButton('Баримт хэвлэх', 32)}. ${waits}` }),
    ).toBeDisabled();
    await user.click(screen.getByRole('button', { name: nextButton('Баримт хэвлэх', 31) }));
    const asked = await screen.findByRole('dialog', { name: boards.sell.SALE.title });
    expect(within(asked).getByText('Хан дэлгүүр')).toBeInTheDocument();
    expect(within(asked).getByText('45,000₮')).toBeInTheDocument();
    await user.click(within(asked).getByRole('button', { name: mn.common.cancel }));
    await waitFor(() => expect(asked).not.toBeInTheDocument());
    expect(movesOf(fetchMock, 31)).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: nextButton('Баримт хэвлэх', 31) }));
    // The yes has the focus: Enter sells and prints.
    expect(
      await screen.findByRole('button', { name: boards.sell.SALE.confirmPrint }),
    ).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(board.on(4)).toContain(numberOf(31)));
    await waitFor(() => expect(printer.printed).toHaveLength(1));
    expect(printer.printed[0]?.title).toBe(
      `${numberOf(31)} · ${mn.sales.printKinds.DELIVERY_NOTE}`,
    );
    // A sale is not taken back with a press.
    expect(screen.queryByRole('button', { name: boards.takeBack })).toBeNull();
  });

  it('sends a sold card on without a question', async () => {
    const { board, user } = await openBoard();
    await user.click(screen.getByRole('button', { name: nextButton('Ачигдсан', 41) }));
    await waitFor(() => expect(board.on(5)).toEqual([numberOf(41)]));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says why a card stayed until it is closed, and lets it go on', async () => {
    const refusal = { number: numberOf(12), stage: 'Бэлдсэн захиалга' };
    let refuses = true;
    const board = liveBoard(SELLING, BOARD);
    const fetchMock = signedIn(
      OFFICE_ME,
      boardRoutes({
        ...board.routes,
        'POST /api/v1/sales-orders/12/move': (request) =>
          refuses ? problem('STAGE_CHANGED', 409, refusal) : board.move(12)(request),
      }),
    );
    renderApp('/sales/boards', fetchMock);
    const user = userEvent.setup();
    const press = async () =>
      user.click(
        await screen.findByRole('button', { name: nextButton('Бэлдэх падаан хэвлэх', 12) }),
      );
    await press();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(`${numberOf(12)} · Номин дэлгүүр: `);
    expect(alert).toHaveTextContent(text(mn.errors.STAGE_CHANGED, refusal));
    expect(standsOn('ХТ Захиалга')).toContain(numberOf(12));
    expect(printer.printed).toHaveLength(0);
    await user.click(within(alert).getByRole('button', { name: mn.common.close }));
    expect(screen.queryByRole('alert')).toBeNull();
    // Pressed again: the same step, so the same key.
    refuses = false;
    await press();
    await waitFor(() => expect(board.on(2)).toEqual([numberOf(12)]));
    const [first, second] = movesOf(fetchMock, 12);
    expect(second?.headers.get('Idempotency-Key')).toBe(first?.headers.get('Idempotency-Key'));
  });
});

describe('several cards at once (ADR-0404)', () => {
  let printer: ReturnType<typeof stubPrinter>;
  beforeEach(() => {
    printer = stubPrinter();
  });
  afterEach(() => printer.restore());
  const bar = () => screen.getByRole('region', { name: mn.common.selection });

  it('moves the ticked cards together, prints them on one printout and takes them back', async () => {
    const { board, user } = await openBoard();
    for (const id of [11, 13, 14])
      await user.click(screen.getByRole('checkbox', { name: tickOf(id) }));
    expect(within(bar()).getByText(text(mn.common.selected, { count: 3 }))).toBeInTheDocument();
    expect(within(bar()).getByText('30,000₮')).toBeInTheDocument();
    await user.click(within(bar()).getByRole('button', { name: 'Бэлдэх падаан хэвлэх' }));
    await screen.findByText(text(boards.movedMany, { count: 3, stage: 'Бэлдэх падаан хэвлэх' }));
    expect(new Set(board.on(2))).toEqual(new Set([14, 13, 11].map(numberOf)));
    expect(board.on(1)).toEqual([15, 12].map(numberOf));
    // Moved away, nothing is ticked any more.
    expect(screen.queryByRole('region', { name: mn.common.selection })).toBeNull();
    await waitFor(() => expect(printer.printed).toHaveLength(1));
    // In the order they stood on the board.
    const sheets = printer.printed[0]?.text ?? '';
    const places = [14, 13, 11].map((id) => sheets.indexOf(numberOf(id)));
    expect(places.every((place) => place >= 0)).toBe(true);
    expect(places).toEqual([...places].sort((a, b) => a - b));

    await user.click(screen.getByRole('button', { name: boards.takeBack }));
    await screen.findByText(text(boards.movedBackMany, { count: 3, stage: 'ХТ Захиалга' }));
    expect(board.on(2)).toEqual([]);
    expect(board.on(1)).toHaveLength(5);
  });

  it('ticks a whole stage, and starts anew on another stage', async () => {
    const { user } = await openBoard();
    await user.click(
      screen.getByRole('checkbox', { name: text(boards.ticked.all, { stage: 'ХТ Захиалга' }) }),
    );
    expect(within(bar()).getByText(text(mn.common.selected, { count: 5 }))).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: tickOf(41) }));
    expect(within(bar()).getByText(text(mn.common.selected, { count: 1 }))).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: tickOf(11) })).not.toBeChecked();
    await user.click(within(bar()).getByRole('button', { name: mn.common.clearSelection }));
    expect(screen.queryByRole('region', { name: mn.common.selection })).toBeNull();
  });

  it('sells those that are prepared and leaves the others, saying how many', async () => {
    const { board, fetchMock, user } = await openBoard();
    for (const id of [31, 32]) await user.click(screen.getByRole('checkbox', { name: tickOf(id) }));
    await user.click(within(bar()).getByRole('button', { name: 'Баримт хэвлэх' }));
    const asked = await screen.findByRole('dialog', { name: boards.sell.SALE.title });
    expect(within(asked).getByText('45,000₮')).toBeInTheDocument();
    expect(within(asked).getByText(text(boards.sell.staying, { count: 1 }))).toBeInTheDocument();
    await user.click(within(asked).getByRole('button', { name: boards.sell.SALE.confirmPrint }));
    await waitFor(() => expect(board.on(4)).toContain(numberOf(31)));
    expect(movesOf(fetchMock, 32)).toHaveLength(0);
    // It stays ticked where it stands.
    expect(await screen.findByRole('checkbox', { name: tickOf(32) })).toBeChecked();
  });

  it('counts them on their way and stops the rest when told to', async () => {
    const board = liveBoard(SELLING, BOARD);
    const gates = Object.entries(board.routes)
      .filter(([route]) => route.endsWith('/move'))
      .map(([route, answer]) => [route, held(answer)] as const);
    const fetchMock = signedIn(
      OFFICE_ME,
      boardRoutes({
        ...board.routes,
        ...Object.fromEntries(gates.map(([route, gate]) => [route, gate.handler])),
      }),
    );
    renderApp('/sales/boards', fetchMock);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('checkbox', {
        name: text(boards.ticked.all, { stage: 'ХТ Захиалга' }),
      }),
    );
    await user.click(within(bar()).getByRole('button', { name: 'Бэлдэх падаан хэвлэх' }));
    expect(
      await within(bar()).findByText(text(boards.ticked.progress, { done: 0, total: 5 })),
    ).toBeInTheDocument();
    await user.click(within(bar()).getByRole('button', { name: boards.ticked.stop }));
    act(() => {
      for (const [, gate] of gates) gate.release();
    });
    // Three were on their way already.
    await screen.findByText(text(boards.movedMany, { count: 3, stage: 'Бэлдэх падаан хэвлэх' }));
    expect(board.on(2)).toHaveLength(3);
    expect(board.on(1)).toEqual([12, 11].map(numberOf));
    expect(within(bar()).getByText(text(mn.common.selected, { count: 2 }))).toBeInTheDocument();
  });

  it('drops one of the ticked cards with all of them', async () => {
    const { board, user } = await openBoard();
    for (const id of [11, 12]) await user.click(screen.getByRole('checkbox', { name: tickOf(id) }));
    const dataTransfer = { setData: () => undefined, getData: () => '' };
    fireEvent.dragStart(screen.getByRole('article', { name: numberOf(12) }), { dataTransfer });
    fireEvent.drop(screen.getByRole('region', { name: 'Бэлдэх падаан хэвлэх' }), { dataTransfer });
    await waitFor(() => expect(board.on(2)).toHaveLength(2));
    expect(board.on(1)).toHaveLength(3);
    // One printout, as from their bar.
    await waitFor(() => expect(printer.printed).toHaveLength(1));
  });
});

describe('a batch on the board (ADR-0280)', () => {
  let printer: ReturnType<typeof stubPrinter>;
  beforeEach(() => {
    printer = stubPrinter();
  });
  afterEach(() => printer.restore());

  it('opens its orders, lets one out, and is sold as one', async () => {
    const cards = [31, 33].map((id) =>
      cardOf(id, {
        status: 'PACKED',
        total: '20000',
        batchId: 77,
        picks: [part(1, 'Төв агуулах', 'DONE')],
      }),
    );
    const batch: Schemas['SalesBatch'] = {
      id: 77,
      pipelineId: 10,
      pipelineName: null,
      stageId: 4,
      stageName: null,
      createdByName: null,
      createdAt: '2026-12-26T06:00:00Z',
      dissolvedAt: null,
      orders: [],
      warehouses: [],
    };
    const { fetchMock, user } = await openBoard({
      cards: columns({ 3: cards }),
      extra: {
        ...Object.fromEntries(
          cards.map((card) => [`GET /api/v1/sales-orders/${card.id}`, () => json(orderOf(card))]),
        ),
        'POST /api/v1/sales-batches/77/remove': () => json(batch),
        'POST /api/v1/sales-batches/77/move': () =>
          json({ batch, print: ['DELIVERY_NOTE'], orderIds: [31, 33] }),
      },
    });
    const name = text(mn.sales.batch.title, { id: 77 });
    const shown = () => within(screen.getByRole('article', { name }));
    await user.click(
      shown().getByRole('button', { name: `${mn.sales.batch.remove}: ${numberOf(31)}` }),
    );
    const removals = () => calls(fetchMock, 'POST', '/api/v1/sales-batches/77/remove');
    await waitFor(() => expect(removals()).toHaveLength(1));
    expect(await bodyOf(removals()[0])).toEqual({ orderId: 31 });
    // The cross stands on a row that opens its order: it does only its own.
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(shown().getByRole('button', { name: numberOf(33) }));
    await screen.findByRole('dialog', { name: numberOf(33) });
    await user.click(screen.getByRole('button', { name: mn.common.close }));

    await user.click(
      shown().getByRole('button', {
        name: text(boards.next.label, { stage: 'Баримт хэвлэх', name }),
      }),
    );
    const asked = await screen.findByRole('dialog', { name: boards.sell.SALE.title });
    await user.click(within(asked).getByRole('button', { name: boards.sell.SALE.confirmPrint }));
    const moves = () => calls(fetchMock, 'POST', '/api/v1/sales-batches/77/move');
    await waitFor(() => expect(moves()).toHaveLength(1));
    expect(await bodyOf(moves()[0])).toEqual({ stageId: 4, fromStageId: 3 });
    await waitFor(() => expect(printer.printed).toHaveLength(1));
  });
});

describe('a draft and the stage that confirms orders (ADR-0129, 2026-12-26)', () => {
  const pipeline: Schemas['SalesPipeline'] = {
    ...SELLING,
    stages: [
      stage(1, 'ХТ Захиалга'),
      stage(2, 'Нярав хяналт', { action: 'CONFIRM' }),
      stage(3, 'Бэлдэх захиалга'),
      stage(4, 'Бэлдсэн захиалга', { action: 'PICK' }),
      stage(5, 'Баримт хэвлэх', { action: 'SALE' }),
    ],
  };
  const debt = { amount: '250000', oldestDueDate: '2026-10-01' };
  const lead = {
    ...OFFICE_ME,
    permissions: [...OFFICE_ME.permissions, 'sales.orders.moveAny' as const],
  };
  const open = (me = lead) =>
    openBoard({
      me,
      pipeline,
      cards: columns({
        1: [cardOf(12, { customerOverdue: debt }), cardOf(11)],
        4: [cardOf(41)],
      }),
    });

  it('is confirmed past that stage: reminded of a debt, not taken back', async () => {
    const { board, user } = await open();
    await user.click(screen.getByRole('button', { name: `${boards.move}: ${numberOf(12)}` }));
    await user.click(await screen.findByRole('menuitem', { name: 'Бэлдэх захиалга' }));
    await screen.findByText(text(boards.moved, { number: numberOf(12), stage: 'Бэлдэх захиалга' }));
    expect(board.on(3)).toEqual([numberOf(12)]);
    expect(
      screen.getByText(text(mn.sales.overdue.confirmed, { amount: '250,000₮' })),
    ).toBeInTheDocument();
    // Its goods are reserved now: that is more than a card's place.
    expect(screen.queryByRole('button', { name: boards.takeBack })).toBeNull();
  });

  it('goes back to be confirmed from the stage before the sale', async () => {
    const { board, user } = await open();
    const why = text(boards.next.unconfirmed, { stage: 'Нярав хяналт' });
    expect(screen.queryByRole('button', { name: nextButton('Баримт хэвлэх', 41) })).toBeNull();
    await user.click(
      screen.getByRole('button', { name: `${nextButton('Нярав хяналт', 41)}. ${why}` }),
    );
    await waitFor(() => expect(board.on(2)).toEqual([numberOf(41)]));
    // Confirmed, it goes on as any other.
    expect(
      await screen.findByRole('button', { name: nextButton('Бэлдэх захиалга', 41) }),
    ).toBeEnabled();
  });

  it('goes back from the bar of the ticked cards too', async () => {
    const { board, user } = await open();
    await user.click(screen.getByRole('checkbox', { name: tickOf(41) }));
    const bar = screen.getByRole('region', { name: mn.common.selection });
    await user.click(within(bar).getByRole('button', { name: 'Нярав хяналт' }));
    await waitFor(() => expect(board.on(2)).toEqual([numberOf(41)]));
  });

  it('only waits there for who may not jump stages', async () => {
    await open(OFFICE_ME);
    expect(
      screen.getByRole('button', {
        name: `${nextButton('Баримт хэвлэх', 41)}. ${boards.next.notPrepared}`,
      }),
    ).toBeDisabled();
  });
});

describe('two VAT receipts side by side (ADR-0302)', () => {
  it('offers both, and asks the organisation before its own', async () => {
    const printer = stubPrinter();
    const pipeline: Schemas['SalesPipeline'] = {
      ...SELLING,
      stages: [
        ...SELLING.stages.slice(0, 3),
        stage(4, 'Бай/РД борлуулалт', {
          action: 'SALE',
          printDeliveryNote: true,
          ebarimt: true,
          ebarimtBuyer: 'ORGANIZATION',
        }),
        stage(5, 'Бэлэн НӨАТ-тэй', { action: 'SALE', printDeliveryNote: true, ebarimt: true }),
      ],
    };
    const { board, fetchMock, user } = await openBoard({
      pipeline,
      cards: BOARD.map((column) =>
        column.stageId === 4 ? { ...column, count: 0, cards: [] } : column,
      ),
      extra: {
        'GET /api/v1/sales-orders/ebarimt-buyer': () =>
          json({ no: '6554432', tin: '27800012345', name: 'Хан ХХК', vatPayer: true }),
      },
    });
    expect(
      screen.getByRole('button', { name: nextButton('Бэлэн НӨАТ-тэй', 31) }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: nextButton('Бай/РД борлуулалт', 31) }));
    const asked = await screen.findByRole('dialog', { name: boards.orgReceipt.title });
    await user.type(within(asked).getByLabelText(boards.orgReceipt.regNo), '6554432{Enter}');
    await within(asked).findByText(
      text(boards.orgReceipt.found, { name: 'Хан ХХК', tin: '27800012345' }),
    );
    await user.click(within(asked).getByRole('button', { name: boards.orgReceipt.confirm }));
    await waitFor(() => expect(board.on(4)).toEqual([numberOf(31)]));
    expect(await bodyOf(movesOf(fetchMock, 31)[0])).toEqual({
      stageId: 4,
      fromStageId: 3,
      ebarimtBuyerNo: '6554432',
    });
    printer.restore();
  });
});
