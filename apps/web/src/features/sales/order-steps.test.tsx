import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { bodyOf, calls } from '@/test/inventory-fixtures';
import { json, type Me, renderApp, signedIn } from '@/test/render-app';
import {
  boardRoutes,
  cardOf,
  liveBoard,
  numberOf,
  OFFICE_ME,
  ORDER,
  orderOf,
  PIPELINE,
  stage,
} from '@/test/sales-fixtures';

type Schemas = components['schemas'];
const { neighbours } = mn.sales.panel;
const nextButton = (stageName: string, id: number) =>
  mn.sales.boards.next.label.replace('{{stage}}', stageName).replace('{{name}}', numberOf(id));
const position = (at: number, count: number) =>
  neighbours.position.replace('{{at}}', String(at)).replace('{{count}}', String(count));

const LINES: Schemas['SalesPipeline'] = {
  ...PIPELINE,
  stages: [
    stage(1, 'ХТ Захиалга'),
    stage(2, 'Бэлдэх захиалга', { action: 'CONFIRM' }),
    stage(3, 'Бэлдэж буй захиалга'),
    stage(4, 'Бэлдсэн захиалга'),
  ],
};
const line = (id: number): Schemas['SalesOrderLine'] => ({
  id,
  lineNo: id,
  productId: 100 + id,
  productSku: `90${id}`,
  productName: `Цэвэр ус ${id}л`,
  productUnitId: 200 + id,
  unitName: 'ш',
  qty: '12',
  originalQty: '12',
  factorSnapshot: '1',
  qtyBase: '12',
  baseUnitName: 'ш',
  warehouseId: 2,
  qtyApproved: '12',
  qtyBackordered: '0',
  qtyPicked: null,
  pickBinId: null,
  pickBinCode: null,
  qtyDelivered: null,
  subtotal: '12000',
  discountAmount: '0',
  total: '12000',
  parts: [],
});
const cards = [13, 12, 11].map((id) =>
  cardOf(id, {
    status: 'CONFIRMED',
    total: '12000',
    picks: [{ warehouseId: 2, warehouseName: 'Архины агуулах', status: 'OPEN', pickerName: null }],
  }),
);
/** Keeps the warehouse of the orders' lines, and that one alone. */
const KEEPER: Me = {
  ...OFFICE_ME,
  permissions: [...OFFICE_ME.permissions, 'sales.orders.pick'],
  writableWarehouseIds: [2],
};

function openColumn(me: Me = OFFICE_ME) {
  const board = liveBoard(LINES, [
    { stageId: 1, count: 0, total: '0', cards: [] },
    { stageId: 2, count: 3, total: '36000', cards },
    { stageId: 3, count: 0, total: '0', cards: [] },
    { stageId: 4, count: 0, total: '0', cards: [] },
  ]);
  const fetchMock = signedIn(
    me,
    boardRoutes({
      ...board.routes,
      ...Object.fromEntries(
        cards.flatMap((card) => [
          [
            `GET /api/v1/sales-orders/${card.id}`,
            () =>
              json({
                ...orderOf(card),
                stageId: 2,
                stageName: 'Бэлдэх захиалга',
                lines: [line(card.id * 10 + 1), line(card.id * 10 + 2)],
              }),
          ],
          [
            `GET /api/v1/sales-orders/${card.id}/pick-info`,
            () =>
              json(
                [1, 2].map((no) => ({
                  lineId: card.id * 10 + no,
                  proposedBinId: 7,
                  bins: [{ id: 7, code: 'A-01', onHand: '100' }],
                })),
              ),
          ],
        ]),
      ),
    }),
  );
  const { router } = renderApp('/sales/boards', fetchMock);
  const user = userEvent.setup();
  return { board, fetchMock, router, user };
}
const panelOf = (id: number) => screen.findByRole('dialog', { name: numberOf(id) });

describe('from one order to the next in the panel (ADR-0404)', () => {
  it('steps through the column it was opened from, on the same section', async () => {
    const { router, user } = openColumn();
    await user.click(await screen.findByRole('button', { name: numberOf(12) }));
    const panel = await panelOf(12);
    const steps = within(panel).getByRole('group', { name: neighbours.group });
    expect(within(steps).getByText(position(2, 3))).toBeInTheDocument();
    await user.click(within(panel).getByRole('tab', { name: mn.sales.panel.tabs.products }));
    await user.click(within(steps).getByRole('button', { name: neighbours.next }));
    await panelOf(11);
    expect(screen.getByText(position(3, 3))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: neighbours.next })).toBeDisabled();
    expect(screen.getByRole('tab', { name: mn.sales.panel.tabs.products })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await waitFor(() => expect(router.state.location.search).toContain(`order=${numberOf(11)}`));
    // The next order opened from the board stands on that section too.
    await user.click(screen.getByRole('button', { name: mn.common.close }));
    await user.click(await screen.findByRole('button', { name: numberOf(13) }));
    await panelOf(13);
    expect(screen.getByRole('tab', { name: mn.sales.panel.tabs.products })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByRole('button', { name: neighbours.previous })).toBeDisabled();
  });

  it('has no steps for an order opened alone', async () => {
    const fetchMock = signedIn(OFFICE_ME, boardRoutes());
    renderApp(`/sales/boards?order=${ORDER.id}`, fetchMock);
    await screen.findByRole('dialog', { name: ORDER.number ?? '' });
    expect(screen.queryByRole('group', { name: neighbours.group })).toBeNull();
  });

  it('sends the open order on, and then names the stage after', async () => {
    const { board, fetchMock, user } = openColumn();
    await user.click(await screen.findByRole('button', { name: numberOf(12) }));
    const panel = await panelOf(12);
    await user.click(
      await within(panel).findByRole('button', { name: nextButton('Бэлдэж буй захиалга', 12) }),
    );
    await waitFor(() => expect(board.on(3)).toEqual([numberOf(12)]));
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/sales-orders/12/move')[0])).toEqual({
      stageId: 3,
      fromStageId: 2,
    });
    // It keeps its place among the others: the next one is the one that stood under it.
    expect(within(panel).getByText(position(2, 3))).toBeInTheDocument();
  });

  it('asks before the counts typed are lost', async () => {
    const { user } = openColumn(KEEPER);
    await user.click(await screen.findByRole('button', { name: numberOf(12) }));
    const panel = await panelOf(12);
    await user.click(within(panel).getByRole('tab', { name: mn.sales.panel.tabs.products }));
    const count = await within(panel).findByRole('textbox', {
      name: `${mn.sales.pick.qty}: Цэвэр ус 121л`,
    });
    await waitFor(() => expect(count).toHaveValue('12'));
    // Nothing typed yet: nothing to ask. Typed over the count that stands there.
    await user.click(count);
    await user.keyboard('10');
    expect(count).toHaveValue('10');
    await user.click(within(panel).getByRole('button', { name: neighbours.next }));
    const asked = await screen.findByRole('dialog', { name: mn.sales.panel.leaveTitle });
    expect(asked).toHaveTextContent(neighbours.leaveDescription);
    await user.click(within(asked).getByRole('button', { name: mn.common.cancel }));
    await waitFor(() => expect(asked).not.toBeInTheDocument());
    expect(count).toHaveValue('10');
    await user.click(within(panel).getByRole('button', { name: neighbours.next }));
    await user.click(await screen.findByRole('button', { name: neighbours.leave }));
    await panelOf(11);
  });
});
