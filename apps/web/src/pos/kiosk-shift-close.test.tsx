import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import type { EdgeSession, EdgeShiftCloseRequest } from '@tugeel/shared/pos';
import { describe, expect, it } from 'vitest';
import { wedgeScan } from '@/test/scan';
import { SESSION_STORAGE_KEY } from './edge-client';
import {
  CASHIER,
  MILK_BARCODE,
  SESSION,
  SHIFT,
  fakeEdge,
  json,
  storeRoutes,
} from './test/fake-edge';
import { renderKiosk } from './test/render-kiosk';

const k = mn.posKiosk;

async function openShiftClose(edge: ReturnType<typeof fakeEdge>) {
  const user = userEvent.setup();
  const rendered = renderKiosk(edge, {
    device: 'device-1',
    session: 'session-1',
    cashierId: CASHIER.userId,
  });
  await user.click(await screen.findByRole('button', { name: k.menu.label }));
  await user.click(await screen.findByRole('menuitem', { name: k.menu.closeShift }));
  await screen.findByRole('heading', { name: k.shiftClose.title, level: 1 });
  const printed: string[] = [];
  rendered.print.mockImplementation(() => {
    printed.push(screen.getByTestId('receipt-print').textContent ?? '');
  });
  return { user, print: rendered.print, printed };
}

const noteField = (note: string) =>
  screen.getByLabelText(k.daySummary.noteCount.replace('{{note}}', note));

/** A shift that took a transfer and a credit sale, on a till whose transfer type names its account. */
const TRANSFER_SESSION: EdgeSession = {
  ...SESSION,
  paymentTypes: [
    { id: 1, name: 'Бэлэн', kind: 'CASH' },
    { id: 2, name: 'Хаан терминал', kind: 'CARD', terminal: 'KHAN' },
    {
      id: 3,
      name: 'Шилжүүлэг',
      kind: 'TRANSFER',
      handover: {
        bank: 'Хаан банк',
        account: '5012345678',
        holder: 'Бүтэн-Оргил ХХК',
        reference: '{касс} {огноо} {кассчин}',
      },
    },
    { id: 4, name: 'Зээл', kind: 'CREDIT' },
  ],
  shift: {
    ...SHIFT,
    salesCount: 5,
    creditCount: 1,
    creditSales: '7000.00',
    transferSales: '25000.00',
    payments: [
      {
        paymentTypeId: 1,
        name: 'Бэлэн',
        kind: 'CASH',
        sales: '42000.00',
        refunds: '0.00',
        net: '42000.00',
      },
      {
        paymentTypeId: 3,
        name: 'Шилжүүлэг',
        kind: 'TRANSFER',
        sales: '25000.00',
        refunds: '0.00',
        net: '25000.00',
      },
      {
        paymentTypeId: 4,
        name: 'Зээл',
        kind: 'CREDIT',
        sales: '7000.00',
        refunds: '0.00',
        net: '7000.00',
      },
    ],
  },
};

describe('kiosk: closing the shift', () => {
  it('posts the counted cash, shows the variance live and then the Z summary', async () => {
    const edge = fakeEdge(
      storeRoutes({
        'POST /shifts/close': (call) => {
          const body = call.body as EdgeShiftCloseRequest;
          return json({
            ...SHIFT,
            status: 'CLOSED',
            closedAt: '2026-10-17T12:00:00.000Z',
            countedCash: body.countedCash,
            floatKept: body.floatKept,
            variance: '-2000.00',
          });
        },
      }),
    );
    const { user, print, printed } = await openShiftClose(edge);

    const expected = screen.getByRole('region', { name: k.shiftClose.expected });
    expect(
      within(expected).getByText(mn.pos.fields.expectedCash).nextElementSibling,
    ).toHaveTextContent('92,000₮');
    expect(screen.getByLabelText(mn.pos.fields.floatKept)).toHaveValue('50000');

    // Nothing counted yet: the close asks for the notes first.
    await user.click(screen.getByRole('button', { name: k.shiftClose.submit }));
    expect(screen.getByText(k.shiftClose.notesEmpty)).toBeInTheDocument();

    await user.type(noteField('20,000'), '4');
    await user.type(noteField('10,000'), '1');
    expect(screen.getByTestId('close-counted')).toHaveTextContent('90,000₮');
    expect(screen.getByText('Дутуу 2,000₮')).toBeInTheDocument();
    await user.type(screen.getByLabelText(mn.pos.fields.note), 'Задгай дутсан');
    await user.click(screen.getByRole('button', { name: k.shiftClose.submit }));

    const ask = await screen.findByRole('dialog', { name: k.shiftClose.confirmTitle });
    await user.click(within(ask).getByRole('button', { name: k.shiftClose.submit }));

    expect(await screen.findByRole('heading', { name: k.z.title })).toBeInTheDocument();
    expect(edge.callsTo('POST /shifts/close')[0]?.body).toEqual({
      countedCash: '90000.00',
      floatKept: '50000.00',
      note: 'Задгай дутсан',
    });
    const z = screen.getByRole('region', { name: k.z.title });
    expect(within(z).getByText('Дутуу 2,000₮')).toBeInTheDocument();
    expect(within(z).getByText(k.z.handover).nextElementSibling).toHaveTextContent('40,000₮');
    // The closing slip went to the printer at once, with the notes counted and both signatures.
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    const slip = printed[0] ?? '';
    expect(slip).toContain('20,000 × 4');
    expect(slip).toContain('80,000');
    expect(slip).toContain(k.shiftClose.slip.receivedBy);
    expect(slip).toContain(k.shiftClose.slip.handedBy.replace('{{name}}', CASHIER.fullName));

    await user.click(screen.getByRole('button', { name: k.menu.logout }));
    expect(await screen.findByRole('heading', { name: k.login.title })).toBeInTheDocument();
    expect(edge.callsTo('POST /auth/logout')[0]?.headers.get('authorization')).toBe(
      'Bearer session-1',
    );
    expect(sessionStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it('reminds where the transfers go, shows the credit sales and prints them on the slip', async () => {
    const edge = fakeEdge(
      storeRoutes({
        'GET /session': () => json(TRANSFER_SESSION),
        'POST /shifts/close': (call) => {
          const body = call.body as EdgeShiftCloseRequest;
          return json({
            ...TRANSFER_SESSION.shift,
            status: 'CLOSED',
            closedAt: '2026-10-17T12:00:00.000Z',
            countedCash: body.countedCash,
            floatKept: body.floatKept,
            variance: '0.00',
          });
        },
      }),
    );
    const { user, print, printed } = await openShiftClose(edge);

    const reminder = screen.getByRole('region', { name: k.shiftClose.transferTitle });
    expect(reminder).toHaveTextContent('Хаан банк');
    expect(reminder).toHaveTextContent('5012345678');
    expect(reminder).toHaveTextContent(`К1 2026-10-17 ${CASHIER.fullName}`);
    expect(reminder).toHaveTextContent('25,000₮');
    const expected = screen.getByRole('region', { name: k.shiftClose.expected });
    expect(
      within(expected).getByText(k.shiftClose.creditCount).nextElementSibling,
    ).toHaveTextContent('1 ш · 7,000₮');
    // The Khan terminal's day closes from here too.
    expect(screen.getByRole('button', { name: k.daySummary.settlement.run })).toBeInTheDocument();

    await user.type(noteField('20,000'), '4');
    await user.type(noteField('10,000'), '1');
    await user.type(noteField('1,000'), '2');
    await user.click(screen.getByRole('button', { name: k.shiftClose.submit }));
    const ask = await screen.findByRole('dialog', { name: k.shiftClose.confirmTitle });
    await user.click(within(ask).getByRole('button', { name: k.shiftClose.submit }));
    expect(await screen.findByRole('heading', { name: k.z.title })).toBeInTheDocument();
    expect(edge.callsTo('POST /shifts/close')[0]?.body).toMatchObject({ countedCash: '92000.00' });

    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    const slip = printed[0] ?? '';
    expect(slip).toContain(k.shiftClose.slip.creditCount);
    expect(slip).toContain('5012345678');
    expect(slip).toContain(`К1 2026-10-17 ${CASHIER.fullName}`);

    await user.click(screen.getByRole('button', { name: k.shiftClose.print }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(2));
  });

  it('will not close while the cart still holds a sale', async () => {
    const edge = fakeEdge(storeRoutes());
    const user = userEvent.setup();
    renderKiosk(edge, { device: 'device-1', session: 'session-1', cashierId: CASHIER.userId });
    const scanBox = await screen.findByLabelText(k.sale.scanLabel);
    await waitFor(() => expect(scanBox).toHaveFocus());
    await wedgeScan(MILK_BARCODE);
    await screen.findByText('Сүү 1л');

    await user.click(screen.getByRole('button', { name: k.menu.label }));
    await user.click(await screen.findByRole('menuitem', { name: k.menu.closeShift }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      k.shiftClose.cartNotEmpty.replace('{{count}}', '1'),
    );
    expect(screen.getByRole('button', { name: k.shiftClose.submit })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: mn.common.cancel }));
    expect(await screen.findByText('Сүү 1л')).toBeInTheDocument();
    expect(edge.callsTo('POST /shifts/close')).toHaveLength(0);
  });
});

describe('kiosk: a shift left open from an earlier day (ADR-0331)', () => {
  it('opens on its close, without «Болих», naming the till and its own day', async () => {
    const edge = fakeEdge(
      storeRoutes({
        'GET /session': () => json({ ...SESSION, businessDate: '2026-10-18' }),
      }),
    );
    renderKiosk(edge, { device: 'device-1', session: 'session-1', cashierId: CASHIER.userId });
    await screen.findByRole('heading', { name: k.shiftClose.title, level: 1 });
    expect(
      screen.getByText(k.shiftClose.staleDay.replace('{{day}}', '2026-10-17')),
    ).toBeInTheDocument();
    expect(screen.getByTestId('close-scope')).toHaveTextContent('2026-10-17');
    expect(screen.queryByRole('button', { name: mn.common.cancel })).not.toBeInTheDocument();
  });
});
