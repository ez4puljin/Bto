import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import type {
  EdgeQpayInvoiceRequest,
  EdgeSaleRequest,
  SnapshotPaymentType,
} from '@tugeel/shared/pos';
import { describe, expect, it } from 'vitest';
import { wedgeScan } from '@/test/scan';
import {
  CASHIER,
  fakeEdge,
  json,
  MILK_BARCODE,
  qpayRoutes,
  SESSION,
  storeRoutes,
} from './test/fake-edge';
import { renderKiosk } from './test/render-kiosk';

const k = mn.posKiosk;
const q = k.pay.qpay;

/** The till's types: a QPay type comes from the edge as a TRANSFER with `qpay` (ADR-0290). */
const TYPES: SnapshotPaymentType[] = [
  { id: 1, name: 'Бэлэн', kind: 'CASH' },
  { id: 3, name: 'Шилжүүлэг', kind: 'TRANSFER' },
  { id: 5, name: 'QPay', kind: 'TRANSFER', qpay: true },
];

const amountOf = (name: string) => k.pay.rows.amount.replace('{{name}}', name);
const typeButton = (pay: HTMLElement, name: string) =>
  within(pay).getByRole('button', { name: new RegExp(`^[0-9]+ ?${name}$`) });

async function openPayment() {
  const qpay = qpayRoutes();
  const edge = fakeEdge(
    storeRoutes({
      'GET /session': () => json({ ...SESSION, paymentTypes: TYPES }),
      ...qpay.routes,
    }),
  );
  renderKiosk(edge, { device: 'device-1', session: 'session-1', cashierId: CASHIER.userId });
  const scanBox = await screen.findByLabelText(k.sale.scanLabel);
  await waitFor(() => expect(scanBox).toHaveFocus());
  const user = userEvent.setup();
  await wedgeScan(MILK_BARCODE);
  await wedgeScan(MILK_BARCODE);
  await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('7,000₮'));
  await user.keyboard('{F12}');
  const pay = await screen.findByRole('dialog', { name: k.pay.title });
  await within(pay).findByRole('button', { name: /QPay/ });
  return { edge, qpay, user, pay };
}

/** The QPay dialog the type's button opened, once its QR shows. */
async function qpayDialog() {
  const dialog = await screen.findByRole('dialog', { name: q.title });
  await within(dialog).findByRole('img', { name: q.qrLabel });
  return dialog;
}

describe('kiosk: QPay at the till (ADR-0290)', () => {
  it('shows the QR for the whole amount, takes the payment once QPay confirms it, and sells it as a transfer', async () => {
    const { edge, qpay, user, pay } = await openPayment();
    await user.click(typeButton(pay, 'QPay'));
    const dialog = await qpayDialog();
    const asked = edge.callsTo('POST /qpay/invoices')[0]?.body as EdgeQpayInvoiceRequest;
    expect(asked).toMatchObject({ paymentTypeId: 5, amount: '7000.00' });
    expect(within(dialog).getByRole('status')).toHaveTextContent(q.waiting);
    expect(within(dialog).getByText(/s\.qpay\.mn\/test0/)).toBeInTheDocument();
    // Not paid yet: «Шалгах» says so and the payment cannot be printed.
    await user.click(within(dialog).getByRole('button', { name: q.check }));
    await within(dialog).findByText(q.notYet);
    expect(edge.callsTo(`POST /qpay/invoices/${asked.clientId}/check`)).toHaveLength(1);

    // The customer pays; the next look at the edge (the 2 s poll) closes the QR.
    qpay.pay(asked.clientId);
    await waitFor(
      () => expect(screen.queryByRole('dialog', { name: q.title })).not.toBeInTheDocument(),
      { timeout: 4_000 },
    );
    expect(within(pay).getByText(q.paidBadge)).toBeInTheDocument();
    expect(within(pay).getByLabelText(amountOf('QPay'))).toBeDisabled();
    expect(within(pay).getByRole('button', { name: /QPay-ийг хасах/ })).toBeDisabled();

    await user.click(within(pay).getByRole('button', { name: k.pay.print }));
    await user.click(within(pay).getByRole('button', { name: k.pay.receiptChoice.B2C }));
    await screen.findByRole('dialog', { name: k.receipt.title });
    const sale = edge.callsTo('POST /sales')[0]?.body as EdgeSaleRequest;
    expect(sale.tenders).toEqual([
      { kind: 'TRANSFER', paymentTypeId: 5, amount: '7000.00', qpayClientId: asked.clientId },
    ]);
  }, 15_000);

  it('takes a paid invoice at once on «Шалгах» and pays the rest in cash', async () => {
    const { edge, qpay, user, pay } = await openPayment();
    const cash = within(pay).getByLabelText(amountOf('Бэлэн'));
    await user.clear(cash);
    await user.type(cash, '2000');
    await user.click(typeButton(pay, 'QPay'));
    const dialog = await qpayDialog();
    const asked = edge.callsTo('POST /qpay/invoices')[0]?.body as EdgeQpayInvoiceRequest;
    expect(asked.amount).toBe('5000.00');
    qpay.pay(asked.clientId);
    await user.click(within(dialog).getByRole('button', { name: q.check }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: q.title })).not.toBeInTheDocument(),
    );
    await user.click(within(pay).getByRole('button', { name: k.pay.print }));
    await user.click(within(pay).getByRole('button', { name: k.pay.receiptChoice.B2C }));
    await screen.findByRole('dialog', { name: k.receipt.title });
    const sale = edge.callsTo('POST /sales')[0]?.body as EdgeSaleRequest;
    expect(sale.tenders).toEqual([
      { kind: 'CASH', paymentTypeId: 1, amount: '2000.00', tendered: '2000.00' },
      { kind: 'TRANSFER', paymentTypeId: 5, amount: '5000.00', qpayClientId: asked.clientId },
    ]);
  });

  it('cancels an unpaid invoice; the row stays unpaid and the sale cannot be printed', async () => {
    const { edge, user, pay } = await openPayment();
    await user.click(typeButton(pay, 'QPay'));
    const dialog = await qpayDialog();
    const asked = edge.callsTo('POST /qpay/invoices')[0]?.body as EdgeQpayInvoiceRequest;
    await user.click(within(dialog).getByRole('button', { name: q.cancel }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: q.title })).not.toBeInTheDocument(),
    );
    expect(edge.callsTo(`POST /qpay/invoices/${asked.clientId}/cancel`)).toHaveLength(1);
    expect(within(pay).getByText(q.unpaidShort)).toBeInTheDocument();
    // The line above «Баримт хэвлэх» says what is missing: the QR still to be shown.
    expect(within(pay).getByRole('status')).toHaveTextContent(q.open);
    expect(within(pay).getByRole('button', { name: k.pay.print })).toBeDisabled();
    // Shown again, it is a new invoice.
    await user.click(within(pay).getByRole('button', { name: q.open }));
    await qpayDialog();
    const again = edge.callsTo('POST /qpay/invoices')[1]?.body as EdgeQpayInvoiceRequest;
    expect(again.clientId).not.toBe(asked.clientId);
  });

  it('takes the payment when the customer paid while the cashier cancelled', async () => {
    const { edge, qpay, user, pay } = await openPayment();
    await user.click(typeButton(pay, 'QPay'));
    const dialog = await qpayDialog();
    const asked = edge.callsTo('POST /qpay/invoices')[0]?.body as EdgeQpayInvoiceRequest;
    qpay.pay(asked.clientId);
    await user.click(within(dialog).getByRole('button', { name: q.cancel }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: q.title })).not.toBeInTheDocument(),
    );
    expect(within(pay).getByText(q.paidBadge)).toBeInTheDocument();
    expect(within(pay).getByRole('button', { name: k.pay.print })).toBeEnabled();
  });

  it('asks before closing a payment QPay paid, and offers the paid invoice to the next payment', async () => {
    const { edge, qpay, user, pay } = await openPayment();
    await user.click(typeButton(pay, 'QPay'));
    await qpayDialog();
    const asked = edge.callsTo('POST /qpay/invoices')[0]?.body as EdgeQpayInvoiceRequest;
    qpay.pay(asked.clientId);
    await waitFor(
      () => expect(screen.queryByRole('dialog', { name: q.title })).not.toBeInTheDocument(),
      { timeout: 4_000 },
    );
    // Escape does not drop the paid money; «Болих» asks first.
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: k.pay.title })).toBeInTheDocument();
    await user.click(within(pay).getByRole('button', { name: mn.common.cancel }));
    expect(within(pay).getByText(q.cancelWarn)).toBeInTheDocument();
    await user.click(within(pay).getByRole('button', { name: q.cancelConfirm }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: k.pay.title })).not.toBeInTheDocument(),
    );

    // The next payment lists the paid invoice no sale used, and it pays the sale.
    await user.keyboard('{F12}');
    const again = await screen.findByRole('dialog', { name: k.pay.title });
    const unused = await within(again).findByRole('region', { name: q.unused.title });
    await user.click(within(unused).getByRole('button', { name: q.unused.use }));
    expect(within(again).getByText(q.paidBadge)).toBeInTheDocument();
    await user.click(within(again).getByRole('button', { name: k.pay.print }));
    await user.click(within(again).getByRole('button', { name: k.pay.receiptChoice.B2C }));
    await screen.findByRole('dialog', { name: k.receipt.title });
    const sale = edge.callsTo('POST /sales')[0]?.body as EdgeSaleRequest;
    expect(sale.tenders).toEqual([
      { kind: 'TRANSFER', paymentTypeId: 5, amount: '7000.00', qpayClientId: asked.clientId },
    ]);
  }, 15_000);
});
