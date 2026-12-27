import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { PRINT_KINDS } from '@tugeel/shared/sales';
import { describe, expect, it, vi } from 'vitest';
import { calls, list, WH1, warehouses } from '@/test/inventory-fixtures';
import { ADMIN_ME, json, renderApp, signedIn } from '@/test/render-app';
import { lineOf, linePart, PIPELINE } from '@/test/sales-fixtures';

type Schemas = components['schemas'];
const STAMP = '2026-10-15T02:00:00.000Z';
const WH2: Schemas['Warehouse'] = { ...WH1, id: 2, code: 'WH2', name: 'Хоёрдугаар агуулах' };
const PAPER_KEY = 'tugeel.printFormat.v1';

const order = (id: number, fields: Partial<Schemas['SalesOrderDetail']> = {}) =>
  ({
    id,
    number: `20261015_000${id}`,
    channel: 'ADMIN',
    status: 'CONFIRMED',
    customerId: 9,
    customerCode: '1001',
    customerName: 'Номин дэлгүүр',
    customerOverdue: null,
    fulfilment: 'PICKUP',
    deliveryDate: '2026-10-16',
    urgent: false,
    promisedAt: null,
    addressId: null,
    addressText: null,
    addressLat: null,
    addressLng: null,
    contactName: null,
    contactPhone: null,
    paymentMethod: 'CASH',
    note: null,
    priceDate: '2026-10-15',
    subtotal: '1000',
    discountTotal: '0',
    total: '1000',
    submittedAt: STAMP,
    confirmedAt: STAMP,
    cancelledAt: null,
    cancelReason: null,
    boardId: 1,
    boardName: 'Хөвсгөл',
    pipelineId: 10,
    pipelineName: 'Бөөний борлуулалт',
    stageId: 2,
    stageName: 'Нярав Хяналт',
    stageEnteredAt: STAMP,
    pickedAt: null,
    deliveredAt: null,
    archivedAt: null,
    createdByName: null,
    canEdit: true,
    createdAt: STAMP,
    updatedAt: STAMP,
    lines: [],
    events: [],
    picks: [],
    changes: [],
    excludedLines: [],
    loading: null,
    batchId: null,
    moves: [],
    ...fields,
  }) satisfies Schemas['SalesOrderDetail'];

const lineCount = (count: number) => mn.sales.order.lineCount.replace('{{count}}', String(count));

describe('printing orders', () => {
  it('prints one document per order, the delivery note without the drafts', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const fetchMock = signedIn(ADMIN_ME, {
      'GET /api/v1/warehouses': warehouses,
      'GET /api/v1/sales-orders/batch': () =>
        json([
          order(5),
          order(6, { status: 'DRAFT', total: null, subtotal: null, priceDate: null }),
        ]),
    });
    renderApp('/sales/print/DELIVERY_NOTE?ids=5,6', fetchMock);
    expect(
      await screen.findByRole('heading', {
        name: `${mn.sales.printKinds.DELIVERY_NOTE} · 20261015_0005`,
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/20261015_0006/)).toBeNull();
    const [request] = calls(fetchMock, 'GET', '/api/v1/sales-orders/batch');
    expect(new URL(request?.url ?? '').searchParams.get('ids')).toBe('5,6');
    // No paper named and none chosen on this computer: A4.
    expect(document.querySelector('[data-format]')).toHaveAttribute('data-format', 'A4');
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    print.mockRestore();
  });

  it('prints the pick list per warehouse on the 80 mm roll, without the order’s facts', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const fetchMock = signedIn(ADMIN_ME, {
      'GET /api/v1/warehouses': () => list([WH1, WH2]),
      'GET /api/v1/sales-orders/5': () =>
        json(
          order(5, {
            paymentMethod: 'CREDIT',
            createdByName: 'Систем Админ',
            lines: [
              lineOf(1, 1),
              lineOf(2, 2),
              lineOf(3, 1, { pickBinCode: 'A-01-01', qtyPicked: '12' }),
            ],
          }),
        ),
    });
    renderApp('/sales/orders/5/print/PICK_LIST?format=80mm', fetchMock);
    // A section per warehouse, its lines counted (ADR-0058).
    expect(
      await screen.findByRole('heading', { name: `${WH1.name} · ${lineCount(2)}` }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: `${WH2.name} · ${lineCount(1)}` }),
    ).toBeInTheDocument();
    // Each torn-off part names the store it is for, and nothing else of the customer (2026-12-23).
    for (const [warehouse, count] of [
      [WH1, 2],
      [WH2, 1],
    ] as const) {
      const heading = screen.getByRole('heading', {
        name: `${warehouse.name} · ${lineCount(count)}`,
      });
      expect(heading.parentElement).toHaveTextContent(
        `Номин дэлгүүр${warehouse.name} · ${lineCount(count)}`,
      );
    }
    // The order's facts and «Бэлдсэн» are for A4 alone (owner 2026-12-27).
    const picked = mn.sales.documentTemplates.columns.PICKED;
    expect(screen.queryByText(mn.sales.paymentMethods.CREDIT)).toBeNull();
    expect(screen.queryByText('Систем Админ')).toBeNull();
    expect(screen.queryByText(new RegExp(`${picked}:`))).toBeNull();
    expect(screen.getByText(`${mn.sales.pick.bin}: A-01-01`)).toBeInTheDocument();
    // The roll: no margins and no size of its own, the printer's driver gives them.
    expect(document.querySelector('[data-format]')).toHaveAttribute('data-format', 'MM80');
    expect(
      [...document.querySelectorAll('style')].some((style) =>
        style.innerHTML.includes('@page { margin: 0; }'),
      ),
    ).toBe(true);
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    // Switching to A4 here keeps A4 for this computer.
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: mn.sales.print.formats.A4 }));
    expect(document.querySelector('[data-format]')).toHaveAttribute('data-format', 'A4');
    expect(localStorage.getItem(PAPER_KEY)).toBe('a4');
    expect(screen.getByText(mn.sales.paymentMethods.CREDIT)).toBeInTheDocument();
    expect(screen.getByText('Систем Админ')).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader', { name: picked })).toHaveLength(2);
    // The A4 sheet is not torn: the store stands once, in the order's facts.
    expect(screen.queryByText('Номин дэлгүүр')).toBeNull();
    expect(
      screen.getByRole('heading', { name: `${WH2.name} · ${lineCount(1)}` }),
    ).toBeInTheDocument();
    print.mockRestore();
  });

  it.each(PRINT_KINDS)('says how a sale is paid and nothing of it on a hall’s %s', async (kind) => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const fetchMock = signedIn(ADMIN_ME, {
      'GET /api/v1/warehouses': warehouses,
      'GET /api/v1/sales-pipelines/10': () => json(PIPELINE),
      'GET /api/v1/sales-pipelines/11': () => json({ ...PIPELINE, id: 11, kind: 'TRANSFER' }),
      'GET /api/v1/sales-orders/batch': () => json([order(5, { pipelineId: 11 }), order(6)]),
    });
    renderApp(`/sales/print/${kind}?ids=5,6&format=a4`, fetchMock);
    const sheetOf = async (id: number) => {
      const name = `${mn.sales.printKinds[kind]} · 20261015_000${id}`;
      return (await screen.findByRole('heading', { name })).closest('section');
    };
    const { customer, paymentMethod } = mn.sales.order;
    const hall = await sheetOf(5);
    expect(hall).toHaveTextContent(customer);
    expect(hall).not.toHaveTextContent(paymentMethod);
    expect(await sheetOf(6)).toHaveTextContent(`${paymentMethod}${mn.sales.paymentMethods.CASH}`);
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    print.mockRestore();
  });

  it('takes the paper this computer chose when the address names none', async () => {
    localStorage.setItem(PAPER_KEY, '80mm');
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const fetchMock = signedIn(ADMIN_ME, {
      'GET /api/v1/warehouses': warehouses,
      'GET /api/v1/sales-orders/5': () =>
        json(order(5, { subtotal: '12000', total: '12000', lines: [lineOf(1, 1)] })),
    });
    renderApp('/sales/orders/5/print/DELIVERY_NOTE', fetchMock);
    expect(
      await screen.findByRole('heading', {
        name: `${mn.sales.printKinds.DELIVERY_NOTE} · 20261015_0005`,
      }),
    ).toBeInTheDocument();
    expect(document.querySelector('[data-format]')).toHaveAttribute('data-format', 'MM80');
    expect(screen.getByRole('tab', { name: mn.sales.print.formats.MM80 })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByText('12Ш')).toBeInTheDocument();
    expect(screen.getByText('1,000')).toBeInTheDocument();
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '-' })).toBeInTheDocument();
    expect(screen.queryByText(/хайрцаг/)).toBeNull();
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    print.mockRestore();
  });

  it('prints once although the page draws again while the print is pending', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const fetchMock = signedIn(ADMIN_ME, {
      // The names arrive after the order: the print waits for them.
      'GET /api/v1/warehouses': () =>
        new Promise<Response>((resolve) => setTimeout(() => resolve(list([WH1, WH2])), 120)),
      'GET /api/v1/sales-orders/5': () => json(order(5, { lines: [lineOf(1, 1), lineOf(2, 2)] })),
    });
    renderApp('/sales/orders/5/print/PICK_LIST?format=a4', fetchMock);
    expect(
      await screen.findByRole('heading', { name: `${WH2.name} · ${lineCount(1)}` }),
    ).toBeInTheDocument();
    // A new paper within the 300 ms draws the page again; the pending print still comes.
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: mn.sales.print.formats.MM80 }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    expect(document.title).toBe(`20261015_0005 · ${mn.sales.printKinds.PICK_LIST}`);
    print.mockRestore();
  });

  it('prints a delivery note on A4 in pieces, the total unchanged', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const box = {
      ...linePart,
      qty: '2',
      factorSnapshot: '24',
      qtyBase: '48',
      unitPrice: '25000',
      subtotal: '50000',
      total: '50000',
    };
    const pieces = {
      ...linePart,
      productUnitId: 101,
      uomName: 'ш',
      qty: '3',
      factorSnapshot: '1',
      qtyBase: '3',
      unitPrice: '1100',
      subtotal: '3300',
      total: '3300',
    };
    const fetchMock = signedIn(ADMIN_ME, {
      'GET /api/v1/warehouses': warehouses,
      'GET /api/v1/sales-orders/5': () =>
        json(
          order(5, {
            subtotal: '53300',
            total: '53300',
            lines: [
              lineOf(1, 1, {
                barcode: '5901234123457',
                qty: '2',
                qtyBase: '51',
                total: '53300',
                parts: [box, pieces],
              }),
            ],
          }),
        ),
    });
    renderApp('/sales/orders/5/print/DELIVERY_NOTE?format=a4', fetchMock);
    expect(await screen.findByText('48Ш')).toBeInTheDocument();
    expect(screen.getByText('5901234123457')).toBeInTheDocument();
    expect(screen.queryByText('901')).toBeNull();
    expect(
      screen.getByRole('columnheader', { name: mn.sales.deliveryPrint.barcode }),
    ).toBeInTheDocument();
    expect(screen.getByText('3Ш')).toBeInTheDocument();
    expect(screen.getByText(/1,041\.67/)).toBeInTheDocument();
    expect(screen.getByText(/1,100/)).toBeInTheDocument();
    expect(screen.getAllByText(/53,300/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/хайрцаг/)).toBeNull();
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    print.mockRestore();
  });

  it('prints a delivery note at the prepared quantities and sums their amounts', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const pieces = (qty: string, unitPrice: string, total: string) => ({
      ...linePart,
      productUnitId: 101,
      uomName: 'ш',
      qty,
      factorSnapshot: '1',
      qtyBase: qty,
      listPrice: unitPrice,
      unitPrice,
      subtotal: total,
      total,
    });
    const piece = { unitName: 'ш', factorSnapshot: '1', qty: '3', qtyBase: '3', qtyApproved: '3' };
    const fetchMock = signedIn(ADMIN_ME, {
      'GET /api/v1/warehouses': warehouses,
      'GET /api/v1/sales-orders/5': () =>
        json(
          order(5, {
            subtotal: '69600',
            total: '69600',
            lines: [
              // Ordered 3, prepared 2: two pieces and their amount.
              lineOf(1, 1, {
                ...piece,
                qtyPicked: '2',
                subtotal: '28200',
                total: '28200',
                parts: [pieces('3', '9400', '28200')],
              }),
              lineOf(2, 1, {
                ...piece,
                qtyPicked: '3',
                subtotal: '29400',
                total: '29400',
                parts: [pieces('3', '9800', '29400')],
              }),
              // Nothing prepared: the sale leaves the line out.
              lineOf(3, 1, {
                ...piece,
                qtyPicked: '0',
                subtotal: '12000',
                total: '12000',
                parts: [pieces('3', '4000', '12000')],
              }),
            ],
          }),
        ),
    });
    renderApp('/sales/orders/5/print/DELIVERY_NOTE?format=80mm', fetchMock);
    expect(await screen.findByText('2Ш')).toBeInTheDocument();
    expect(screen.getByText('3Ш')).toBeInTheDocument();
    expect(screen.getByText('9,400')).toBeInTheDocument();
    expect(screen.getByText('9,800')).toBeInTheDocument();
    expect(screen.getByText(/18,800/)).toBeInTheDocument();
    expect(screen.getAllByText(/48,200/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/28,200/)).toBeNull();
    expect(screen.queryByText(/57,600|69,600/)).toBeNull();
    expect(screen.queryByText('Цэвэр ус 3л')).toBeNull();
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    print.mockRestore();
  });

  it("prints the order's e-Barimt receipt on its delivery note once it is issued (ADR-0352)", async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    let asked = 0;
    let body: unknown = null;
    const receipt = {
      id: 1,
      sourceSystem: 'BTO',
      sourceDocType: 'SALES_INVOICE',
      sourceDocId: '13',
      docNumber: 'Н-20261015-0001',
      orderNumber: '20261015_0005',
      buyerName: 'Номин дэлгүүр',
      receiptType: 'B2C',
      status: 'CONFIRMED',
      errorCode: null,
      message: null,
      customerTin: null,
      consumerNo: null,
      total: '12000.00',
      vatTotal: '1090.91',
      cityTaxTotal: '0.00',
      attempt: 1,
      claimedAt: null,
      claimedNodeCode: null,
      ddtd: '1'.repeat(33),
      posapiDate: '2026-10-15 10:00:00',
      issuedAt: STAMP,
      cancelStatus: null,
      cancelReason: null,
      cancelMessage: null,
      cancelledAt: null,
      printable: true,
      createdAt: STAMP,
      lines: [],
      payments: [{ code: 'CASH', amount: '12000.00' }],
      merchantTin: '20000000002',
      merchantName: 'Туршилтын худалдагч',
    };
    const fetchMock = signedIn(ADMIN_ME, {
      'GET /api/v1/warehouses': warehouses,
      'GET /api/v1/sales-orders/5': () =>
        json(order(5, { subtotal: '12000', total: '12000', lines: [lineOf(1, 1)] })),
      'POST /api/v1/ebarimt/receipts/orders/print': async (request) => {
        asked += 1;
        body = await request.json();
        // The store's PosAPI answers between the two asks.
        return json({
          data: [
            asked === 1
              ? { orderNumber: '20261015_0005', status: 'PENDING', printable: null }
              : {
                  orderNumber: '20261015_0005',
                  status: 'CONFIRMED',
                  printable: {
                    receipt,
                    secrets: { lottery: 'TEST-LOT-1', qrData: 'TEST-QR-1' },
                    copy: false,
                  },
                },
          ],
        });
      },
    });
    renderApp('/sales/orders/5/print/DELIVERY_NOTE?format=a4', fetchMock);
    expect(await screen.findByText(mn.sales.print.ebarimtWaiting)).toBeInTheDocument();
    expect(print).not.toHaveBeenCalled();
    expect(
      await screen.findByText(
        mn.finance.ebarimtReceipts.sheet.lottery.replace('{{lottery}}', 'TEST-LOT-1'),
        undefined,
        { timeout: 4000 },
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('img', { name: mn.finance.ebarimtReceipts.sheet.qr }),
    ).toBeInTheDocument();
    expect(screen.getByText('1'.repeat(33))).toBeInTheDocument();
    expect(body).toEqual({ orderNumbers: ['20261015_0005'] });
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    print.mockRestore();
  });

  it('tells the server a pick list was printed, and prints all the same when that fails (ADR-0399)', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const fetchMock = signedIn(ADMIN_ME, {
      'GET /api/v1/warehouses': warehouses,
      'GET /api/v1/sales-orders/batch': () => json([order(5), order(7)]),
      'POST /api/v1/sales-orders/pick-lists-printed': () => json({ code: 'INTERNAL_ERROR' }, 500),
    });
    renderApp('/sales/print/PICK_LIST?ids=5,7', fetchMock);
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    const [told] = calls(fetchMock, 'POST', '/api/v1/sales-orders/pick-lists-printed');
    expect(await told?.json()).toEqual({ orderIds: [5, 7] });
    print.mockRestore();
  });
});
