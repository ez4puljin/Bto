import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import type {
  EdgeParkedBasket,
  EdgeQuickGroup,
  EdgeReceipt,
  EdgeReturnRequest,
  EdgeReturnSale,
} from '@tugeel/shared/pos';
import { posReceiptBarcode } from '@tugeel/shared/pos';
import { describe, expect, it, vi } from 'vitest';
import { wedgeScan } from '@/test/scan';
import {
  APPROVAL_CODE,
  CASHIER,
  COMPANY,
  type EdgeHandler,
  fakeEdge,
  json,
  MILK,
  MILK_BARCODE,
  printable,
  storeRoutes,
  SESSION,
  SUPERVISOR,
  TILL,
} from './test/fake-edge';
import { renderKiosk } from './test/render-kiosk';

const k = mn.posKiosk;
const qtyField = (name: string) => screen.getByLabelText(k.sale.qtyFor.replace('{{name}}', name));

async function openSale(routes: Record<string, EdgeHandler> = {}) {
  const edge = fakeEdge(storeRoutes(routes));
  renderKiosk(edge, { device: 'device-1', session: 'session-1', cashierId: CASHIER.userId });
  const scanBox = await screen.findByLabelText(k.sale.scanLabel);
  await waitFor(() => expect(scanBox).toHaveFocus());
  return edge;
}

const PARKED_ID = '0d6c2f4a-8b1e-4c3d-9f2a-7e5b1c0a9d11';
const SALE_ID = '7a1f3c2e-5d4b-4a6c-8e9f-0b1c2d3e4f50';

const RETURN_SALE: EdgeReturnSale = {
  clientId: SALE_ID,
  number: 'К1-261017-0002',
  soldAt: '2026-10-17T02:00:00.000Z',
  soldDay: '2026-10-17',
  tillCode: TILL.code,
  total: '7000.00',
  windowDays: 14,
  withinWindow: true,
  lines: [
    {
      lineNo: 1,
      productId: MILK.productId,
      productUnitId: 11,
      name: MILK.name,
      uomName: 'ш',
      qty: '2',
      unitPrice: '3500.00',
      total: '7000.00',
      returnable: '2',
    },
  ],
};

function refundOf(request: EdgeReturnRequest): EdgeReceipt {
  return {
    clientId: request.clientId,
    kind: 'RETURN',
    refundsNumber: RETURN_SALE.number,
    number: 'К1-261017-0005',
    soldAt: '2026-10-17T04:00:00.000Z',
    tillCode: TILL.code,
    cashierName: CASHIER.fullName,
    companyName: COMPANY,
    lines: [{ name: MILK.name, uomName: 'ш', qty: '1', unitPrice: '3500.00', total: '3500.00' }],
    subtotal: '3500.00',
    discountTotal: '0.00',
    total: '3500.00',
    vatTotal: '318.18',
    tenders: [{ kind: 'CASH', amount: '3500.00', tendered: null }],
    change: '0.00',
    ebarimt: { mode: 'TEST', ddtd: null },
  };
}

/** The supervisor's name is the only one, so only the PIN is typed. */
async function approve(user: ReturnType<typeof userEvent.setup>, pin = '654321') {
  const dialog = await screen.findByRole('dialog', { name: /./ });
  expect(within(dialog).getByText(SUPERVISOR.fullName)).toBeInTheDocument();
  const field = within(dialog).getByLabelText(k.approval.pin);
  await waitFor(() => expect(field).toHaveFocus());
  await user.type(field, pin);
  await user.click(within(dialog).getByRole('button', { name: k.approval.approve }));
  return dialog;
}

/** ADR-0270: a void is approved with the one-minute code, sent as its sixth digit is typed. */
async function approveByCode(user: ReturnType<typeof userEvent.setup>, code = APPROVAL_CODE) {
  const dialog = await screen.findByRole('dialog', { name: /./ });
  const field = within(dialog).getByLabelText(k.approval.code);
  await waitFor(() => expect(field).toHaveFocus());
  await user.type(field, code);
  return dialog;
}

describe('kiosk: the till tools (ADR-0104)', () => {
  it('asks for the correction code before removing a line, refusing a wrong one', async () => {
    const edge = await openSale();
    const user = userEvent.setup();
    await wedgeScan(MILK_BARCODE);
    await waitFor(() => qtyField('Сүү 1л (ш)'));
    await user.keyboard('{Delete}');

    const dialog = await screen.findByRole('dialog', { name: k.approval.titles.LINE_REMOVED });
    expect(within(dialog).getByText(/Сүү 1л — 1 ш/)).toBeInTheDocument();
    expect(within(dialog).queryByLabelText(k.approval.pin)).not.toBeInTheDocument();
    await approveByCode(user, '111111');
    expect(
      await within(dialog).findByText(mn.errors.POS_APPROVAL_CODE_INVALID),
    ).toBeInTheDocument();
    expect(screen.getByText('Сүү 1л')).toBeInTheDocument();

    await user.type(within(dialog).getByLabelText(k.approval.code), APPROVAL_CODE);
    expect(await screen.findByText(k.sale.empty)).toBeInTheDocument();
    const [wrong, right] = edge.callsTo('POST /voids').map((call) => call.body);
    expect(right).toEqual({
      clientId: expect.any(String),
      reason: 'LINE_REMOVED',
      lines: [{ productUnitId: 11, qty: '1' }],
      approval: { code: APPROVAL_CODE },
    });
    // The retry of one void keeps its client id.
    expect((wrong as { clientId: string }).clientId).toBe((right as { clientId: string }).clientId);
  });

  it('falls back to the supervisor’s PIN when the centre cannot check the code (ADR-0270)', async () => {
    const edge = await openSale();
    const user = userEvent.setup();
    await wedgeScan(MILK_BARCODE);
    await waitFor(() => qtyField('Сүү 1л (ш)'));
    await user.keyboard('{Delete}');
    const dialog = await approveByCode(user, '000000');
    expect(await within(dialog).findByText(k.approval.codeOffline)).toBeInTheDocument();
    await approve(user);
    expect(await screen.findByText(k.sale.empty)).toBeInTheDocument();
    expect(edge.callsTo('POST /voids').at(-1)?.body).toEqual(
      expect.objectContaining({
        approval: { supervisorUserId: SUPERVISOR.userId, pin: '654321' },
      }),
    );
  });

  it('keeps the void code off the menu of a cashier who is not senior (ADR-0294)', async () => {
    const user = userEvent.setup();
    await openSale();
    await user.click(screen.getByRole('button', { name: k.menu.label }));
    expect(await screen.findByRole('menuitem', { name: k.menu.daySummary })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: k.menu.approvalCode })).not.toBeInTheDocument();
  });

  it('opens the senior cashier’s void code from the menu (ADR-0294)', async () => {
    const user = userEvent.setup();
    await openSale({
      'GET /session': () => json({ ...SESSION, cashier: { ...CASHIER, approvalCodes: true } }),
      'GET /approval-code': () =>
        json({
          code: '482915',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          serverTime: new Date().toISOString(),
        }),
    });
    await user.click(screen.getByRole('button', { name: k.menu.label }));
    await user.click(await screen.findByRole('menuitem', { name: k.menu.approvalCode }));
    const dialog = await screen.findByRole('dialog', { name: k.approvalCode.title });
    expect(await within(dialog).findByText('482 915')).toBeInTheDocument();
  });

  it('lets the signed-in cashier change their own PIN from the menu (ADR-0360)', async () => {
    const edge = await openSale();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: k.menu.label }));
    await user.click(await screen.findByRole('menuitem', { name: k.menu.pinChange }));
    const dialog = await screen.findByRole('dialog', { name: k.pinChange.title });
    const oldPin = within(dialog).getByLabelText(k.pinChange.oldPin);
    const newPin = within(dialog).getByLabelText(k.pinChange.newPin);
    const repeat = within(dialog).getByLabelText(k.pinChange.repeat);
    const submit = within(dialog).getByRole('button', { name: k.pinChange.submit });

    // A plain run of digits is refused at the till; nothing reaches the edge.
    await user.type(oldPin, '123456');
    await user.type(newPin, '111111');
    await user.type(repeat, '111111');
    await user.click(submit);
    expect(await within(dialog).findByText(k.pinChange.weak.REPEATED)).toBeInTheDocument();

    // The two new ones differ.
    await user.type(newPin, '482915');
    await user.type(repeat, '482916');
    await user.click(submit);
    expect(await within(dialog).findByText(k.pinChange.mismatch)).toBeInTheDocument();
    expect(edge.callsTo('POST /auth/pin-change')).toHaveLength(0);

    // A wrong old PIN: the edge's refusal is shown and the fields are emptied.
    await user.clear(oldPin);
    await user.type(oldPin, '999999');
    await user.clear(newPin);
    await user.type(newPin, '482915');
    await user.type(repeat, '482915');
    await user.click(submit);
    expect(await within(dialog).findByText(mn.errors.POS_PIN_INVALID)).toBeInTheDocument();
    expect(oldPin).toHaveValue('');

    await user.type(oldPin, '123456');
    await user.type(newPin, '482915');
    await user.type(repeat, '482915');
    await user.click(submit);
    expect(await within(dialog).findByText(k.pinChange.done)).toBeInTheDocument();
    expect(edge.callsTo('POST /auth/pin-change').at(-1)?.body).toEqual({
      oldPin: '123456',
      newPin: '482915',
    });
  });

  it('cancels the whole cart only with an approval', async () => {
    const edge = await openSale();
    const user = userEvent.setup();
    await wedgeScan(MILK_BARCODE);
    await wedgeScan(MILK_BARCODE);
    await waitFor(() => expect(qtyField('Сүү 1л (ш)')).toHaveValue('2'));
    await user.click(screen.getByRole('button', { name: k.sale.cancel }));
    await screen.findByRole('dialog', { name: k.approval.titles.CART_CANCELLED });
    await approveByCode(user);
    expect(await screen.findByText(k.sale.empty)).toBeInTheDocument();
    expect(edge.callsTo('POST /voids')[0]?.body).toEqual(
      expect.objectContaining({
        reason: 'CART_CANCELLED',
        lines: [{ productUnitId: 11, qty: '2' }],
      }),
    );
  });

  it('adds from the F7 quick buttons and keeps the panel open', async () => {
    const groups: EdgeQuickGroup[] = [
      { id: 1, name: 'Сүүн', buttons: [{ label: 'Сүү', unitId: 11, product: MILK }] },
    ];
    await openSale({ 'GET /quick-buttons': () => json(groups) });
    const user = userEvent.setup();
    await user.keyboard('{F7}');
    const panel = await screen.findByRole('dialog', { name: k.quick.title });
    const button = await within(panel).findByRole('button', {
      name: k.quick.add.replace('{{name}}', 'Сүү'),
    });
    await user.click(button);
    await user.click(button);
    expect(screen.getByRole('dialog', { name: k.quick.title })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(qtyField('Сүү 1л (ш)')).toHaveValue('2'));
  });

  it('checks a price with F8 without touching the cart', async () => {
    const edge = await openSale();
    const user = userEvent.setup();
    await user.keyboard('{F8}');
    const check = await screen.findByRole('dialog', { name: k.priceCheck.title });
    await user.type(within(check).getByLabelText(k.search.label), `${MILK_BARCODE}{Enter}`);
    const prices = await within(check).findByRole('region', { name: MILK.name });
    expect(within(prices).getAllByText('3,500₮').length).toBeGreaterThan(0);
    // Only the piece: the box is not asked (owner 2026-12-06).
    expect(within(prices).queryByText('40,000₮')).toBeNull();
    expect(within(prices).getByText(new RegExp(MILK_BARCODE))).toBeInTheDocument();
    await user.keyboard('{Escape}');
    // A lookup has nothing to lose: Esc closes it at once, without asking to discard what was typed.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText(k.sale.empty)).toBeInTheDocument();
    expect(edge.callsTo('POST /quote')).toHaveLength(0);
  });

  it('shows the wholesale price, works out what a number costs and prints the label', async () => {
    const bulky = {
      ...MILK,
      units: MILK.units.map((unit) =>
        unit.isBase
          ? { ...unit, bulkOffer: { fromQtyBase: '6', baseUom: 'ш', bulkPrice: '3000.00' } }
          : unit,
      ),
    };
    await openSale({
      [`GET /products/barcode/${MILK_BARCODE}`]: () => json({ product: bulky, unitId: 11 }),
    });
    const printed: string[] = [];
    vi.spyOn(window, 'print').mockImplementation(() => {
      printed.push(screen.getByTestId('receipt-print').textContent ?? '');
    });
    const user = userEvent.setup();
    await user.keyboard('{F8}');
    const check = await screen.findByRole('dialog', { name: k.priceCheck.title });
    await user.type(within(check).getByLabelText(k.search.label), `${MILK_BARCODE}{Enter}`);
    const prices = await within(check).findByRole('region', { name: MILK.name });
    expect(within(prices).getByText('3,000₮')).toBeInTheDocument();
    const qty = within(prices).getByLabelText(k.priceCheck.qty.replace('{{uom}}', 'ш'));
    await user.clear(qty);
    await user.type(qty, '4');
    expect(within(prices).getByTestId('price-check-total')).toHaveTextContent('14,000₮');
    expect(within(prices).getByText(/Дахиад 2 ш/)).toBeInTheDocument();
    await user.clear(qty);
    await user.type(qty, '6');
    // From six the whole quantity is at the wholesale price.
    expect(within(prices).getByTestId('price-check-total')).toHaveTextContent('18,000₮');
    await user.click(within(prices).getByRole('button', { name: k.priceCheck.printLabel }));
    await waitFor(() => expect(printed).toHaveLength(1));
    expect(printed[0]).toContain(MILK.name);
    expect(printed[0]).toContain('3,500₮');
    expect(printed[0]).toContain('3,000₮');
  });

  it('parks the cart with F9 and resumes it from F10', async () => {
    let held: EdgeParkedBasket[] = [];
    const edge = await openSale({
      'GET /parked': () => json(held),
      'POST /parked': (call) => {
        const body = call.body as { clientId: string; lines: EdgeParkedBasket['lines'] };
        held = [
          {
            clientId: PARKED_ID,
            tillCode: TILL.code,
            cashierName: CASHIER.fullName,
            parkedAt: '2026-10-17T03:00:00.000Z',
            lines: body.lines,
            itemCount: body.lines.length,
            total: '3500.00',
            preview: MILK.name,
          },
        ];
        return json(held[0]);
      },
      [`POST /parked/${PARKED_ID}/resume`]: () => {
        const lines = held[0]?.lines ?? [];
        held = [];
        return json(lines);
      },
    });
    const user = userEvent.setup();
    await wedgeScan(MILK_BARCODE);
    await waitFor(() => qtyField('Сүү 1л (ш)'));
    await user.keyboard('{F9}');
    expect(await screen.findByText(k.sale.parkedToast)).toBeInTheDocument();
    expect(screen.getByText(k.sale.empty)).toBeInTheDocument();
    expect(edge.callsTo('POST /parked')[0]?.body).toEqual({
      clientId: expect.any(String),
      lines: [{ productUnitId: 11, qty: '1' }],
    });

    await user.keyboard('{F10}');
    const list = await screen.findByRole('dialog', { name: k.parked.title });
    await user.click(
      await within(list).findByRole('button', {
        name: k.parked.resumeLabel.replace('{{time}}', '11:00'),
      }),
    );
    await waitFor(() => expect(qtyField('Сүү 1л (ш)')).toHaveValue('1'));
    expect(await screen.findByText(k.sale.resumedToast)).toBeInTheDocument();
  });

  it('returns a sold item by its receipt number, paid back in cash', async () => {
    const edge = await openSale({
      'GET /returns/sale': () => json(RETURN_SALE),
      'POST /returns': (call) => json(printable(refundOf(call.body as EdgeReturnRequest))),
    });
    const user = userEvent.setup();
    await user.keyboard('{F4}');
    const dialog = await screen.findByRole('dialog', { name: k.returns.title });
    await user.type(within(dialog).getByLabelText(k.returns.number), 'K1-261017-0002{Enter}');
    const qty = await within(dialog).findByLabelText(k.returns.qty.replace('{{name}}', MILK.name));
    await user.type(qty, '1');
    expect(within(dialog).getByTestId('return-total')).toHaveTextContent('3,500₮');
    await user.click(within(dialog).getByRole('button', { name: k.returns.submit }));
    await approve(user);

    const receipt = await screen.findByRole('dialog', { name: k.receipt.returnTitle });
    expect(within(receipt).getByText(k.receipt.returnBanner)).toBeInTheDocument();
    expect(edge.callsTo('GET /returns/sale')[0]?.url.searchParams.get('number')).toBe(
      'K1-261017-0002',
    );
    expect(edge.callsTo('POST /returns')[0]?.body).toEqual({
      clientId: expect.any(String),
      refundsSaleClientId: SALE_ID,
      lines: [{ refundsLineNo: 1, qty: '1', damaged: false }],
      approval: { supervisorUserId: SUPERVISOR.userId, pin: '654321' },
    });
  });

  it('puts the signed-in senior cashier first and chosen on a return (owner 2026-12-14)', async () => {
    const senior = { ...CASHIER, approvalCodes: true };
    const edge = await openSale({
      'GET /session': () => json({ ...SESSION, cashier: senior }),
      'GET /supervisors': () =>
        json([SUPERVISOR, { userId: CASHIER.userId, fullName: CASHIER.fullName }]),
      'GET /returns/sale': () => json(RETURN_SALE),
      'POST /returns': (call) => json(printable(refundOf(call.body as EdgeReturnRequest))),
    });
    const user = userEvent.setup();
    await user.keyboard('{F4}');
    const dialog = await screen.findByRole('dialog', { name: k.returns.title });
    await user.type(within(dialog).getByLabelText(k.returns.number), 'K1-261017-0002{Enter}');
    const qty = await within(dialog).findByLabelText(k.returns.qty.replace('{{name}}', MILK.name));
    await user.type(qty, '1');
    await user.click(within(dialog).getByRole('button', { name: k.returns.submit }));

    const field = await screen.findByLabelText(k.approval.pin);
    const approval = field.closest('[role="dialog"]') as HTMLElement;
    const names = within(approval).getAllByRole('button', { pressed: true });
    expect(names.map((button) => button.textContent)).toEqual([CASHIER.fullName]);
    const choices = within(approval)
      .getAllByRole('button')
      .filter((button) => button.hasAttribute('aria-pressed'));
    expect(choices[0]).toHaveTextContent(CASHIER.fullName);
    await user.type(field, '123456');
    await user.click(within(approval).getByRole('button', { name: k.approval.approve }));
    await waitFor(() => expect(edge.callsTo('POST /returns')).toHaveLength(1));
    expect(edge.callsTo('POST /returns')[0]?.body).toMatchObject({
      approval: { supervisorUserId: CASHIER.userId, pin: '123456' },
    });
  });

  it('opens the return of a scanned receipt barcode (ADR-0142)', async () => {
    const edge = await openSale({ 'GET /returns/sale': () => json(RETURN_SALE) });
    const code = posReceiptBarcode(3, 'К1-261017-0002') ?? '';
    await wedgeScan(code);
    const dialog = await screen.findByRole('dialog', { name: k.returns.title });
    expect(
      await within(dialog).findByLabelText(k.returns.qty.replace('{{name}}', MILK.name)),
    ).toBeInTheDocument();
    expect(edge.callsTo('GET /returns/sale')[0]?.url.searchParams.get('number')).toBe(code);
    expect(edge.callsTo('GET /products/barcode/' + code)).toHaveLength(0);
  });
});

it('selects the original expiry sale line when fresh and expiry goods share a product name', async () => {
  const expiry = { ...RETURN_SALE.lines[0]!, lineNo: 2, expiryBarcode: 'BTOEXP-7' };
  const edge = await openSale({
    'GET /returns/sale': () => json({ ...RETURN_SALE, lines: [RETURN_SALE.lines[0], expiry] }),
    'POST /returns': (call) => json(printable(refundOf(call.body as EdgeReturnRequest))),
  });
  const user = userEvent.setup();
  await user.keyboard('{F4}');
  const dialog = await screen.findByRole('dialog', { name: k.returns.title });
  await user.type(within(dialog).getByLabelText(k.returns.number), 'K1-261017-0002{Enter}');
  const variant = mn.expiry.commerce.returnLine.replace('{{lineNo}}', '2');
  const qty = await within(dialog).findByLabelText(
    k.returns.qty.replace('{{name}}', `${MILK.name} · ${variant}`),
  );
  expect(within(dialog).getByText(variant)).toBeInTheDocument();
  expect(within(dialog).queryByText(/BTOEXP-/)).not.toBeInTheDocument();
  expect(within(dialog).getByLabelText(k.returns.qty.replace('{{name}}', MILK.name))).toHaveValue(
    '',
  );
  await user.type(qty, '1');
  await user.click(within(dialog).getByRole('button', { name: k.returns.submit }));
  await approve(user);
  await waitFor(() => expect(edge.callsTo('POST /returns')).toHaveLength(1));
  const request = edge.callsTo('POST /returns')[0]?.body as EdgeReturnRequest;
  expect(request.lines).toEqual([{ refundsLineNo: 2, qty: '1', damaged: false }]);
});
