import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { bodyOf, calls } from '@/test/inventory-fixtures';
import { stubPrinter } from '@/test/printer';
import { json, renderApp, signedIn } from '@/test/render-app';
import {
  boardRoutes,
  cardOf,
  numberOf,
  OFFICE_ME,
  orderOf,
  PIPELINE,
  ROW,
  stage,
  summary,
  TREE,
} from '@/test/sales-fixtures';

type Schemas = components['schemas'];
type Routes = Parameters<typeof boardRoutes>[0];
const { boards, batch: batchTexts, work } = mn.sales;

const HALL = 'Супермаркетын заал';
/** Beside the sales board 10: the transfer board 11, where the halls' own staff order. */
const HALLS: Schemas['SalesPipeline'] = {
  ...PIPELINE,
  id: 11,
  name: 'Агуулах → Заал',
  kind: 'TRANSFER',
  stages: [
    stage(1, 'Худалдагчийн захиалга'),
    stage(2, 'Бэлдсэн захиалга'),
    stage(3, 'Хөдөлгөөний баримт', { action: 'TRANSFER', printDeliveryNote: true }),
  ],
};
const ordered = (id: number, fields: Partial<Schemas['SalesOrderCard']> = {}) =>
  cardOf(id, {
    status: 'CONFIRMED',
    customerName: HALL,
    createdByName: 'Отгонбаяр',
    total: '10000',
    ...fields,
  });
const columns = (
  cards: Partial<Record<number, Schemas['SalesOrderCard'][]>>,
): Schemas['SalesStageCards'][] =>
  HALLS.stages.map(({ id }) => {
    const own = cards[id] ?? [];
    return { stageId: id, count: own.length, total: '0', cards: own };
  });
const DEBT = { amount: '250000', oldestDueDate: '2026-10-01' };
const BOARD = columns({
  1: [ordered(12, { createdByName: 'Болормаа', customerOverdue: DEBT }), ordered(11)],
});

/** A warehouse's part of an order. */
const part = (warehouseId: number, warehouseName: string, status: 'OPEN' | 'DONE') => ({
  warehouseId,
  warehouseName,
  status,
  pickerName: null,
});
const BATCH: Schemas['SalesBatch'] = {
  id: 77,
  pipelineId: 11,
  pipelineName: null,
  stageId: 3,
  stageName: null,
  createdByName: null,
  createdAt: '2026-12-26T06:00:00Z',
  dissolvedAt: null,
  orders: [],
  warehouses: [],
};
const BATCH_NAME = batchTexts.title.replace('{{id}}', '77');
const nextOfBatch = (stageName: string) =>
  boards.next.label.replace('{{stage}}', stageName).replace('{{name}}', BATCH_NAME);

async function openBoard(extra: Routes = {}, search = '', me = OFFICE_ME) {
  const fetchMock = signedIn(
    me,
    boardRoutes({
      'GET /api/v1/sales-boards': () =>
        json([
          {
            ...TREE[0]!,
            pipelines: [
              summary(10, PIPELINE.name),
              { ...summary(11, HALLS.name), kind: 'TRANSFER' as const },
            ],
          },
        ]),
      'GET /api/v1/sales-pipelines/11': () => json(HALLS),
      'GET /api/v1/sales-pipelines/11/cards': () => json(BOARD),
      'GET /api/v1/sales-pipelines/11/authors': () =>
        json([
          { id: 7, name: 'Болормаа', orders: 1 },
          { id: 8, name: 'Отгонбаяр', orders: 1 },
          { id: 9, name: 'Сарангэрэл', orders: 0 },
        ]),
      ...extra,
    }),
  );
  const { router } = renderApp(`/sales/boards?pipeline=11${search}`, fetchMock);
  await screen.findAllByRole('article');
  const asked = (pipelineId: number) =>
    Object.fromEntries(
      new URL(
        calls(fetchMock, 'GET', `/api/v1/sales-pipelines/${pipelineId}/cards`).at(-1)?.url ??
          'http://none/',
      ).searchParams,
    );
  return { fetchMock, asked, router, user: userEvent.setup() };
}
const pill = () => screen.findByRole('combobox', { name: work.author });
const offered = (select: HTMLElement) =>
  within(select)
    .getAllByRole('option')
    .map((option) => option.textContent);

describe('a transfer board (owner 2026-12-26)', () => {
  it('is narrowed by who entered the orders, and another board is not', async () => {
    const { asked, router, user } = await openBoard();
    const select = await pill();
    await within(select).findByRole('option', { name: 'Отгонбаяр (1)' });
    // Whoever has nothing on the board is not offered there; the list finds their archived ones.
    expect(offered(select)).toEqual([work.allAuthors, 'Болормаа (1)', 'Отгонбаяр (1)']);
    await user.selectOptions(select, 'Отгонбаяр (1)');
    await waitFor(() => expect(asked(11)).toEqual({ createdById: '8' }));
    expect(router.state.location.search).toBe('?pipeline=11&a=8');
    await user.click(screen.getByRole('button', { name: work.display }));
    await user.click(await screen.findByRole('menuitemradio', { name: work.views.LIST }));
    expect(offered(await pill())).toContain('Сарангэрэл');
    expect(await pill()).toHaveValue('8');

    const tabs = screen.getByRole('navigation', { name: work.boards });
    await user.click(within(tabs).getByRole('button', { name: new RegExp(PIPELINE.name) }));
    await waitFor(() => expect(router.state.location.search).toContain('pipeline=10'));
    expect(router.state.location.search).not.toContain('a=8');
    expect(screen.queryByRole('combobox', { name: work.author })).toBeNull();
  });

  it('says that it is narrowed when the chosen employee is not one of its own', async () => {
    const { asked } = await openBoard({}, '&a=99');
    const select = await pill();
    expect(asked(11)).toEqual({ createdById: '99' });
    await within(select).findByRole('option', { name: 'Отгонбаяр (1)' });
    expect(within(select).getByRole('option', { name: work.author })).toHaveProperty(
      'selected',
      true,
    );
  });

  it('names the employee on its cards, nothing of the customer', async () => {
    await openBoard();
    const card = screen.getByRole('article', { name: numberOf(12) });
    expect(within(card).getByText('Болормаа')).toBeInTheDocument();
    expect(card).not.toHaveTextContent(HALL);
    // A hall owes nothing.
    expect(within(card).queryByRole('img', { name: /250,000/ })).toBeNull();
    expect(screen.getByPlaceholderText(work.searchNumber)).toBeInTheDocument();
  });

  it('names the employee in its list and in the open order', async () => {
    const row = { ...ROW, id: 11, number: numberOf(11), pipelineId: 11, customerName: HALL };
    const { user } = await openBoard({
      'GET /api/v1/sales-orders': () => json({ data: [row], nextCursor: null, total: 1 }),
      'GET /api/v1/sales-orders/11': () =>
        json({
          ...orderOf(ordered(11)),
          pipelineId: 11,
          pipelineName: HALLS.name,
          stageId: 1,
          createdByName: row.createdByName,
        }),
    });
    await user.click(screen.getByRole('button', { name: work.display }));
    await user.click(await screen.findByRole('menuitemradio', { name: work.views.LIST }));
    const open = await screen.findByRole('button', { name: numberOf(11) });
    expect(screen.getByRole('columnheader', { name: work.columns.createdBy })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: work.columns.customer })).toBeNull();
    expect(screen.getByRole('cell', { name: 'Оффис Сараа' })).toBeInTheDocument();
    expect(screen.queryByText(HALL)).toBeNull();
    await user.click(open);
    const panel = await screen.findByRole('dialog', { name: numberOf(11) });
    const head = panel.querySelector<HTMLElement>('[data-slot=sheet-header]');
    expect(await within(head!).findByText('Оффис Сараа')).toBeInTheDocument();
    expect(head).not.toHaveTextContent(HALL);
  });

  it('tells how many orders of a batch go along unseen', async () => {
    const printer = stubPrinter();
    const packed = { status: 'PACKED' as const, picks: [part(1, 'Төв агуулах', 'DONE')] };
    const cards = [31, 33].map((id) =>
      ordered(id, { ...packed, batchId: 77, batchRest: [packed, packed, packed] }),
    );
    const { fetchMock, user } = await openBoard(
      {
        'GET /api/v1/sales-pipelines/11/cards': () => json(columns({ 2: cards })),
        'POST /api/v1/sales-batches/77/move': () =>
          json({ batch: BATCH, print: ['DELIVERY_NOTE'], orderIds: [31, 32, 33, 34, 35] }),
      },
      '&a=8',
    );
    const shown = screen.getByRole('article', { name: BATCH_NAME });
    const all = batchTexts.orders.replace('{{count}}', '5');
    expect(within(shown).getByText(all)).toBeInTheDocument();
    expect(
      within(shown).getByText(batchTexts.hidden.replace('{{count}}', '3')),
    ).toBeInTheDocument();
    // The two orders' sum is not the batch's.
    expect(shown).not.toHaveTextContent('20,000₮');
    await user.click(
      within(shown).getByRole('button', { name: nextOfBatch('Хөдөлгөөний баримт') }),
    );
    const asked = await screen.findByRole('dialog', { name: boards.sell.TRANSFER.title });
    expect(within(asked).getByText(work.count.replace('{{count}}', '5'))).toBeInTheDocument();
    expect(
      within(asked).getByText(batchTexts.hiddenToo.replace('{{count}}', '3')),
    ).toBeInTheDocument();
    expect(asked).not.toHaveTextContent('₮');
    await user.click(
      within(asked).getByRole('button', { name: boards.sell.TRANSFER.confirmPrint }),
    );
    const moves = () => calls(fetchMock, 'POST', '/api/v1/sales-batches/77/move');
    await waitFor(() => expect(moves()).toHaveLength(1));
    expect(await bodyOf(moves()[0])).toEqual({ stageId: 3, fromStageId: 2 });
    await waitFor(() => expect(printer.printed).toHaveLength(1));
    printer.restore();
  });

  it('tells how far the whole batch is, whoever is chosen', async () => {
    const theirs = ordered(31, {
      status: 'PACKED',
      batchId: 77,
      picks: [part(1, 'Төв агуулах', 'DONE')],
      batchRest: [
        {
          status: 'PICKING',
          picks: [part(1, 'Төв агуулах', 'OPEN'), part(2, 'Архины агуулах', 'OPEN')],
        },
      ],
    });
    await openBoard(
      { 'GET /api/v1/sales-pipelines/11/cards': () => json(columns({ 2: [theirs] })) },
      '&a=8',
      { ...OFFICE_ME, permissions: [...OFFICE_ME.permissions, 'sales.orders.pick'] },
    );
    const shown = within(screen.getByRole('article', { name: BATCH_NAME }));
    const warehouse = (name: string) => shown.getByText(name).closest('li');
    expect(warehouse('Төв агуулах')).toHaveTextContent(mn.sales.pick.card.PICKING);
    expect(warehouse('Архины агуулах')).toHaveTextContent(mn.sales.pick.card.OPEN);
    // There are counts to confirm, and the goods wait for them.
    expect(
      shown.getByRole('button', { name: `${batchTexts.edit.open}: ${BATCH_NAME}` }),
    ).toBeInTheDocument();
    const waits = boards.next.waits.replace('{{names}}', 'Төв агуулах, Архины агуулах');
    expect(
      shown.getByRole('button', { name: `${nextOfBatch('Хөдөлгөөний баримт')}. ${waits}` }),
    ).toBeDisabled();
  });

  it.each(['OPEN', 'DONE'] as const)(
    'takes a batch back only when nothing confirmed would open: an unseen part %s',
    async (status) => {
      const picking: Schemas['SalesPipeline'] = {
        ...HALLS,
        stages: HALLS.stages.map((entry) =>
          entry.id === 1 ? { ...entry, action: 'PICK' } : entry,
        ),
      };
      const theirs = ordered(31, {
        status: 'PICKING',
        batchId: 77,
        picks: [part(1, 'Төв агуулах', 'OPEN')],
        batchRest: [{ status: 'PICKING', picks: [part(1, 'Төв агуулах', status)] }],
      });
      const { user } = await openBoard(
        {
          'GET /api/v1/sales-pipelines/11': () => json(picking),
          'GET /api/v1/sales-pipelines/11/cards': () => json(columns({ 1: [theirs] })),
          'POST /api/v1/sales-batches/77/move': () =>
            json({ batch: BATCH, print: [], orderIds: [31, 32] }),
        },
        '&a=8',
      );
      await user.click(screen.getByRole('button', { name: nextOfBatch('Бэлдсэн захиалга') }));
      await screen.findByText(
        batchTexts.moved
          .replace('{{id}}', '77')
          .replace('{{count}}', '2')
          .replace('{{stage}}', 'Бэлдсэн захиалга'),
      );
      expect(screen.queryAllByRole('button', { name: boards.takeBack })).toHaveLength(
        status === 'OPEN' ? 1 : 0,
      );
    },
  );
});
