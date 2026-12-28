import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import { bodyOf, calls, UUID } from '@/test/inventory-fixtures';
import { json, type Me, problem, renderApp, signedIn } from '@/test/render-app';
import { boardRoutes, cardOf, numberOf, OFFICE_ME, orderOf } from '@/test/sales-fixtures';

type Schemas = components['schemas'];
type PickPart = Schemas['SalesOrderDetail']['picks'][number];
const { pick } = mn.sales;

const line = (id: number, warehouseId: number): Schemas['SalesOrderLine'] => ({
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
  warehouseId,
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
const part = (
  warehouseId: number,
  warehouseName: string,
  fields: Partial<PickPart> = {},
): PickPart => ({
  orderId: 5,
  warehouseId,
  warehouseName,
  status: 'OPEN',
  pickerId: null,
  pickerName: null,
  startedAt: null,
  doneAt: null,
  ...fields,
});
const HALL = 'Төв агуулах';
const SPIRITS = 'Архины агуулах';
/** Two warehouses' order; the keeper's own, «Архины агуулах», is its second. */
const order = (picks: PickPart[]): Schemas['SalesOrderDetail'] => ({
  ...orderOf(cardOf(5, { status: 'CONFIRMED', total: '36000' })),
  stageId: 2,
  stageName: 'Нярав Хяналт',
  lines: [line(1, 1), line(2, 2), line(3, 2)],
  picks,
});
const OPEN = order([part(1, HALL), part(2, SPIRITS)]);

/** As a keeper signs in on live: every picking right, one warehouse of their own. */
const KEEPER: Me = {
  ...OFFICE_ME,
  id: 8,
  permissions: [...OFFICE_ME.permissions, 'sales.orders.pick', 'sales.orders.pickLead'],
  writableWarehouseIds: [2],
};

async function openOrder(me: Me, extra: Parameters<typeof boardRoutes>[0] = {}, shown = OPEN) {
  const fetchMock = signedIn(
    me,
    boardRoutes({
      'GET /api/v1/sales-orders/5': () => json(shown),
      'GET /api/v1/sales-orders/5/pick-info': () =>
        json(
          [1, 2, 3].map((lineId) => ({
            lineId,
            proposedBinId: 7,
            bins: [{ id: 7, code: 'A-01', onHand: '100' }],
          })),
        ),
      ...extra,
    }),
  );
  renderApp('/sales/boards?order=5&tab=products', fetchMock);
  const panel = await screen.findByRole('dialog', { name: numberOf(5) });
  await within(panel).findByRole('heading', { name: SPIRITS });
  return { fetchMock, panel, user: userEvent.setup() };
}
const headings = (panel: HTMLElement) =>
  within(panel)
    .getAllByRole('heading', { level: 3 })
    .map((heading) => heading.textContent)
    .filter((name) => name === HALL || name === SPIRITS);
const countOf = (panel: HTMLElement, id: number) =>
  within(panel).findByRole('textbox', { name: `${pick.qty}: Цэвэр ус ${id}л` });

describe('a keeper confirms what they prepared (ADR-0404)', () => {
  it('confirms their own warehouse with one press, taking it on the way', async () => {
    const mine = { pickerId: KEEPER.id, pickerName: KEEPER.fullName } as const;
    const { fetchMock, panel, user } = await openOrder(KEEPER, {
      'POST /api/v1/sales-orders/5/picks/2/take': () =>
        json(order([part(1, HALL), part(2, SPIRITS, { ...mine, status: 'PICKING' })])),
      'POST /api/v1/sales-orders/5/picks/2/pick': () =>
        json(order([part(1, HALL), part(2, SPIRITS, { ...mine, status: 'DONE' })])),
    });
    // Theirs stands first; the other warehouse's counts are not theirs to type.
    expect(headings(panel)).toEqual([SPIRITS, HALL]);
    const [first, second] = await Promise.all([countOf(panel, 2), countOf(panel, 3)]);
    expect(within(panel).queryByLabelText(`${pick.qty}: Цэвэр ус 1л`)).toBeNull();
    await waitFor(() => expect(first).toHaveValue('12'));

    // Without the mouse: typed over what stands there, Enter to the next, then to «Батлах».
    await user.click(first);
    await user.keyboard('10{Enter}');
    expect(second).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(within(panel).getByRole('button', { name: pick.confirm })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText(pick.done)).toBeInTheDocument();
    expect(calls(fetchMock, 'POST', '/api/v1/sales-orders/5/picks/2/take')).toHaveLength(1);
    const [picked] = calls(fetchMock, 'POST', '/api/v1/sales-orders/5/picks/2/pick');
    expect(picked?.headers.get('Idempotency-Key')).toMatch(UUID);
    expect(await bodyOf(picked)).toEqual({
      lines: [
        { lineId: 2, qty: '10', binId: 7 },
        { lineId: 3, qty: '12', binId: 7 },
      ],
    });
  });

  it('lets the lead confirm every warehouse, whatever they write (ADR-0415)', async () => {
    const lead: Me = {
      ...KEEPER,
      permissions: [...KEEPER.permissions, 'sales.orders.pickAll'],
    };
    const { fetchMock, panel, user } = await openOrder(lead, {
      'POST /api/v1/sales-orders/5/picks/1/take': () => problem('PICK_TAKEN', 409),
    });
    // The warehouse they write themselves still stands first.
    expect(headings(panel)).toEqual([SPIRITS, HALL]);
    await waitFor(async () => expect(await countOf(panel, 1)).toHaveValue('12'));
    const confirms = await within(panel).findAllByRole('button', { name: pick.confirm });
    expect(confirms).toHaveLength(2);
    await user.click(confirms[1]!);
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/sales-orders/5/picks/1/take')).toHaveLength(1),
    );
  });

  it('confirms nothing when a colleague has taken it meanwhile', async () => {
    const { fetchMock, panel, user } = await openOrder(KEEPER, {
      'POST /api/v1/sales-orders/5/picks/2/take': () => problem('PICK_TAKEN', 409),
    });
    const confirm = await within(panel).findByRole('button', { name: pick.confirm });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    expect(await within(panel).findByText(mn.errors.PICK_TAKEN)).toBeInTheDocument();
    expect(calls(fetchMock, 'POST', '/api/v1/sales-orders/5/picks/2/pick')).toHaveLength(0);
  });

  it('leaves the unstarted parts to be taken for one who keeps no warehouse', async () => {
    const { panel } = await openOrder({ ...KEEPER, writableWarehouseIds: null });
    expect(headings(panel)).toEqual([HALL, SPIRITS]);
    expect(await within(panel).findAllByRole('button', { name: pick.take })).toHaveLength(2);
    expect(within(panel).queryByRole('button', { name: pick.confirm })).toBeNull();
    expect(within(panel).queryByLabelText(`${pick.qty}: Цэвэр ус 2л`)).toBeNull();
  });
});
