import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { Decimal } from '@tugeel/shared/money';
import type { EdgeQuoteRequest } from '@tugeel/shared/pos';
import type { EdgeSaleRequest } from '@tugeel/shared/pos';
import { bonusSplit } from '@tugeel/shared/pricing';
import { describe, expect, it } from 'vitest';
import { wedgeScan } from '@/test/scan';
import { SESSION_STORAGE_KEY } from './edge-client';
import {
  APPROVAL_CODE,
  BREAD_BARCODE,
  CASHIER,
  MILK_BARCODE,
  type EdgeCall,
  type EdgeHandler,
  fakeEdge,
  json,
  MILK,
  quoteOf,
  printable,
  problem,
  receiptOf,
  SESSION,
  storeRoutes,
} from './test/fake-edge';
import { renderKiosk } from './test/render-kiosk';

const k = mn.posKiosk;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const qtyField = (name: string) => screen.getByLabelText(k.sale.qtyFor.replace('{{name}}', name));
const lastQuote = (edge: ReturnType<typeof fakeEdge>) => edge.callsTo('POST /quote').at(-1)?.body;

async function openSale(routes: Record<string, EdgeHandler> = {}) {
  const edge = fakeEdge(storeRoutes(routes));
  renderKiosk(edge, { device: 'device-1', session: 'session-1', cashierId: CASHIER.userId });
  const scanBox = await screen.findByLabelText(k.sale.scanLabel);
  await waitFor(() => expect(scanBox).toHaveFocus());
  return edge;
}

describe('kiosk: the sale screen', () => {
  it('adds a scanned product, prices it at the edge, and makes it 2 on a second scan', async () => {
    const edge = await openSale();
    expect(screen.getByText(k.sale.empty)).toBeInTheDocument();
    expect(await screen.findByRole('status', { name: /Холбогдсон/ })).toBeInTheDocument();

    await wedgeScan(MILK_BARCODE);
    expect(await screen.findByText('Сүү 1л')).toBeInTheDocument();
    await waitFor(() =>
      expect(lastQuote(edge)).toEqual({ lines: [{ productUnitId: 11, qty: '1' }] }),
    );
    await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('3,500₮'));

    await wedgeScan(MILK_BARCODE);
    await waitFor(() => expect(qtyField('Сүү 1л (ш)')).toHaveValue('2'));
    await waitFor(() =>
      expect(lastQuote(edge)).toEqual({ lines: [{ productUnitId: 11, qty: '2' }] }),
    );
    await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('7,000₮'));
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(2);
    expect(edge.callsTo(`GET /products/barcode/${MILK_BARCODE}`)).toHaveLength(2);
  });

  it('shows the receipt number the sale will take from the first line on', async () => {
    const edge = await openSale({
      'GET /sales/next-number': () => json({ number: 'К1-261017-0004' }),
    });
    const label = k.sale.receiptNumber.replace('{{number}}', 'К1-261017-0004');
    expect(screen.queryByText(label)).toBeNull();
    await wedgeScan(MILK_BARCODE);
    expect(await screen.findByText(label)).toBeInTheDocument();
    expect(edge.callsTo('GET /sales/next-number')).toHaveLength(1);
  });

  it('says so for an unknown barcode', async () => {
    await openSale();
    await wedgeScan('4006381333948');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      mn.scan.notFound.replace('{{code}}', '4006381333948'),
    );
  });

  it('pays the exact cash with F12, 1 and Enter twice, then shows the receipt', async () => {
    const edge = await openSale();
    const user = userEvent.setup();
    await wedgeScan(MILK_BARCODE);
    await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('3,500₮'));

    await user.keyboard('{F12}');
    const pay = await screen.findByRole('dialog', { name: k.pay.title });
    await user.keyboard('1');
    expect(
      within(pay).getByLabelText(k.pay.rows.amount.replace('{{name}}', mn.pos.tenderKinds.CASH)),
    ).toHaveValue('3,500');
    await user.keyboard('{Enter}');
    // «Баримт хэвлэх» asks the receipt: «Хувь хүн НӨАТ» has the focus.
    expect(within(pay).getByRole('button', { name: k.pay.receiptChoice.B2C })).toHaveFocus();
    await user.keyboard('{Enter}');

    const receipt = await screen.findByRole('dialog', { name: k.receipt.title });
    const sale = edge.callsTo('POST /sales')[0]?.body as EdgeSaleRequest;
    expect(sale.clientId).toMatch(UUID);
    expect(sale.lines).toEqual([{ productUnitId: 11, qty: '1' }]);
    expect(sale.tenders).toEqual([
      { kind: 'CASH', paymentTypeId: null, amount: '3500.00', tendered: '3500.00' },
    ]);
    expect(sale.receiptType).toBe('B2C');
    expect(within(receipt).getByText('POS: К1-261017-0004')).toBeInTheDocument();
    expect(within(receipt).getByText(k.receipt.test)).toBeInTheDocument();
    // The receipt prints no change (owner 2026-12-02).
    expect(within(receipt).queryByText(mn.pos.fields.change)).toBeNull();

    // «Шинэ борлуулалт (Enter)» has the focus: Enter starts the next sale with an empty cart.
    expect(within(receipt).getByRole('button', { name: k.receipt.newSale })).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText(k.sale.empty)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText(k.sale.scanLabel)).toHaveFocus());
  });

  it('starts the next sale when a product is scanned over the receipt', async () => {
    const edge = await openSale();
    const user = userEvent.setup();
    await wedgeScan(MILK_BARCODE);
    await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('3,500₮'));
    await user.keyboard('{F12}');
    await screen.findByRole('dialog', { name: k.pay.title });
    await user.keyboard('1');
    await user.keyboard('{Enter}');
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog', { name: k.receipt.title });

    await wedgeScan(MILK_BARCODE);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(qtyField('Сүү 1л (ш)')).toHaveValue('1'));
    expect(edge.callsTo('POST /sales')).toHaveLength(1);
  });

  it('adds a cash row and a card row, shows the change of a larger note', async () => {
    const edge = await openSale();
    const user = userEvent.setup();
    await wedgeScan(MILK_BARCODE);
    await wedgeScan(MILK_BARCODE);
    await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('7,000₮'));

    await user.click(screen.getByRole('button', { name: k.sale.pay }));
    const pay = await screen.findByRole('dialog', { name: k.pay.title });
    // Cash opens for it all; less cash leaves the rest to the card.
    const cash = within(pay).getByLabelText(
      k.pay.rows.amount.replace('{{name}}', mn.pos.tenderKinds.CASH),
    );
    expect(cash).toHaveValue('7,000');
    await user.clear(cash);
    await user.type(cash, '5000');
    await user.click(
      within(pay).getByRole('button', { name: new RegExp(`^[0-9]+ ?${mn.pos.tenderKinds.CARD}$`) }),
    );
    const card = within(pay).getByLabelText(
      k.pay.rows.amount.replace('{{name}}', mn.pos.tenderKinds.CARD),
    );
    expect(card).toHaveValue('2,000');
    // A larger note: the cashier types what was handed over (the shown text has commas).
    await user.clear(cash);
    await user.type(cash, '10000');
    expect(cash).toHaveValue('10,000');
    expect(within(pay).getByText(k.pay.change).nextElementSibling).toHaveTextContent('5,000₮');
    await user.click(within(pay).getByRole('button', { name: k.pay.print }));
    await user.click(within(pay).getByRole('button', { name: k.pay.receiptChoice.B2C }));

    const receipt = await screen.findByRole('dialog', { name: k.receipt.title });
    const sale = edge.callsTo('POST /sales')[0]?.body as EdgeSaleRequest;
    expect(sale.tenders).toEqual([
      { kind: 'CASH', paymentTypeId: null, amount: '5000.00', tendered: '10000.00' },
      { kind: 'CARD', paymentTypeId: null, amount: '2000.00', terminalId: null, rrn: null },
    ]);
    // The change to hand back stands large above the receipt; the receipt itself prints none
    // (owner 2026-12-02).
    const changes = within(receipt).getAllByText(mn.pos.fields.change);
    expect(changes).toHaveLength(1);
    expect(changes[0]?.nextElementSibling).toHaveTextContent('5,000₮');
  });

  it('keeps the client id when a payment is tried again', async () => {
    let tries = 0;
    const edge = await openSale({
      'POST /sales': (call) => {
        tries += 1;
        return tries === 1
          ? problem('INTERNAL_ERROR', 500)
          : json(printable(receiptOf(call.body as EdgeSaleRequest)));
      },
    });
    const user = userEvent.setup();
    await wedgeScan(MILK_BARCODE);
    await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('3,500₮'));
    await user.keyboard('{F12}');
    const pay = await screen.findByRole('dialog', { name: k.pay.title });
    await user.keyboard('1');
    await user.keyboard('{Enter}');
    await user.keyboard('{Enter}');
    expect(await within(pay).findByRole('alert')).toHaveTextContent(mn.errors.INTERNAL_ERROR);
    await user.click(within(pay).getByRole('button', { name: k.pay.receiptChoice.B2C }));
    await screen.findByRole('dialog', { name: k.receipt.title });
    const [first, second] = edge.callsTo('POST /sales').map((call) => call.body as EdgeSaleRequest);
    expect(first?.clientId).toMatch(UUID);
    expect(second?.clientId).toBe(first?.clientId);
  });

  it('marks a product without a price and refuses to take the payment', async () => {
    await openSale();
    await wedgeScan(BREAD_BARCODE);
    expect(await screen.findByText('Талх')).toBeInTheDocument();
    expect(await screen.findByText(k.sale.unpricedBlock)).toBeInTheDocument();
    expect(screen.getAllByText(k.sale.unpriced).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: k.sale.pay })).toBeDisabled();
  });

  it('finds a product in the one search field (F6): one row in its base unit, with its price', async () => {
    const edge = await openSale();
    const user = userEvent.setup();
    await user.keyboard('{F6}');
    const field = screen.getByLabelText(k.sale.scanLabel);
    await waitFor(() => expect(field).toHaveFocus());
    await user.type(field, 'сүү');
    // The box of 12 is not offered (owner 2026-11-05); a scan of its barcode still adds it.
    const options = await screen.findAllByRole('option');
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent('3,500');
    await user.keyboard('{ArrowDown}{Enter}');

    expect(qtyField('Сүү 1л (ш)')).toHaveValue('1');
    await waitFor(() =>
      expect(lastQuote(edge)).toEqual({ lines: [{ productUnitId: 11, qty: '1' }] }),
    );
    await waitFor(() => expect(screen.getByLabelText(k.sale.scanLabel)).toHaveFocus());
  });

  it('shows a line on the bulk price against the supermarket price', async () => {
    await openSale({
      'POST /quote': (call) => {
        const quote = quoteOf(call.body as EdgeQuoteRequest);
        return json({
          ...quote,
          lines: quote.lines.map((line) => ({
            ...line,
            bulk: { retailPrice: '3885.00', bulkPrice: '3675.00' },
          })),
        });
      },
    });
    await wedgeScan(MILK_BARCODE);
    expect(await screen.findByText(k.sale.priceBulk)).toBeInTheDocument();
    expect(screen.getByText(k.sale.priceRetail)).toBeInTheDocument();
    expect(screen.getByText(/3,885/)).toBeInTheDocument();
    expect(screen.getByText(/3,675/)).toBeInTheDocument();
    // The totals show what the bulk price takes off: (3,885 − 3,675) × 1.
    expect(screen.getByText(k.sale.bulkSaving).nextElementSibling).toHaveTextContent('−210₮');
  });

  it('says from how many pieces the bulk price applies, on the line and below it (owner 2026-11-17)', async () => {
    const offer = { fromQtyBase: '6.000', baseUom: 'ш', bulkPrice: '3200.00' };
    await openSale({
      'POST /quote': (call) => {
        const quote = quoteOf(call.body as EdgeQuoteRequest);
        return json({
          ...quote,
          lines: quote.lines.map((line) => ({
            ...line,
            // The fake edge reaches the bulk price at 6 pieces of the cart.
            bulk: new Decimal(line.qty).gte(6)
              ? { retailPrice: '3500.00', bulkPrice: '3200.00' }
              : null,
            bulkOffer: offer,
          })),
        });
      },
    });
    await wedgeScan(MILK_BARCODE);
    expect(await screen.findByText('6 ш-ээс бөөний 3,200₮')).toBeInTheDocument();
    expect(screen.queryByText('6 ш-ээс дээш')).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(qtyField('Сүү 1л (ш)'));
    await user.keyboard('6{Enter}');
    expect(await screen.findByText('6 ш-ээс дээш')).toBeInTheDocument();
    expect(screen.getByText(k.sale.priceBulk)).toBeInTheDocument();
    expect(screen.queryByText('6 ш-ээс бөөний 3,200₮')).not.toBeInTheDocument();
  });

  it('shows no threshold when the edge sends none', async () => {
    await openSale();
    await wedgeScan(MILK_BARCODE);
    await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('3,500₮'));
    expect(screen.queryByText(/-ээс/)).not.toBeInTheDocument();
  });

  it('shows the bulk price and its threshold in the search results', async () => {
    await openSale({
      'GET /products/search': () =>
        json([
          {
            ...MILK,
            units: MILK.units.map((unit) => ({
              ...unit,
              bulkOffer: unit.isBase
                ? { fromQtyBase: '12', baseUom: 'ш', bulkPrice: '3200.00' }
                : null,
            })),
          },
        ]),
    });
    const user = userEvent.setup();
    await user.keyboard('{F6}');
    await user.type(screen.getByLabelText(k.sale.scanLabel), 'сүү');
    const options = await screen.findAllByRole('option');
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent('3,500');
    expect(within(options[0] as HTMLElement).getByText('12 ш-ээс 3,200₮')).toBeInTheDocument();
  });

  it('adds the product when its barcode lands in the quantity box, however slow the scanner (owner 2026-12-31)', async () => {
    const edge = await openSale();
    await wedgeScan(MILK_BARCODE);
    const qty = await waitFor(() => qtyField('Сүү 1л (ш)'));

    // Typed keys, as a slow scanner's: the detector reads them as a person's.
    const user = userEvent.setup();
    const typed = async (text: string) => {
      await user.click(qty);
      fireEvent.change(qty, { target: { value: text } });
      await user.keyboard('{Enter}');
    };
    await typed(BREAD_BARCODE);
    await waitFor(() =>
      expect(lastQuote(edge)).toEqual({
        lines: [
          { productUnitId: 11, qty: '1' },
          { productUnitId: 21, qty: '1' },
        ],
      }),
    );
    expect(edge.callsTo(`GET /products/barcode/${BREAD_BARCODE}`)).toHaveLength(1);
    expect(qty).toHaveValue('1');

    // A number that is no product's barcode is refused and changes nothing.
    await typed('123456');
    expect(await screen.findByText(k.sale.qtyTooLarge.replace('{{max}}', '9,999'))).toBeVisible();
    expect(qty).toHaveValue('1');
    await typed('9999');
    await waitFor(() => expect(qty).toHaveValue('9,999'));
  });

  it('changes the selected line with + / − and removes it with Delete', async () => {
    // Without a supervisor asked for (the store's setting), a void is only logged (ADR-0104).
    const edge = await openSale({
      'GET /session': () => json({ ...SESSION, approvalRequired: false }),
    });
    const user = userEvent.setup();
    await wedgeScan(MILK_BARCODE);
    const qty = await waitFor(() => qtyField('Сүү 1л (ш)'));

    await user.keyboard('+');
    await waitFor(() => expect(qty).toHaveValue('2'));
    await user.keyboard('-');
    await waitFor(() => expect(qty).toHaveValue('1'));
    await user.click(
      screen.getByRole('button', { name: k.sale.increase.replace('{{name}}', 'Сүү 1л (ш)') }),
    );
    await waitFor(() => expect(qty).toHaveValue('2'));
    expect(screen.getByLabelText(k.sale.scanLabel)).toHaveFocus();
    await user.keyboard('{Delete}');
    expect(await screen.findByText(k.sale.empty)).toBeInTheDocument();
    expect(edge.callsTo('POST /voids').map((call) => call.body)).toEqual([
      expect.objectContaining({
        reason: 'QTY_REDUCED',
        lines: [{ productUnitId: 11, qty: '1' }],
        approval: null,
      }),
      expect.objectContaining({
        reason: 'LINE_REMOVED',
        lines: [{ productUnitId: 11, qty: '2' }],
        approval: null,
      }),
    ]);
  });

  describe('an N+M entered by the quantity paid for (owner 2026-11-17)', () => {
    /** The fake edge with milk pieces on an N+M: the pieces that leave, of which every N+M has M free. */
    const bonusQuote =
      (n: number, m: number, paidEntry = true) =>
      (call: EdgeCall) => {
        const quote = quoteOf(call.body as EdgeQuoteRequest);
        const lines = quote.lines.map((line) => {
          if (line.productUnitId !== 11) return { ...line, bonus: null };
          const split = bonusSplit(new Decimal(line.qty), new Decimal(n), new Decimal(m));
          const price = new Decimal(line.unitPrice ?? '0');
          const total = price.times(split.paid);
          return {
            ...line,
            unitPrice: total.div(line.qty).toDecimalPlaces(2).toFixed(2),
            total: total.toFixed(2),
            discount: price.times(split.free).toFixed(2),
            bonus: {
              n: String(n),
              m: String(m),
              freeQty: split.free.toFixed(),
              paidQty: split.paid.toFixed(),
              freeAmount: price.times(split.free).toFixed(2),
              paidEntry,
            },
          };
        });
        const total = lines.reduce((sum, line) => sum.plus(line.total ?? '0'), new Decimal(0));
        return json({ ...quote, lines, total: total.toFixed(2) });
      };
    const hint = (free: string, deal: string) =>
      k.sale.bonusFree.replace('{{free}}', free).replace('{{uom}}', 'ш').replace('{{deal}}', deal);

    it('sends 30 for 20 typed on a 2+1 and shows «20 (10ш урамшуулал 2+1)»', async () => {
      const edge = await openSale({ 'POST /quote': bonusQuote(2, 1) });
      const user = userEvent.setup();
      await wedgeScan(MILK_BARCODE);
      await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('3,500₮'));
      // One piece: nothing free yet.
      expect(screen.queryByText(/урамшуулал/)).toBeNull();

      await user.click(qtyField('Сүү 1л (ш)'));
      await user.keyboard('20{Enter}');
      await waitFor(() =>
        expect(lastQuote(edge)).toEqual({ lines: [{ productUnitId: 11, qty: '30' }] }),
      );
      await waitFor(() => expect(qtyField('Сүү 1л (ш)')).toHaveValue('20'));
      expect(await screen.findByText(hint('10', '2+1'))).toBeInTheDocument();
      await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('70,000₮'));
      // The price is per piece paid for, and the free pieces are not shown as a discount.
      const row = qtyField('Сүү 1л (ш)').closest('tr') as HTMLElement;
      expect(within(row).getByText('3,500₮')).toBeInTheDocument();
      expect(within(row).queryByText(/Хөнгөлөлт/)).toBeNull();
    });

    it('adds one paid piece a scan: two scans of a 2+1 send 3 and show «2 (1ш урамшуулал 2+1)»', async () => {
      const edge = await openSale({ 'POST /quote': bonusQuote(2, 1) });
      await wedgeScan(MILK_BARCODE);
      await waitFor(() =>
        expect(lastQuote(edge)).toEqual({ lines: [{ productUnitId: 11, qty: '1' }] }),
      );
      await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('3,500₮'));
      await wedgeScan(MILK_BARCODE);
      await waitFor(() =>
        expect(lastQuote(edge)).toEqual({ lines: [{ productUnitId: 11, qty: '3' }] }),
      );
      await waitFor(() => expect(qtyField('Сүү 1л (ш)')).toHaveValue('2'));
      expect(await screen.findByText(hint('1', '2+1'))).toBeInTheDocument();
    });

    it('takes one paid piece off with −, logging the goods that leave the cart', async () => {
      const edge = await openSale({
        'POST /quote': bonusQuote(2, 1),
        'GET /session': () => json({ ...SESSION, approvalRequired: false }),
      });
      const user = userEvent.setup();
      await wedgeScan(MILK_BARCODE);
      await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('3,500₮'));
      await user.keyboard('+');
      await waitFor(() =>
        expect(lastQuote(edge)).toEqual({ lines: [{ productUnitId: 11, qty: '3' }] }),
      );
      await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('7,000₮'));
      await user.keyboard('-');
      await waitFor(() =>
        expect(lastQuote(edge)).toEqual({ lines: [{ productUnitId: 11, qty: '1' }] }),
      );
      expect(qtyField('Сүү 1л (ш)')).toHaveValue('1');
      expect(edge.callsTo('POST /voids').map((call) => call.body)).toEqual([
        expect.objectContaining({
          reason: 'QTY_REDUCED',
          lines: [{ productUnitId: 11, qty: '2' }],
        }),
      ]);
    });

    it('brings a 1+1’s first piece up to its free one when the edge names the program', async () => {
      const edge = await openSale({ 'POST /quote': bonusQuote(1, 1) });
      await wedgeScan(MILK_BARCODE);
      await waitFor(() =>
        expect(lastQuote(edge)).toEqual({ lines: [{ productUnitId: 11, qty: '2' }] }),
      );
      await waitFor(() => expect(qtyField('Сүү 1л (ш)')).toHaveValue('1'));
      expect(await screen.findByText(hint('1', '1+1'))).toBeInTheDocument();
    });

    it('keeps the written quantity of a line the till does not enter by the paid one', async () => {
      const edge = await openSale({ 'POST /quote': bonusQuote(2, 1, false) });
      const user = userEvent.setup();
      await wedgeScan(MILK_BARCODE);
      await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('3,500₮'));
      await user.click(qtyField('Сүү 1л (ш)'));
      await user.keyboard('30{Enter}');
      await waitFor(() =>
        expect(lastQuote(edge)).toEqual({ lines: [{ productUnitId: 11, qty: '30' }] }),
      );
      expect(qtyField('Сүү 1л (ш)')).toHaveValue('30');
      expect(await screen.findByText(hint('10', '2+1'))).toBeInTheDocument();
    });

    it('changes nothing for a product without one', async () => {
      const edge = await openSale({
        'POST /quote': (call) => json(quoteOf(call.body as EdgeQuoteRequest)),
      });
      const user = userEvent.setup();
      await wedgeScan(MILK_BARCODE);
      await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('3,500₮'));
      await user.click(qtyField('Сүү 1л (ш)'));
      await user.keyboard('20{Enter}');
      await waitFor(() =>
        expect(lastQuote(edge)).toEqual({ lines: [{ productUnitId: 11, qty: '20' }] }),
      );
      expect(qtyField('Сүү 1л (ш)')).toHaveValue('20');
      expect(screen.queryByText(/урамшуулал/)).toBeNull();
    });
  });

  it('asks before cancelling the sale', async () => {
    await openSale({ 'GET /session': () => json({ ...SESSION, approvalRequired: false }) });
    const user = userEvent.setup();
    await wedgeScan(MILK_BARCODE);
    await screen.findByText('Сүү 1л');
    await user.click(screen.getByRole('button', { name: k.sale.cancel }));
    const ask = await screen.findByRole('dialog', { name: k.sale.cancelTitle });
    await user.click(within(ask).getByRole('button', { name: k.sale.cancel }));
    expect(await screen.findByText(k.sale.empty)).toBeInTheDocument();
  });

  it('goes back to the same cashier’s PIN when the session expired, keeping the cart', async () => {
    const edge = await openSale({
      [`GET /products/barcode/${BREAD_BARCODE}`]: () => problem('POS_SESSION_EXPIRED', 401),
      'POST /auth/pin': () =>
        json({ token: 'session-2', expiresAt: '2026-10-18T01:00:00.000Z', cashier: CASHIER }),
    });
    const user = userEvent.setup();
    await wedgeScan(MILK_BARCODE);
    await screen.findByText('Сүү 1л');
    await wedgeScan(BREAD_BARCODE);

    expect(await screen.findByText(mn.errors.POS_SESSION_EXPIRED)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: CASHIER.fullName })).toBeInTheDocument();
    expect(sessionStorage.getItem(`${SESSION_STORAGE_KEY}@К1`)).toBeNull();

    await user.keyboard('112233');
    expect(await screen.findByText('Сүү 1л')).toBeInTheDocument();
    expect(sessionStorage.getItem(`${SESSION_STORAGE_KEY}@К1`)).toBe('session-2');
    expect(edge.callsTo('POST /auth/pin')[0]?.body).toEqual({ userId: 7, pin: '112233' });
  });

  it('shows the edge as offline with the documents still to send', async () => {
    await openSale({
      'GET /health': () =>
        json({
          status: 'ok',
          version: 'test',
          node: null,
          snapshot: { version: 'v1', pulledAt: null, products: 2 },
          central: { reachable: false, lastPullAt: null, lastPushAt: null },
          outbox: { pending: 3, rejected: 0 },
        }),
    });
    expect(await screen.findByRole('status', { name: /3 хүлээгдэж буй/ })).toBeInTheDocument();
  });
});

it('quotes one ordinary scan as five marked down and three ordinary units, then pins that allocation for payment', async () => {
  const quoteKey = 'a'.repeat(64);
  const edge = await openSale({
    'POST /quote': (call) => {
      const quote = quoteOf(call.body as EdgeQuoteRequest);
      const line = quote.lines[0];
      if (line?.qty !== '8') return json(quote);
      line.expiryParts = [
        {
          clearance: true,
          qty: '5',
          uomName: 'ш',
          unitPrice: '500.00',
          total: '2500.00',
          bonus: null,
        },
        {
          clearance: false,
          qty: '3',
          uomName: 'ш',
          unitPrice: '3500.00',
          total: '10500.00',
          bonus: null,
        },
      ];
      line.unitPrice = '1625.00';
      line.total = '13000.00';
      return json({ ...quote, total: line.total, subtotal: line.total, quoteKey });
    },
  });
  const user = userEvent.setup();
  await wedgeScan(MILK_BARCODE);
  await user.click(await waitFor(() => qtyField('Сүү 1л (ш)')));
  await user.keyboard('{Control>}a{/Control}8{Enter}');
  await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('13,000₮'));
  const table = screen.getByRole('table');
  expect(table).toHaveTextContent(mn.expiry.commerce.variant + ' · 5 ш');
  expect(table).toHaveTextContent(mn.expiry.commerce.regularPrice + ' · 3 ш');
  expect(table).not.toHaveTextContent('1,625₮');
  await user.keyboard('{F12}');
  await screen.findByRole('dialog', { name: k.pay.title });
  await user.keyboard('1{Enter}{Enter}');
  await waitFor(() =>
    expect(edge.callsTo('POST /sales')[0]?.body).toMatchObject({
      lines: [{ productUnitId: 11, qty: '8' }],
      quoteKey,
      tenders: [{ amount: '13000.00' }],
    }),
  );
});

it('keeps a scanned expiry label distinct from fresh goods through the actual sale request', async () => {
  const barcode = 'BTOEXP-7';
  const edge = await openSale({
    [`GET /products/barcode/${barcode}`]: () =>
      json({ product: MILK, unitId: 11, expiryBarcode: barcode }),
    'POST /quote': (call) => {
      const request = call.body as EdgeQuoteRequest;
      const quoted = quoteOf(request);
      quoted.lines = quoted.lines.map((line, index) => {
        const expiryBarcode = request.lines[index]?.expiryBarcode;
        return expiryBarcode
          ? {
              ...line,
              expiryBarcode,
              unitPrice: '500.00',
              total: new Decimal(500).times(line.qty).toFixed(2),
            }
          : line;
      });
      quoted.total = quoted.lines
        .reduce((sum, line) => sum.plus(line.total ?? 0), new Decimal(0))
        .toFixed(2);
      quoted.subtotal = quoted.total;
      return json(quoted);
    },
  });
  await wedgeScan(MILK_BARCODE);
  screen.getByLabelText<HTMLInputElement>(k.sale.scanLabel).blur();
  await wedgeScan(barcode);
  await wedgeScan(barcode);
  await waitFor(() =>
    expect(lastQuote(edge)).toEqual({
      lines: [
        { productUnitId: 11, qty: '1' },
        { productUnitId: 11, qty: '2', expiryBarcode: barcode },
      ],
    }),
  );
  const rows = within(screen.getByRole('table')).getAllByRole('row');
  expect(rows).toHaveLength(3);
  // The newest scan on top, numbered in scan order: the first product stays «1» at the bottom.
  expect(rows[1]).toHaveTextContent(new RegExp(`^2.*${mn.expiry.commerce.variant}`));
  expect(rows[2]).toHaveTextContent(/^1/);
  expect(edge.callsTo('POST /voids')).toHaveLength(0);
  expect(screen.queryByText(new RegExp(barcode))).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('4,500'));
  const user = userEvent.setup();
  const markedName = `Сүү 1л (ш) · ${mn.expiry.commerce.variant}`;
  await user.click(
    screen.getByRole('button', { name: k.sale.increase.replace('{{name}}', markedName) }),
  );
  await waitFor(() => expect(qtyField(markedName)).toHaveValue('3'));
  expect(qtyField('Сүү 1л (ш)')).toHaveValue('1');
  await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('5,000'));
  await user.click(qtyField(markedName));
  await user.keyboard('{Control>}a{/Control}4{Enter}');
  await waitFor(() => expect(qtyField(markedName)).toHaveValue('4'));
  expect(qtyField('Сүү 1л (ш)')).toHaveValue('1');
  await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('5,500'));
  await user.click(
    screen.getByRole('button', { name: k.sale.remove.replace('{{name}}', markedName) }),
  );
  const approval = await screen.findByRole('dialog', { name: k.approval.titles.LINE_REMOVED });
  // ADR-0270: the one-minute correction code, sent as its sixth digit is typed.
  const code = within(approval).getByLabelText(k.approval.code);
  await waitFor(() => expect(code).toHaveFocus());
  await user.type(code, APPROVAL_CODE);
  await waitFor(() =>
    expect(screen.queryByLabelText(k.sale.qtyFor.replace('{{name}}', markedName))).toBeNull(),
  );
  expect(qtyField('Сүү 1л (ш)')).toHaveValue('1');
  await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('3,500'));
  expect(edge.callsTo('POST /voids')[0]?.body).toEqual(
    expect.objectContaining({
      reason: 'LINE_REMOVED',
      lines: [{ productUnitId: 11, qty: '4', expiryBarcode: barcode }],
    }),
  );
  await wedgeScan(barcode);
  await wedgeScan(barcode);
  await waitFor(() => expect(qtyField(markedName)).toHaveValue('2'));
  await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('4,500'));
  await user.keyboard('{F12}');
  await screen.findByRole('dialog', { name: k.pay.title });
  await user.keyboard('1');
  await user.keyboard('{Enter}');
  await user.keyboard('{Enter}');
  await waitFor(() => expect(edge.callsTo('POST /sales')).toHaveLength(1));
  const sale = edge.callsTo('POST /sales')[0]?.body as EdgeSaleRequest;
  expect(sale.lines).toEqual([
    { productUnitId: 11, qty: '1' },
    { productUnitId: 11, qty: '2', expiryBarcode: barcode },
  ]);
  expect(JSON.stringify(sale.lines)).not.toMatch(/cost|liable|payrollMonth/i);
});
