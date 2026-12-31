import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { businessDate } from '@tugeel/shared/time';
import { describe, expect, it } from 'vitest';
import {
  ACCOUNTANT_ME,
  BOX_LINE,
  bodyOf,
  calls,
  COLA,
  COLA_BOX,
  DRAFT,
  list,
  SHELF,
  STAMP,
  UUID,
  WAREHOUSE_ME,
  WH1,
  warehouses,
} from '@/test/inventory-fixtures';
import { choose } from '@/test/choose';
import { ADMIN_ME, json, type Me, problem, renderApp, signedIn } from '@/test/render-app';
import { wedgeScan } from '@/test/scan';

type Schemas = components['schemas'];
type Detail = Schemas['ReceiptDetail'];
type Handler = (request: Request) => Response | Promise<Response>;

const form = mn.inventory.receipt.form;
const panelText = mn.inventory.receipt.panel;
const discountsText = mn.inventory.receipt.discounts;
const COLA_UNIT = `${COLA.name} (хайрцаг)`;
const RICE_UNIT = 'Будаа (ш)';

/** A warehouse clerk who also keeps the delivery-note prices, but sets no sale prices. */
const COST_CLERK_ME: Me = {
  ...WAREHOUSE_ME,
  id: 6,
  username: 'clerk',
  permissions: [...WAREHOUSE_ME.permissions, 'inventory.costs.manage'],
};

const SUPPLIER: Schemas['SupplierListItem'] = {
  id: 3,
  code: '010',
  name: 'МСМ ХХК',
  tin: null,
  phone: null,
  categoryId: null,
  categoryPath: null,
  vatPayer: false,
  status: 'ACTIVE',
  regNo: null,
  email: null,
  address: null,
  bankName: null,
  bankAccount: null,
  paymentTermDays: null,
  note: null,
  contact: null,
  productCount: 0,
};

const WH2 = { id: 2, name: 'Хоёрдугаар агуулах' };

const RICE_LINE: Schemas['ReceiptLine'] = {
  id: 2,
  productId: 11,
  productSku: '11',
  productName: 'Будаа',
  productUnitId: 110,
  unitName: 'ш',
  enteredQty: '5',
  factorSnapshot: '1',
  qtyBase: '5',
  warehouseId: WH1.id,
  warehouseName: WH1.name,
  homeWarehouseName: null,
  binId: SHELF.id,
  binCode: SHELF.code,
  lotId: null,
  weightKg: null,
  salePrice: null,
  expectedQty: null,
  awaited: false,
  expectedOn: null,
  arrivedAt: null,
  checkedAt: STAMP,
  note: null,
};

const NO_TOTALS: Schemas['ReceiptTotals'] = {
  docTotal: '0',
  discountTotal: '0',
  discountTooLarge: false,
  netTotal: '0',
  vatTotal: '0',
  costTotal: '0',
  pricedLines: 0,
};

/** A product as the panel's search finds it. */
const item = (
  id: number,
  name: string,
  units: Schemas['ProductListUnit'][],
): Schemas['ProductListItem'] => ({
  id,
  sku: String(id),
  name,
  categoryId: 1,
  status: 'ACTIVE',
  saleReadyAt: null,
  vatType: 'VAT_ABLE',
  cityTax: null,
  baseUnit: { id: units[0]!.id, uomId: 1, uomName: units[0]!.uomName },
  thumbUrl: null,
  weightKg: null,
  freightClassId: null,
  classificationCode: null,
  taxProductCode: null,
  units,
});
const piece = (id: number): Schemas['ProductListUnit'] => ({
  id,
  uomId: 1,
  uomName: 'ш',
  factorToBase: '1',
  isBase: true,
  barcodes: [],
});
const RICE_ITEM = item(11, 'Будаа', [piece(110)]);
/** Cola weighs 0.26 kg a piece. */
const COLA_ITEM = {
  ...item(COLA.id, COLA.name, [
    piece(70),
    { id: 77, uomId: 2, uomName: 'хайрцаг', factorToBase: '24', isBase: false, barcodes: [] },
  ]),
  weightKg: '0.26',
};
/** A new product nobody gave a home warehouse yet. */
const TEA_ITEM = item(12, 'Цай', [piece(120)]);

const home = (productId: number): Schemas['ProductLocation'] => ({
  id: productId,
  warehouseId: WH1.id,
  productId,
  isHome: true,
  defaultBinId: SHELF.id,
  defaultBinCode: SHELF.code,
  minQty: null,
  maxQty: null,
});

const stockOf = (product: Schemas['ProductListItem'], onHand: string): Schemas['ProductStock'] => ({
  product: {
    id: product.id,
    sku: product.sku,
    name: product.name,
    baseUnitName: 'ш',
    thumbUrl: null,
  },
  onHand,
  available: onHand,
  warehouses: [
    { warehouseId: WH1.id, onHand, sellableOnHand: onHand, reserved: '0', available: onHand },
  ],
});

/**
 * The routes the line panel reads: the search (by name or code; a supplier's products are all
 * three), the home warehouse, stock, last and sale prices.
 */
const panelRoutes: Record<string, Handler> = {
  'GET /api/v1/products/lookup': (request) => {
    const q = (new URL(request.url).searchParams.get('q') ?? '').toLowerCase();
    return json(
      [RICE_ITEM, COLA_ITEM, TEA_ITEM].filter(
        (product) => product.name.toLowerCase().includes(q) || product.sku === q,
      ),
    );
  },
  'GET /api/v1/product-locations': (request) => {
    const productId = Number.parseInt(new URL(request.url).searchParams.get('productId') ?? '', 10);
    return list(productId === TEA_ITEM.id ? [] : [home(productId)]);
  },
  'GET /api/v1/stock/products/11': () => json(stockOf(RICE_ITEM, '44')),
  'GET /api/v1/stock/products/10': () => json(stockOf(COLA_ITEM, '240')),
  'GET /api/v1/receipts/last-prices': () =>
    json([
      {
        productId: 11,
        receiptId: 4,
        receiptNumber: 'GR-2026-000004',
        date: '2026-10-01',
        supplierName: SUPPLIER.name,
        unitName: 'ш',
        unitPrice: '1100',
        basePrice: '1100',
      },
    ] satisfies Schemas['LastReceiptPrice'][]),
  'GET /api/v1/product-prices/current': (request) =>
    json(
      new URL(request.url).searchParams
        .getAll('productIds')
        .filter((id) => id === '11')
        .map((id) => ({
          productId: Number.parseInt(id, 10),
          warehousePrice: '1500',
          profileId: 1,
          profileName: 'Үндсэн',
          wholeUomId: null,
        })) satisfies Schemas['CurrentTerms'][],
    ),
};

/** The routes every receipt editor reads: warehouses, the money accounts and the panel's. */
const editorRoutes: Record<string, Handler> = {
  'GET /api/v1/warehouses': warehouses,
  'GET /api/v1/receipts/counter-accounts': () =>
    json([
      { code: '310101', name: 'Байгууллагад өгөх өглөг', isDefault: true },
      { code: '310105', name: 'Ачаа тээврийн зардал', isDefault: false },
      { code: '313011', name: 'Тооллогын зөрүү', isDefault: false },
    ]),
  'GET /api/v1/suppliers': () => list([SUPPLIER]),
  ...panelRoutes,
};

const POSTED: Detail = {
  ...DRAFT,
  status: 'POSTED',
  number: 'GR-2026-000005',
  costingStatus: 'PENDING',
  recostUntil: '2026-11-30',
  expectedOn: null,
  effectiveDate: '2026-10-11',
  lines: [{ ...BOX_LINE, enteredQty: '2', qtyBase: '48' }],
};

const COSTED_POSTED: Detail = {
  ...POSTED,
  totals: NO_TOTALS,
  lines: [
    { ...BOX_LINE, enteredQty: '2', qtyBase: '48', docUnitPrice: null, docAmount: null },
    { ...RICE_LINE, docUnitPrice: null, docAmount: null },
  ],
};

/** 5% off the whole delivery note, as the server keeps it. */
const NOTE_5: Schemas['ReceiptDiscount'] = {
  id: 1,
  kind: 'NOTE',
  pct: '5',
  amount: null,
  lineIds: [],
  onGross: false,
  total: '2650',
};

/** A draft of two boxes of cola for 48,000 and rice for 5,000, without discounts yet. */
const PRICED_DRAFT: Detail = {
  ...DRAFT,
  discounts: [],
  totals: {
    ...NO_TOTALS,
    docTotal: '53000',
    netTotal: '53000',
    costTotal: '53000',
    pricedLines: 2,
  },
  lines: [
    { ...BOX_LINE, enteredQty: '2', qtyBase: '48', docUnitPrice: '24000', docAmount: '48000' },
    { ...RICE_LINE, docUnitPrice: '1000', docAmount: '5000' },
  ],
};

/** An accessible name that starts with the text (a line's checkbox also reads its amount). */
const startingWith = (text: string) => (name: string) => name.startsWith(text);

const summary = (id: number, fields: Partial<Schemas['ReceiptSummary']> = {}) =>
  ({
    id,
    number: `GR-2026-00000${id}`,
    supplierId: 3,
    supplierName: SUPPLIER.name,
    supplierDocNo: null,
    note: null,
    supplierDocDate: '2026-10-10',
    status: 'POSTED',
    costingStatus: 'PENDING',
    paymentMethod: 'CREDIT',
    origin: 'MANUAL',
    originRef: null,
    lineCount: 1,
    weightKg: '2359.60',
    weightMissing: 1,
    expectedOn: null,
    awaitedLines: 0,
    effectiveDate: '2026-10-11',
    createdAt: STAMP,
    ...fields,
  }) satisfies Schemas['ReceiptSummary'];

const panel = () => within(screen.getByRole('rowgroup', { name: panelText.title }));
const findPanel = async () =>
  within(await screen.findByRole('rowgroup', { name: panelText.title }));
const productSearch = () => panel().getByRole('combobox', { name: mn.inventory.product });
/** A draft's discounts and free goods open in a sheet from the window's foot (ADR-0156). */
async function openDiscounts(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: new RegExp(discountsText.open) }));
  return within(await screen.findByRole('region', { name: discountsText.title }));
}
/** A posted receipt's sections open folded (owner 2026-12-28): «Дэлгэрэнгүй» shows the rest. */
async function unfold(user: ReturnType<typeof userEvent.setup>, title: string) {
  await user.click(
    await screen.findByRole('button', { name: mn.common.detailsOf.replace('{{name}}', title) }),
  );
}
/** The query of each product lookup the page made, in order. */
const lookups = (fetchMock: ReturnType<typeof signedIn>) =>
  calls(fetchMock, 'GET', '/api/v1/products/lookup').map(
    (request) => new URL(request.url).searchParams,
  );

/**
 * Types a figure, then Enter as a person would: four keys or more followed by Enter within 50 ms
 * read as a scanner's burst (WEDGE_DEFAULTS), which the panel looks up as a code.
 */
async function typeThenEnter(user: ReturnType<typeof userEvent.setup>, text: string) {
  await user.keyboard(text);
  await new Promise((resolve) => setTimeout(resolve, 80));
  await user.keyboard('{Enter}');
}

/** Types a product name into the panel's search and takes the first match with Enter. */
async function pickByKeyboard(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(productSearch());
  await user.keyboard(name);
  // The supplier's whole list shows until the search's answer comes.
  await waitFor(() =>
    expect(screen.getByRole('option', { name: new RegExp(name) })).toHaveAttribute(
      'aria-selected',
      'true',
    ),
  );
  await user.keyboard('{Enter}');
}

describe('the receipts list (ADR-0099)', () => {
  it('filters by the note dates, the supplier and a product, amounts for cost holders', async () => {
    const fetchMock = signedIn(ADMIN_ME, {
      'GET /api/v1/warehouses': warehouses,
      'GET /api/v1/suppliers/3': () => json(SUPPLIER),
      'GET /api/v1/stock/products/11': () => json(stockOf(RICE_ITEM, '44')),
      'GET /api/v1/receipts': () =>
        list([
          summary(5, {
            netAmount: '47700',
            paymentMethod: 'CASH',
            supplierDocNo: 'П-1',
            note: 'Цагаан будаа',
            createdByName: 'Нярав Дорж',
          }),
        ]),
    });
    renderApp(
      '/inventory/receipts?from=2026-10-01&to=2026-10-31&supplierId=3&productId=11',
      fetchMock,
    );
    const user = userEvent.setup();
    expect(await screen.findByRole('link', { name: 'GR-2026-000005' })).toHaveAttribute(
      'href',
      '/inventory/receipts/5',
    );
    // «Гүйлгээний утга» stands where «Падаан» stood (owner 2026-12-16).
    expect(screen.getByText('Цагаан будаа')).toBeInTheDocument();
    // Who made it (owner 2026-12-28).
    expect(
      screen.getByRole('columnheader', { name: mn.inventory.receipts.createdBy }),
    ).toBeVisible();
    expect(screen.getByText('Нярав Дорж')).toBeInTheDocument();
    const query = () =>
      new URL(calls(fetchMock, 'GET', '/api/v1/receipts').at(-1)!.url).searchParams;
    expect(query().get('from')).toBe('2026-10-01');
    expect(query().get('to')).toBe('2026-10-31');
    expect(query().get('supplierId')).toBe('3');
    expect(query().get('productId')).toBe('11');
    // The chips name what they filter by.
    const chip = (label: string) => screen.getByRole('button', { name: label }).parentElement!;
    await waitFor(() =>
      expect(chip(mn.inventory.receipts.clearSupplier)).toHaveTextContent(SUPPLIER.name),
    );
    await waitFor(() =>
      expect(chip(mn.inventory.receipts.clearProduct)).toHaveTextContent('11 Будаа'),
    );

    // The row: the note's date, the payment and the payable.
    expect(screen.getByRole('columnheader', { name: mn.inventory.receipts.amount })).toBeVisible();
    expect(screen.getByText('47,700₮')).toBeInTheDocument();
    expect(screen.getByText(mn.inventory.receipt.paymentMethods.CASH)).toBeInTheDocument();
    expect(screen.getByText('2026-10-10')).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: mn.inventory.warehouse })).toBeNull();

    // Clearing the supplier and the product takes them off the request.
    await user.click(screen.getByRole('button', { name: mn.inventory.receipts.clearSupplier }));
    await waitFor(() => expect(query().get('supplierId')).toBeNull());
    await user.click(screen.getByRole('button', { name: mn.inventory.receipts.clearProduct }));
    await waitFor(() => expect(query().get('productId')).toBeNull());
    expect(query().get('from')).toBe('2026-10-01');

    const to = screen.getByLabelText(mn.inventory.receipts.to);
    await user.clear(to);
    await waitFor(() => expect(query().get('to')).toBeNull());
    await user.type(to, '2026-10-15');
    await waitFor(() => expect(query().get('to')).toBe('2026-10-15'));
  }, 20_000);

  it('finds the receipts whose cost waits, among the statuses', async () => {
    const fetchMock = signedIn(ADMIN_ME, {
      'GET /api/v1/warehouses': warehouses,
      'GET /api/v1/receipts': () => list([summary(5)]),
    });
    renderApp('/inventory/receipts?status=DRAFT', fetchMock);
    const user = userEvent.setup();
    const query = () =>
      new URL(calls(fetchMock, 'GET', '/api/v1/receipts').at(-1)!.url).searchParams;
    const statuses = await screen.findByRole('combobox', { name: mn.inventory.status });
    await user.selectOptions(statuses, mn.inventory.receipts.costingPending);
    await waitFor(() => expect(query().get('costingPending')).toBe('true'));
    expect(query().get('status')).toBeNull();
    expect(statuses).toHaveDisplayValue(mn.inventory.receipts.costingPending);
    await user.selectOptions(statuses, mn.inventory.docStatus.POSTED);
    await waitFor(() => expect(query().get('status')).toBe('POSTED'));
    expect(query().get('costingPending')).not.toBe('true');
  });

  it('picks the supplier and the product to filter by', async () => {
    const fetchMock = signedIn(WAREHOUSE_ME, {
      'GET /api/v1/warehouses': warehouses,
      'GET /api/v1/suppliers': () => list([SUPPLIER]),
      'GET /api/v1/suppliers/3': () => json(SUPPLIER),
      'GET /api/v1/products': () => list([COLA]),
      'GET /api/v1/stock/products/10': () => json(stockOf(COLA_ITEM, '240')),
      'GET /api/v1/receipts': () => list([summary(5, { netAmount: undefined })]),
    });
    renderApp('/inventory/receipts', fetchMock);
    const user = userEvent.setup();
    expect(await screen.findByRole('link', { name: 'GR-2026-000005' })).toBeInTheDocument();
    // The warehouse never sees an amount.
    expect(screen.queryByRole('columnheader', { name: mn.inventory.receipts.amount })).toBeNull();
    const query = () =>
      new URL(calls(fetchMock, 'GET', '/api/v1/receipts').at(-1)!.url).searchParams;

    await user.type(
      screen.getByPlaceholderText(mn.partners.supplierPicker.search),
      SUPPLIER.name.slice(0, 3),
    );
    await user.click(await screen.findByRole('button', { name: /МСМ ХХК/ }));
    await waitFor(() => expect(query().get('supplierId')).toBe('3'));

    await user.type(screen.getByLabelText(mn.inventory.receipts.product), 'Кока');
    await user.click(
      await screen.findByRole('button', {
        name: `${mn.inventory.receipts.pickProduct}: ${COLA.name}`,
      }),
    );
    await waitFor(() => expect(query().get('productId')).toBe(String(COLA.id)));
  }, 15_000);
});

describe('a new receipt (owner 2026-10-18 and 2026-10-23: one window like Erkhet)', () => {
  it('opens old links on the page and on the receipt', async () => {
    const { router } = renderApp(
      '/inventory/receipts?new=1',
      signedIn(WAREHOUSE_ME, {
        ...editorRoutes,
        'GET /api/v1/receipts': () => list([]),
      }),
    );
    expect(
      await screen.findByRole('heading', { name: mn.inventory.receipt.newTitle }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/inventory/receipts/new');
    expect(screen.queryByRole('dialog')).toBeNull();
    await router.navigate('/inventory/receipts/5/costing');
    await waitFor(() => expect(router.state.location.pathname).toBe('/inventory/receipts/5'));
  });

  it('asks for the supplier before the first line and makes nothing', async () => {
    const fetchMock = signedIn(WAREHOUSE_ME, editorRoutes);
    renderApp('/inventory/receipts/new', fetchMock);
    const user = userEvent.setup();
    const header = within(await screen.findByRole('region', { name: form.header }));
    expect(header.getByLabelText(form.date)).toHaveValue(businessDate());
    // No warehouse to choose: each line goes to its product's home warehouse.
    expect(header.queryByLabelText(mn.inventory.warehouse)).toBeNull();
    await waitFor(() =>
      expect(header.getByLabelText(mn.inventory.receipts.supplier)).toHaveFocus(),
    );

    await pickByKeyboard(user, 'Будаа');
    const qty = panel().getByLabelText(mn.inventory.qty);
    await waitFor(() => expect(qty).toHaveFocus());
    // The warehouse never sees a price field.
    expect(panel().queryByLabelText(form.unitPrice)).toBeNull();
    await user.keyboard('{Enter}');
    expect(await header.findByText(mn.validation.required)).toBeInTheDocument();
    expect(calls(fetchMock, 'POST', '/api/v1/receipts')).toHaveLength(0);
    // The chosen product stays in the panel.
    expect(panel().getByText('Будаа')).toBeInTheDocument();
  });

  it('creates the draft with its first line by keyboard; the same unit again is a new line', async () => {
    let receipt: Detail = {
      ...DRAFT,
      supplierDocDate: businessDate(),
      lines: [
        { ...RICE_LINE, enteredQty: '3', qtyBase: '3', docUnitPrice: '1200', docAmount: '3600' },
      ],
      totals: {
        ...NO_TOTALS,
        docTotal: '3600',
        costTotal: '3600',
        netTotal: '3600',
        pricedLines: 1,
      },
    };
    const fetchMock = signedIn(COST_CLERK_ME, {
      ...editorRoutes,
      'POST /api/v1/receipts': () => json(receipt, 201),
      'GET /api/v1/receipts/5': () => json(receipt),
      'POST /api/v1/receipts/5/lines': () => {
        receipt = {
          ...receipt,
          lines: [...receipt.lines, { ...RICE_LINE, id: 3, enteredQty: '2', qtyBase: '2' }],
        };
        return json(receipt, 201);
      },
    });
    const { router } = renderApp('/inventory/receipts/new', fetchMock);
    const user = userEvent.setup();
    const header = within(await screen.findByRole('region', { name: form.header }));
    await user.type(header.getByLabelText(mn.inventory.receipts.supplier), 'МСМ');
    await user.click(await screen.findByRole('option', { name: /МСМ ХХК/ }));

    // Search → Enter takes the match → «Тоо» → Enter → «Нэгж үнэ» → Enter adds the line.
    await pickByKeyboard(user, 'Будаа');
    const qty = panel().getByLabelText(mn.inventory.qty);
    await waitFor(() => expect(qty).toHaveFocus());
    // The location comes with the product; under the fields its stock, the last receipt and the
    // sale price.
    await waitFor(() =>
      expect(panel().getByLabelText(panelText.location)).toHaveDisplayValue(
        `${WH1.name} · ${SHELF.code}`,
      ),
    );
    const info = within(await screen.findByLabelText(panelText.infoLabel));
    expect(await info.findByText('44')).toBeInTheDocument();
    expect(await info.findByText('1,100₮/ш (1,100₮/ш) · 2026-10-01 · МСМ ХХК')).toBeInTheDocument();
    expect(await info.findByText('1,500₮')).toBeInTheDocument();
    // The search kept to the chosen supplier's products (ADR-0103).
    expect(lookups(fetchMock).at(-1)?.get('supplierId')).toBe('3');
    await user.keyboard('3{Enter}');
    expect(qty).toHaveValue('3');
    const price = panel().getByLabelText(form.unitPrice);
    expect(price).toHaveFocus();
    await user.keyboard('1200');
    // The amount shows what the price comes to; no markup since the owner took it off (2026-12-02).
    expect(panel().getByLabelText(form.amount)).toHaveAttribute('placeholder', '3,600');
    expect(info.queryByText('25.0%')).toBeNull();
    // «Нэгж үнэ» is the last field.
    await new Promise((resolve) => setTimeout(resolve, 80));
    await user.keyboard('{Enter}');

    await waitFor(() => expect(router.state.location.pathname).toBe('/inventory/receipts/5'));
    const posts = calls(fetchMock, 'POST', '/api/v1/receipts');
    expect(posts).toHaveLength(1);
    expect(await bodyOf(posts[0])).toEqual({
      supplierId: 3,
      supplierDocDate: businessDate(),
      paymentMethod: 'CREDIT',
      lines: [{ productUnitId: 110, enteredQty: '3', docUnitPrice: '1200' }],
    });
    expect(posts[0]!.headers.get('Idempotency-Key')).toMatch(UUID);
    expect(
      await screen.findByRole('heading', { name: mn.inventory.draftNo.replace('{{id}}', '5') }),
    ).toBeInTheDocument();
    // The cursor is back in the search box for the next product.
    await waitFor(() =>
      expect(panel().getByPlaceholderText(panelText.supplierSearch)).toHaveFocus(),
    );
    // The panel empties for the next product.
    expect(await panel().findByRole('combobox', { name: mn.inventory.product })).toHaveValue('');
    const lines = within(screen.getByRole('region', { name: form.linesTitle }));
    expect(lines.getByRole('cell', { name: WH1.name })).toBeInTheDocument();
    expect(lines.getByRole('cell', { name: '3,600' })).toBeInTheDocument();

    // The same product and unit again is a line of its own (owner 2026-10-23, ADR-0103).
    await pickByKeyboard(user, 'Будаа');
    await waitFor(() => expect(panel().getByLabelText(mn.inventory.qty)).toHaveFocus());
    await user.keyboard('2{Enter}{Enter}');
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/receipts/5/lines')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/receipts/5/lines')[0])).toEqual({
      productUnitId: 110,
      enteredQty: '2',
    });
    expect(calls(fetchMock, 'PATCH', '/api/v1/receipt-lines/2')).toHaveLength(0);
    expect(calls(fetchMock, 'POST', '/api/v1/receipts')).toHaveLength(1);
    expect(await lines.findAllByRole('cell', { name: 'Будаа' })).toHaveLength(2);
  }, 25_000);

  it('has no number to type: it comes with the first save (ADR-0153)', async () => {
    renderApp('/inventory/receipts/new', signedIn(WAREHOUSE_ME, editorRoutes));
    const header = within(await screen.findByRole('region', { name: form.header }));
    const number = header.getByLabelText(mn.inventory.receipt.supplierDocNo);
    expect(number).toHaveAttribute('readonly');
    expect(number).toHaveValue('');
    expect(number).toHaveAttribute('placeholder', form.numberOnSave);
    // A line is what saves: no empty document.
    expect(screen.getAllByRole('button', { name: mn.common.save })).toHaveLength(1);
    expect(
      within(screen.getByRole('rowgroup', { name: panelText.title })).getByRole('button', {
        name: mn.common.save,
      }),
    ).toBeInTheDocument();
    cleanup();

    renderApp(
      '/inventory/receipts/5',
      signedIn(WAREHOUSE_ME, {
        ...editorRoutes,
        'GET /api/v1/receipts/5': () => json({ ...DRAFT, number: 'GR-2026-000042' }),
      }),
    );
    const saved = within(await screen.findByRole('region', { name: form.header }));
    expect(saved.getByLabelText(mn.inventory.receipt.supplierDocNo)).toHaveValue('GR-2026-000042');
  });
});

describe('the line panel (ADR-0099 #3)', () => {
  it('reads a scan into the panel and counts the same code again', async () => {
    let receipt: Detail = DRAFT;
    const fetchMock = signedIn(WAREHOUSE_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () => json(receipt),
      'GET /api/v1/barcodes/4006381333931': () => json(COLA_BOX),
      'POST /api/v1/receipts/5/lines': () => {
        receipt = { ...receipt, lines: [{ ...BOX_LINE, enteredQty: '2', qtyBase: '48' }] };
        return json(receipt, 201);
      },
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    await findPanel();
    await user.click(productSearch());
    await wedgeScan('4006381333931');
    // The scanned unit is chosen; the cursor waits in «Тоо».
    expect(await panel().findByText(COLA.name)).toBeInTheDocument();
    const qty = panel().getByLabelText(mn.inventory.qty);
    await waitFor(() => expect(qty).toHaveFocus());
    expect(panel().getByLabelText(mn.inventory.unit)).toHaveValue('77');
    const info = within(screen.getByLabelText(panelText.infoLabel));
    expect(await info.findByText('240')).toBeInTheDocument();
    await waitFor(() =>
      expect(panel().getByLabelText(panelText.location)).toHaveDisplayValue(
        `${WH1.name} · ${SHELF.code}`,
      ),
    );
    // «Бараа засах» opens the product beside the window.
    const editProduct = panel().getByRole('link', { name: panelText.editProduct });
    expect(editProduct).toHaveAttribute('href', `/catalog/products/${COLA.id}`);
    expect(editProduct).toHaveAttribute('target', '_blank');
    // The units and the weight come from the lookup by the product's code (ADR-0103).
    const byCode = lookups(fetchMock).find((query) => query.get('q') === COLA.sku);
    expect(byCode?.get('limit')).toBe('5');
    // The weight is the product's, filled by itself.
    await waitFor(() =>
      expect(panel().getByLabelText(panelText.weightTotalLabel)).toHaveValue('6.24'),
    );
    expect(info.getByText('0.26')).toBeInTheDocument();
    expect(panel().getByLabelText(form.unitWeightColumn)).toHaveValue('6.24');

    // The same code again counts one more box, never a quantity of the barcode's digits.
    await wedgeScan('4006381333931');
    await waitFor(() => expect(qty).toHaveValue('2'));
    expect(panel().getByLabelText(form.unitWeightColumn)).toHaveValue('6.24');
    expect(panel().getByLabelText(panelText.weightTotalLabel)).toHaveValue('12.48');
    expect(calls(fetchMock, 'POST', '/api/v1/receipts/5/lines')).toHaveLength(0);
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/receipts/5/lines')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/receipts/5/lines')[0])).toEqual({
      productUnitId: 77,
      enteredQty: '2',
    });
    const lines = within(screen.getByRole('region', { name: form.linesTitle }));
    expect(await lines.findByRole('cell', { name: COLA.name })).toBeInTheDocument();
  }, 15_000);

  it('looks a typed code up with Enter and names an unknown one', async () => {
    const fetchMock = signedIn(WAREHOUSE_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () => json(DRAFT),
      'GET /api/v1/barcodes/4006381333931': () => json(COLA_BOX),
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup({ delay: 80 });
    await findPanel();
    await user.type(productSearch(), '999{Enter}');
    expect(
      await panel().findByText(mn.inventory.scanNotFound.replace('{{code}}', '999')),
    ).toBeInTheDocument();
    // Manual entry must not resemble the separately tested scanner's rapid key stream.
    await user.type(productSearch(), '4006381333931');
    expect(productSearch()).toHaveValue('4006381333931');
    await user.keyboard('{Enter}');
    expect(await panel().findByText(COLA.name)).toBeInTheDocument();
    expect(calls(fetchMock, 'GET', '/api/v1/barcodes/4006381333931')).toHaveLength(1);
  });

  it("lists the supplier's products on focus, every product at a switch (ADR-0103)", async () => {
    const fetchMock = signedIn(WAREHOUSE_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () => json(DRAFT),
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    await findPanel();
    expect(productSearch()).toHaveAttribute('placeholder', panelText.supplierSearch);

    // The cursor in the box lists the supplier's products before anything is typed; the switch
    // stands at the head of that list.
    await user.click(productSearch());
    const scope = within(await screen.findByRole('radiogroup', { name: panelText.scope }));
    const supplierOnly = scope.getByRole('radio', { name: panelText.scopes.supplier });
    const all = scope.getByRole('radio', { name: panelText.scopes.all });
    expect(supplierOnly).toHaveAttribute('aria-checked', 'true');
    expect(all).toHaveAttribute('aria-checked', 'false');
    const listed = () => within(screen.getByRole('listbox')).getAllByRole('option');
    await waitFor(() => expect(listed()).toHaveLength(3));
    expect(lookups(fetchMock).at(-1)?.get('supplierId')).toBe('3');
    expect(lookups(fetchMock).at(-1)?.get('q') ?? '').toBe('');
    await user.keyboard('Будаа');
    await waitFor(() => expect(listed()).toHaveLength(1));
    expect(lookups(fetchMock).at(-1)?.get('q')).toBe('Будаа');
    expect(lookups(fetchMock).at(-1)?.get('supplierId')).toBe('3');

    // «Бүх бараа» searches every product with the same text.
    await user.click(all);
    expect(all).toHaveAttribute('aria-checked', 'true');
    expect(supplierOnly).toHaveAttribute('aria-checked', 'false');
    await waitFor(() => expect(lookups(fetchMock).at(-1)?.get('supplierId')).toBeNull());
    expect(lookups(fetchMock).at(-1)?.get('q')).toBe('Будаа');
    expect(productSearch()).toHaveAttribute('placeholder', mn.inventory.productSearchPlaceholder);
    expect(productSearch()).toHaveFocus();

    // F4 flips it back without leaving the box.
    await user.keyboard('{F4}');
    expect(supplierOnly).toHaveAttribute('aria-checked', 'true');
    expect(productSearch()).toHaveFocus();
  });

  it('asks a product without a home for its warehouse and sends it', async () => {
    const fetchMock = signedIn(WAREHOUSE_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () => json(DRAFT),
      'POST /api/v1/receipts/5/lines': () => json(DRAFT, 201),
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    await findPanel();
    await pickByKeyboard(user, 'Цай');
    const warehouse = await panel().findByLabelText(panelText.homeLabel);
    expect(
      within(screen.getByLabelText(panelText.infoLabel)).getByText(panelText.noHome),
    ).toBeInTheDocument();
    // The cursor goes to the quantity; the warehouse is out of Tab's way (owner 2026-12-02).
    await waitFor(() => expect(panel().getByLabelText(mn.inventory.qty)).toHaveFocus());
    expect(warehouse).toHaveAttribute('tabindex', '-1');
    // Without the warehouse nothing is added.
    await user.click(panel().getByRole('button', { name: mn.common.save }));
    expect(await panel().findByText(panelText.pickHome)).toBeInTheDocument();
    expect(warehouse).toHaveFocus();
    expect(calls(fetchMock, 'POST', '/api/v1/receipts/5/lines')).toHaveLength(0);

    await user.selectOptions(warehouse, WH1.name);
    await user.click(panel().getByRole('button', { name: mn.common.save }));
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/receipts/5/lines')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/receipts/5/lines')[0])).toEqual({
      productUnitId: 120,
      enteredQty: '1',
      warehouseId: 1,
    });
  });

  it('starts at the home and takes another place for this line alone (ADR-0412)', async () => {
    const HALL: Schemas['Warehouse'] = { ...WH1, id: 9, name: 'Үндсэн заал', kind: 'STORE' };
    const away = { ...RICE_LINE, warehouseId: 9, warehouseName: HALL.name };
    let receipt: Detail = { ...DRAFT, lines: [] };
    const fetchMock = signedIn(WAREHOUSE_ME, {
      ...editorRoutes,
      'GET /api/v1/warehouses': () => list([WH1, HALL]),
      'GET /api/v1/receipts/5': () => json(receipt),
      'POST /api/v1/receipts/5/lines': () => {
        receipt = { ...receipt, lines: [{ ...away, homeWarehouseName: WH1.name }] };
        return json(receipt, 201);
      },
      'PATCH /api/v1/receipt-lines/2': () => {
        receipt = { ...receipt, lines: [RICE_LINE] };
        return json(receipt);
      },
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    await findPanel();
    await pickByKeyboard(user, 'Будаа');
    const place = await panel().findByRole('combobox', { name: panelText.location });
    expect(place).toHaveDisplayValue(`${WH1.name} · ${SHELF.code}`);
    await user.selectOptions(place, HALL.name);
    await user.click(panel().getByRole('button', { name: mn.common.save }));
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/receipts/5/lines')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/receipts/5/lines')[0])).toEqual({
      productUnitId: 110,
      enteredQty: '1',
      warehouseId: 9,
    });

    // The confirmation names what goes elsewhere.
    await user.click(
      await screen.findByRole('button', { name: new RegExp(`^${mn.inventory.receipt.post}`) }),
    );
    const dialog = within(await screen.findByRole('dialog'));
    expect(
      dialog.getByText(new RegExp(`${RICE_LINE.productName}.*${HALL.name}`)),
    ).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: mn.common.cancel }));

    // The line opened again starts where it lies, and goes back to the home.
    await user.click(screen.getByRole('button', { name: `${mn.common.edit}: ${RICE_UNIT}` }));
    const edit = within(screen.getByRole('rowgroup', { name: panelText.editTitle }));
    const again = await edit.findByRole('combobox', { name: panelText.location });
    expect(again).toHaveDisplayValue(HALL.name);
    await user.selectOptions(again, String(WH1.id));
    await user.click(edit.getByRole('button', { name: mn.common.save }));
    await waitFor(() =>
      expect(calls(fetchMock, 'PATCH', '/api/v1/receipt-lines/2')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'PATCH', '/api/v1/receipt-lines/2')[0])).toMatchObject({
      warehouseId: 1,
    });
  }, 20_000);

  it('takes free goods as the first line of a new receipt (ADR-0412)', async () => {
    const FREE: Schemas['ReceiptLine'] = { ...RICE_LINE, freeGoods: true };
    let made: Detail | null = null;
    const fetchMock = signedIn(ADMIN_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () => json(made ?? DRAFT),
      'POST /api/v1/receipts': () => {
        made = { ...DRAFT, totals: NO_TOTALS, lines: [FREE] };
        return json(made, 201);
      },
      'PATCH /api/v1/receipt-lines/2': () => json(made ?? DRAFT),
    });
    renderApp('/inventory/receipts/new', fetchMock);
    const user = userEvent.setup();
    await findPanel();
    await user.type(screen.getByLabelText(mn.inventory.receipts.supplier), 'МСМ');
    await user.click(await screen.findByRole('option', { name: /МСМ ХХК/ }));
    await user.click(panel().getByRole('checkbox', { name: panelText.free }));
    await pickByKeyboard(user, 'Будаа');
    // Ticked before the product, it stays; nothing is paid, the note's price is optional.
    expect(panel().getByRole('checkbox', { name: panelText.free })).toBeChecked();
    expect(panel().getByLabelText(form.unitPrice)).toBeDisabled();
    await waitFor(() => expect(panel().getByLabelText(mn.inventory.qty)).toHaveFocus());
    await user.keyboard('6{Enter}');
    expect(panel().getByLabelText(panelText.printedPrice)).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(calls(fetchMock, 'POST', '/api/v1/receipts')).toHaveLength(1));
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/receipts')[0])).toMatchObject({
      lines: [{ productUnitId: 110, enteredQty: '6', freeGoods: true, printedUnitPrice: null }],
    });
    // It lands among the lines with its mark; the next product is a bought one again.
    const row = await screen.findByRole('row', { name: /Урамшуулал.*Будаа/ });
    expect(panel().getByRole('checkbox', { name: panelText.free })).not.toBeChecked();

    // The mark taken off: a bought line without a price yet.
    await user.click(within(row).getByRole('button', { name: `${mn.common.edit}: ${RICE_UNIT}` }));
    const edit = within(screen.getByRole('rowgroup', { name: panelText.editTitle }));
    await user.click(edit.getByRole('checkbox', { name: panelText.free }));
    await user.click(edit.getByRole('button', { name: mn.common.save }));
    await waitFor(() =>
      expect(calls(fetchMock, 'PATCH', '/api/v1/receipt-lines/2')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'PATCH', '/api/v1/receipt-lines/2')[0])).toEqual({
      enteredQty: '5',
      freeGoods: false,
    });
  }, 20_000);

  it('takes a unit and sets no sale price, even for a price holder (ADR-0153)', async () => {
    const fetchMock = signedIn(ADMIN_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () => json({ ...DRAFT, totals: NO_TOTALS }),
      'POST /api/v1/receipts/5/lines': () => json(DRAFT, 201),
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    await findPanel();
    await pickByKeyboard(user, 'Кока');
    // Two units: the cursor still goes to the quantity; «Нэгж» is chosen by the mouse and Tab
    // skips it (owner 2026-12-02).
    const unit = panel().getByLabelText(mn.inventory.unit);
    const qty = panel().getByLabelText(mn.inventory.qty);
    await waitFor(() => expect(qty).toHaveFocus());
    expect(unit).toHaveAttribute('tabindex', '-1');
    await user.selectOptions(unit, '77');
    await user.click(qty);
    await user.keyboard('{Control>}a{/Control}2{Enter}');
    expect(panel().getByLabelText(form.unitPrice)).toHaveFocus();
    expect(screen.queryByText('Шинэ зарах үнэ (ш)')).toBeNull();
    await typeThenEnter(user, '24000');
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/receipts/5/lines')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/receipts/5/lines')[0])).toEqual({
      productUnitId: 77,
      enteredQty: '2',
      docUnitPrice: '24000',
    });
  }, 15_000);

  it('previews the ordered quantity and weight until a count is saved, including zero', async () => {
    const line = {
      ...BOX_LINE,
      expectedQty: '50',
      enteredQty: '0',
      qtyBase: '0',
      pieceUnitId: 70,
      factorSnapshot: '15',
      weightKg: '0.4',
      checkedAt: null,
    };
    let receipt: Detail = {
      ...DRAFT,
      origin: 'ORDER',
      uncheckedLines: 1,
      lines: [line, { ...RICE_LINE, expectedQty: '6', weightKg: '1' }],
      weightKg: '5',
    };
    const fetchMock = signedIn(WAREHOUSE_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () => json(receipt),
      'PATCH /api/v1/receipt-lines/1': () => {
        receipt = {
          ...receipt,
          uncheckedLines: 0,
          lines: [{ ...line, checkedAt: STAMP }, receipt.lines[1]!],
        };
        return json(receipt);
      },
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    const lines = within(await screen.findByRole('region', { name: form.linesTitle }));
    const row = () => lines.getByText(COLA.name).closest('tr')!;
    expect(within(row()).getAllByText('750')).toHaveLength(2);
    const unitWeight = lines.getByRole('columnheader', { name: form.unitWeightColumn });
    expect(unitWeight.nextElementSibling).toBe(
      lines.getByRole('columnheader', { name: form.weightTotalColumn }),
    );
    expect(within(row()).getByText('0.4').nextElementSibling).toBe(within(row()).getByText('300'));
    expect(within(row()).getByTitle(form.expectedPreview)).toBeVisible();
    expect(lines.getByText(/305 кг/)).toBeVisible();
    expect(calls(fetchMock, 'PATCH', '/api/v1/receipt-lines/1')).toHaveLength(0);
    await user.click(row());
    const edit = within(screen.getByRole('rowgroup', { name: panelText.editTitle }));
    const qty = edit.getByLabelText(mn.inventory.qty);
    expect(qty).toHaveValue('750');
    expect(edit.getByLabelText(form.unitWeightColumn)).toHaveValue('0.4');
    expect(edit.getByLabelText(form.unitWeightColumn)).toHaveAttribute('readonly');
    expect(edit.getByLabelText(panelText.weightTotalLabel)).toHaveValue('300');
    await user.clear(qty);
    await user.type(qty, '0');
    await user.click(edit.getByRole('button', { name: mn.common.save }));
    await waitFor(() => expect(lines.queryByTitle(form.expectedPreview)).toBeNull());
    expect(within(row()).getByText('750')).toBeVisible();
    expect(within(row()).getByText('0.4')).toBeVisible();
    expect(within(row()).getAllByText('0')).toHaveLength(2);
    expect(lines.getByText(/5 кг/)).toBeVisible();
    await user.click(row());
    expect(
      within(screen.getByRole('rowgroup', { name: panelText.editTitle })).getByLabelText(
        mn.inventory.qty,
      ),
    ).toHaveValue('0');
  });

  it.each([
    { count: '47', price: null, expected: { arrivedQtyBase: '47' } },
    { count: '47', price: '1200', expected: { arrivedQtyBase: '47', docUnitPrice: '1200' } },
    { count: '48', price: '1200', expected: { arrivedQtyBase: '48', docUnitPrice: '28800' } },
    { count: '0', price: null, expected: { arrivedQtyBase: '0' } },
  ])('counts a boxed order in pieces: $count at $price', async ({ count, price, expected }) => {
    const receipt: Detail = {
      ...DRAFT,
      origin: 'ORDER',
      totals: NO_TOTALS,
      lines: [
        {
          ...BOX_LINE,
          expectedQty: '2',
          enteredQty: '0',
          qtyBase: '0',
          pieceUnitId: 70,
          docUnitPrice: '24000',
          checkedAt: null,
        },
      ],
    };
    const fetchMock = signedIn(ADMIN_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () => json(receipt),
      'PATCH /api/v1/receipt-lines/1': () => json(receipt),
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    const lines = within(await screen.findByRole('region', { name: form.linesTitle }));
    const row = lines.getByText(COLA.name).closest('tr')!;
    expect(within(row).getAllByText('48')).toHaveLength(2);
    expect(within(row).getByText(mn.uoms.system.PCS)).toBeVisible();
    await user.click(row);
    const edit = within(screen.getByRole('rowgroup', { name: panelText.editTitle }));
    const qty = edit.getByLabelText(mn.inventory.qty);
    expect(qty).toHaveValue('48');
    expect(edit.getByLabelText(mn.inventory.unit)).toHaveDisplayValue(mn.uoms.system.PCS);
    expect(edit.getByLabelText(form.unitPrice)).toHaveValue('1,000');
    await user.clear(qty);
    await user.type(qty, count);
    if (price !== null) {
      await user.clear(edit.getByLabelText(form.unitPrice));
      await user.type(edit.getByLabelText(form.unitPrice), price);
    }
    await user.click(edit.getByRole('button', { name: mn.common.save }));
    const patches = () => calls(fetchMock, 'PATCH', '/api/v1/receipt-lines/1');
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(await bodyOf(patches()[0])).toEqual(expected);
  });

  it('opens a line with «Засах» and saves its quantity and prices', async () => {
    let receipt: Detail = {
      ...DRAFT,
      totals: NO_TOTALS,
      lines: [BOX_LINE, { ...RICE_LINE, docUnitPrice: '1000', docAmount: '5000' }],
    };
    const fetchMock = signedIn(ADMIN_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () => json(receipt),
      'PATCH /api/v1/receipt-lines/2': () => {
        receipt = {
          ...receipt,
          lines: [
            BOX_LINE,
            {
              ...RICE_LINE,
              enteredQty: '7',
              qtyBase: '7',
              docUnitPrice: '1500',
              docAmount: '10500',
            },
          ],
        };
        return json(receipt);
      },
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    const lines = within(await screen.findByRole('region', { name: form.linesTitle }));
    // The table's rows only read; the fields are the editor's, in its head.
    expect(within(lines.getAllByRole('rowgroup')[1]!).queryByRole('textbox')).toBeNull();
    expect(lines.queryByRole('columnheader', { name: form.markup })).toBeNull();

    await user.click(lines.getByRole('button', { name: `${mn.common.edit}: ${RICE_UNIT}` }));
    const edit = within(screen.getByRole('rowgroup', { name: panelText.editTitle }));
    const qty = edit.getByLabelText(mn.inventory.qty);
    expect(qty).toHaveValue('5');
    expect(edit.getByLabelText(form.unitPrice)).toHaveValue('1,000');
    // The line keeps its product and unit.
    expect(edit.getByLabelText(mn.inventory.unit)).toBeDisabled();
    expect(edit.queryByRole('button', { name: panelText.changeProduct })).toBeNull();

    await user.clear(qty);
    await user.type(qty, '7');
    await user.clear(edit.getByLabelText(form.unitPrice));
    await user.type(edit.getByLabelText(form.unitPrice), '1500');
    await user.click(edit.getByRole('button', { name: mn.common.save }));
    await waitFor(() =>
      expect(calls(fetchMock, 'PATCH', '/api/v1/receipt-lines/2')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'PATCH', '/api/v1/receipt-lines/2')[0])).toEqual({
      enteredQty: '7',
      docUnitPrice: '1500',
    });
    // The edit ends: the panel is for new lines again.
    expect(await screen.findByRole('rowgroup', { name: panelText.title })).toBeInTheDocument();
    expect(await lines.findByRole('cell', { name: '10,500' })).toBeInTheDocument();
  }, 15_000);

  it('marks an ordered box as not arrived without deleting it, and allows correcting the count', async () => {
    const ordered = {
      ...BOX_LINE,
      pieceUnitId: 70,
      expectedQty: '2',
      checkedAt: null,
      enteredQty: '0',
      qtyBase: '0',
      weightKg: '0.5',
    };
    let receipt: Detail = {
      ...DRAFT,
      origin: 'ORDER',
      lines: [ordered, RICE_LINE],
      uncheckedLines: 1,
    };
    const fetchMock = signedIn(WAREHOUSE_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () => json(receipt),
      'PATCH /api/v1/receipt-lines/1': () => {
        receipt = {
          ...receipt,
          uncheckedLines: 0,
          lines: [{ ...ordered, checkedAt: STAMP }, RICE_LINE],
        };
        return json(receipt);
      },
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    const lines = within(await screen.findByRole('region', { name: form.linesTitle }));
    const receive = mn.inventory.receipt.receive;
    const label = receive.notArrivedFor
      .replace('{{product}}', COLA.name)
      .replace('{{unit}}', mn.uoms.system.PCS);
    const mark = () => lines.getByRole('button', { name: label });
    expect(
      lines.getByRole('button', { name: `${mn.inventory.remove}: ${RICE_UNIT}` }),
    ).toBeEnabled();
    await user.click(mark());
    expect(await lines.findByText(receive.notArrived)).toBeVisible();
    expect(mark()).toBeDisabled();
    expect(calls(fetchMock, 'DELETE', '/api/v1/receipt-lines/1')).toHaveLength(0);
    const patches = calls(fetchMock, 'PATCH', '/api/v1/receipt-lines/1');
    expect(patches).toHaveLength(1);
    expect(await bodyOf(patches[0])).toEqual({ enteredQty: '0' });
    const row = lines.getByText(COLA.name).closest('tr')!;
    expect(within(row).getByText('48')).toBeVisible();
    expect(within(row).getAllByText('0')).toHaveLength(2);
    await user.click(row);
    const edit = within(screen.getByRole('rowgroup', { name: panelText.editTitle }));
    expect(edit.getByLabelText(mn.inventory.qty)).toHaveValue('0');
    expect(edit.getByLabelText(mn.inventory.qty)).toBeEnabled();
  });

  it('removes a line', async () => {
    const fetchMock = signedIn(WAREHOUSE_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () => json({ ...DRAFT, lines: [BOX_LINE, RICE_LINE] }),
      'DELETE /api/v1/receipt-lines/2': () => json({ ...DRAFT, lines: [BOX_LINE] }),
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    const lines = within(await screen.findByRole('region', { name: form.linesTitle }));
    await user.click(lines.getByRole('button', { name: `${mn.inventory.remove}: ${RICE_UNIT}` }));
    await waitFor(() => expect(lines.queryByRole('cell', { name: 'Будаа' })).toBeNull());
    expect(calls(fetchMock, 'DELETE', '/api/v1/receipt-lines/2')).toHaveLength(1);
  });

  it('answers F2 and Ctrl+Enter, and goes back to the search after an edit (ADR-0156)', async () => {
    const fetchMock = signedIn(WAREHOUSE_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () => json({ ...DRAFT, lines: [BOX_LINE] }),
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    const lines = within(await screen.findByRole('region', { name: form.linesTitle }));
    await user.click(lines.getByRole('button', { name: `${mn.common.edit}: ${COLA_UNIT}` }));
    const edit = within(screen.getByRole('rowgroup', { name: panelText.editTitle }));
    await waitFor(() => expect(edit.getByLabelText(mn.inventory.qty)).toHaveFocus());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(productSearch()).toHaveFocus());

    (document.activeElement as HTMLElement).blur();
    await user.keyboard('{F2}');
    expect(productSearch()).toHaveFocus();

    await user.keyboard('{Control>}{Enter}{/Control}');
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByRole('button', { name: mn.inventory.receipt.post })).toBeInTheDocument();
    expect(calls(fetchMock, 'POST', '/api/v1/receipts/5/post')).toHaveLength(0);
  });

  it('reads no scan while the posting dialog is open', async () => {
    const fetchMock = signedIn(WAREHOUSE_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () => json({ ...DRAFT, lines: [BOX_LINE] }),
      'GET /api/v1/barcodes/4006381333931': () => json(COLA_BOX),
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: mn.inventory.receipt.post }));
    const dialog = within(await screen.findByRole('dialog'));
    await waitFor(() =>
      expect(dialog.getByRole('button', { name: mn.inventory.receipt.post })).toHaveFocus(),
    );
    await wedgeScan('4006381333931');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls(fetchMock, 'GET', '/api/v1/barcodes/4006381333931')).toHaveLength(0);
    expect(calls(fetchMock, 'POST', '/api/v1/receipts/5/post')).toHaveLength(0);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('the delivery note header', () => {
  it('saves each change of a draft and asks for the account before posting', async () => {
    let receipt: Detail = { ...DRAFT, paymentMethod: 'BANK', lines: [BOX_LINE] };
    const fetchMock = signedIn(WAREHOUSE_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () => json(receipt),
      'PATCH /api/v1/receipts/5': async (request) => {
        const body = (await request.clone().json()) as Partial<Detail>;
        receipt = { ...receipt, ...body };
        return json(receipt);
      },
      'POST /api/v1/receipts/5/post': () => {
        receipt = {
          ...receipt,
          status: 'POSTED',
          number: 'GR-2026-000001',
          costingStatus: 'PENDING',
          effectiveDate: '2026-10-11',
        };
        return json(receipt);
      },
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    const header = within(await screen.findByRole('region', { name: form.header }));
    const counter = header.getByLabelText(form.counterAccount);
    expect(counter).toHaveValue('');
    // The warehouse never sees the discounts.
    expect(screen.queryByRole('region', { name: discountsText.title })).toBeNull();

    await user.click(screen.getByRole('button', { name: mn.inventory.receipt.post }));
    expect(header.getByText(mn.validation.moneyAccountRequired)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();

    // «Харилцсан данс» lists only the payables and the count difference (ADR-0154).
    await user.click(counter);
    expect((await screen.findAllByRole('option')).map((row) => row.textContent)).toEqual([
      '310101 · Байгууллагад өгөх өглөг',
      '310105 · Ачаа тээврийн зардал',
      '313011 · Тооллогын зөрүү',
    ]);
    await user.click(screen.getByRole('option', { name: /313011/ }));
    await waitFor(() => expect(calls(fetchMock, 'PATCH', '/api/v1/receipts/5')).toHaveLength(1));
    expect(await bodyOf(calls(fetchMock, 'PATCH', '/api/v1/receipts/5')[0])).toEqual({
      paymentMethod: 'CREDIT',
      counterAccountCode: '313011',
    });
    expect(counter).toHaveValue('313011 · Тооллогын зөрүү');
    expect(header.queryByText(mn.validation.moneyAccountRequired)).toBeNull();

    await user.type(header.getByLabelText(form.note), 'Сарын');
    await user.tab();
    await waitFor(() => expect(calls(fetchMock, 'PATCH', '/api/v1/receipts/5')).toHaveLength(2));
    expect(await bodyOf(calls(fetchMock, 'PATCH', '/api/v1/receipts/5')[1])).toEqual({
      note: 'Сарын',
    });

    await user.click(screen.getByRole('button', { name: mn.inventory.receipt.post }));
    const dialog = within(await screen.findByRole('dialog'));
    await waitFor(() =>
      expect(dialog.getByRole('button', { name: mn.inventory.receipt.post })).toHaveFocus(),
    );
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { name: 'GR-2026-000001' })).toBeInTheDocument();
    const posts = calls(fetchMock, 'POST', '/api/v1/receipts/5/post');
    expect(posts).toHaveLength(1);
    expect(posts[0]!.headers.get('Idempotency-Key')).toMatch(UUID);
    expect(await screen.findByRole('status')).toHaveTextContent('GR-2026-000001');
  }, 15_000);

  it('shows a refused account on its field', async () => {
    const receipt: Detail = {
      ...DRAFT,
      lines: [BOX_LINE],
    };
    const fetchMock = signedIn(WAREHOUSE_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () => json(receipt),
      'PATCH /api/v1/receipts/5': () =>
        json(
          {
            type: 'https://tugeel.local/errors/VALIDATION_FAILED',
            title: 'VALIDATION_FAILED',
            status: 422,
            code: 'VALIDATION_FAILED',
            errors: [{ path: 'moneyAccountId', constraint: 'kind', message: 'refused' }],
          },
          422,
        ),
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    const header = within(await screen.findByRole('region', { name: form.header }));
    const counter = header.getByLabelText(form.counterAccount);
    await waitFor(() => expect(counter).toHaveValue('310101 · Байгууллагад өгөх өглөг'));
    await choose(user, counter, /313011/);
    expect(await header.findByText(mn.validation.moneyAccountRequired)).toBeInTheDocument();
    // The refusal undoes the change.
    await waitFor(() => expect(counter).toHaveValue('310101 · Байгууллагад өгөх өглөг'));
  });

  it('reads only once posted, with the print links', async () => {
    renderApp(
      '/inventory/receipts/5',
      signedIn(WAREHOUSE_ME, {
        ...editorRoutes,
        'GET /api/v1/receipts/5': () =>
          json({
            ...POSTED,
            paymentMethod: 'CASH',
            moneyAccountName: 'Касс',
            warehouses: [{ id: WH1.id, name: WH1.name }, WH2],
          }),
      }),
    );
    const user = userEvent.setup();
    const header = within(await screen.findByRole('region', { name: form.header }));
    // Folded: whose goods, the day and the number; the rest on «Дэлгэрэнгүй».
    expect(header.getByText(SUPPLIER.name)).toBeInTheDocument();
    expect(header.getByText('GR-2026-000005')).toBeInTheDocument();
    expect(header.queryByText('П-123')).toBeNull();
    const lines = within(screen.getByRole('region', { name: form.linesTitle }));
    expect(lines.queryByRole('table')).toBeNull();
    await unfold(user, form.header);
    expect(header.getByText('П-123')).toBeInTheDocument();
    expect(header.getByText('GR-2026-000005')).toBeInTheDocument();
    expect(header.getByText('Касс')).toBeInTheDocument();
    expect(header.getByText(`${WH1.name}, ${WH2.name}`)).toBeInTheDocument();
    expect(header.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('rowgroup', { name: panelText.title })).toBeNull();
    expect(screen.queryByRole('button', { name: mn.inventory.receipt.post })).toBeNull();
    // Both papers open in a new tab.
    const document = screen.getByRole('link', { name: mn.inventory.receipt.print.document });
    expect(document).toHaveAttribute('href', '/inventory/receipts/5/print/document');
    expect(document).toHaveAttribute('target', '_blank');
    const lists = screen.getByRole('link', { name: mn.inventory.receipt.print.warehouse });
    expect(lists).toHaveAttribute('href', '/inventory/receipts/5/print/warehouse');
    expect(lists).toHaveAttribute('target', '_blank');
  });

  it('prints a draft too', async () => {
    renderApp(
      '/inventory/receipts/5',
      signedIn(WAREHOUSE_ME, {
        ...editorRoutes,
        'GET /api/v1/receipts/5': () => json({ ...DRAFT, lines: [BOX_LINE] }),
      }),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: mn.common.print }));
    expect(
      await screen.findByRole('menuitem', { name: mn.inventory.receipt.print.document }),
    ).toHaveAttribute('href', '/inventory/receipts/5/print/document');
    expect(
      screen.getByRole('menuitem', { name: mn.inventory.receipt.print.warehouse }),
    ).toHaveAttribute('href', '/inventory/receipts/5/print/warehouse');
  });
  it('edits a posted receipt in place and shows who changed what (ADR-0336)', async () => {
    const revision = mn.inventory.revision;
    const seen: Request[] = [];
    const edited: Detail = {
      ...POSTED,
      lines: [{ ...BOX_LINE, id: 9, enteredQty: '1', qtyBase: '24' }],
      revisions: [
        {
          revision: 1,
          createdAt: '2026-12-11T03:00:00Z',
          createdByName: 'Нярав Дорж',
          reason: 'Тоо буруу',
          changes: [
            {
              kind: 'CHANGED',
              productSku: COLA.sku,
              productName: COLA.name,
              unitName: 'хайрцаг',
              warehouseName: WH1.name,
              warehouseNameBefore: null,
              qtyBefore: '2 хайрцаг',
              qtyAfter: '1 хайрцаг',
              priceBefore: null,
              priceAfter: null,
            },
          ],
        },
      ],
    };
    let current: Detail = POSTED;
    renderApp(
      '/inventory/receipts/5',
      signedIn(WAREHOUSE_ME, {
        ...editorRoutes,
        'GET /api/v1/receipts/5': () => json(current),
        'POST /api/v1/receipts/5/revise': (request) => {
          seen.push(request.clone());
          current = edited;
          return json(edited);
        },
      }),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: revision.edit }));
    const dialog = within(await screen.findByRole('region', { name: revision.title }));
    // The lines card itself is edited (owner 2026-12-17): no extra window.
    expect(screen.queryByRole('dialog')).toBeNull();
    // A keeper sees no prices.
    expect(dialog.queryByLabelText(revision.priceOf.replace('{{product}}', COLA.name))).toBeNull();
    const qty = dialog.getByLabelText(revision.qtyOf.replace('{{product}}', COLA.name));
    await user.clear(qty);
    await user.type(qty, '1');
    // Every edit says why (owner 2026-12-28): without it the save only asks.
    await user.click(screen.getByRole('button', { name: revision.save }));
    expect(dialog.getByText(mn.validation.required)).toBeInTheDocument();
    expect(seen).toHaveLength(0);
    await user.type(dialog.getByLabelText(revision.reasonLabel), 'Тоо буруу');
    await user.click(screen.getByRole('button', { name: revision.save }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(await seen[0]?.json()).toEqual({
      reason: 'Тоо буруу',
      lines: [{ lineId: BOX_LINE.id, productUnitId: BOX_LINE.productUnitId, enteredQty: '1' }],
    });
    const history = within(await screen.findByRole('region', { name: revision.historyTitle }));
    expect(history.getByText(/Нярав Дорж/)).toBeInTheDocument();
    expect(history.getByText(/2 хайрцаг → 1 хайрцаг/)).toBeInTheDocument();
  });
  it('corrects the unit, the amount and the date of a priced receipt (ADR-0419)', async () => {
    const revision = mn.inventory.revision;
    const named = (text: string) => text.replace('{{product}}', COLA.name);
    const seen: Request[] = [];
    const priced: Detail = {
      ...POSTED,
      costingStatus: 'COSTED',
      supplierDocDate: '2026-12-20',
      lines: [
        {
          ...BOX_LINE,
          enteredQty: '2',
          qtyBase: '48',
          factorSnapshot: '24',
          docUnitPrice: '24000.00',
          docAmount: '48000.00',
          units: [
            { id: 901, name: 'ш', factor: '1' },
            { id: BOX_LINE.productUnitId, name: BOX_LINE.unitName, factor: '24' },
          ],
        },
      ],
    };
    renderApp(
      '/inventory/receipts/5',
      signedIn(ADMIN_ME, {
        ...editorRoutes,
        'GET /api/v1/receipts/5': () => json(priced),
        'POST /api/v1/receipts/5/revise': (request) => {
          seen.push(request.clone());
          return json(priced);
        },
      }),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: revision.edit }));
    const editor = within(await screen.findByRole('region', { name: revision.title }));
    const qty = editor.getByLabelText(named(revision.qtyOf));
    const price = editor.getByLabelText(named(revision.priceOf));
    const amount = editor.getByLabelText(named(revision.amountOf));
    expect(price).toHaveValue('24,000');
    expect(amount).toHaveValue('48,000');
    // The boxes as pieces: the same goods and money, and the other reading one tap away.
    await user.selectOptions(editor.getByLabelText(named(revision.unitOf)), 'ш');
    expect(qty).toHaveValue('48');
    expect(price).toHaveValue('1,000');
    expect(amount).toHaveValue('48,000');
    await user.click(
      editor.getByRole('button', { name: revision.unitAsNumber.replace('{{qty}}', '2 ш') }),
    );
    expect(qty).toHaveValue('2');
    expect(price).toHaveValue('24,000');
    // The whole amount typed: the price per piece and the foot follow.
    await user.clear(qty);
    await user.type(qty, '50');
    await user.clear(amount);
    await user.type(amount, '60000');
    expect(price).toHaveValue('1,200');
    expect(editor.getByRole('row', { name: new RegExp(revision.total) })).toHaveTextContent(
      '60,000',
    );
    // The date of a priced receipt.
    const date = editor.getByLabelText(form.date);
    expect(date).toBeEnabled();
    await user.clear(date);
    await user.type(date, '2026-12-01');
    expect(editor.getByText(revision.dateMoves)).toBeInTheDocument();
    await user.type(editor.getByLabelText(revision.reasonLabel), 'Нэгж буруу');
    await user.click(screen.getByRole('button', { name: revision.save }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(await seen[0]?.json()).toEqual({
      reason: 'Нэгж буруу',
      supplierDocDate: '2026-12-01',
      lines: [{ lineId: BOX_LINE.id, productUnitId: 901, enteredQty: '50', amount: '60000' }],
    });
  });
  it('moves a priced receipt to another supplier (ADR-0430)', async () => {
    const revision = mn.inventory.revision;
    const seen: Request[] = [];
    const other = { ...SUPPLIER, id: 4, code: '011', name: 'Милко ХХК' };
    const priced: Detail = { ...POSTED, costingStatus: 'COSTED' };
    const moved: Detail = {
      ...priced,
      supplierId: other.id,
      supplierName: other.name,
      revisions: [
        {
          revision: 1,
          createdAt: '2026-12-31T03:00:00Z',
          createdByName: 'Нягтлан Сараа',
          reason: 'Нийлүүлэгч буруу',
          changes: [
            {
              kind: 'SUPPLIER',
              productSku: '',
              productName: '',
              unitName: '',
              warehouseName: '',
              warehouseNameBefore: null,
              qtyBefore: null,
              qtyAfter: null,
              priceBefore: null,
              priceAfter: null,
              noteBefore: 'МСМ ХХК (010)',
              noteAfter: 'Милко ХХК (011)',
            },
          ],
        },
      ],
    };
    let current = priced;
    renderApp(
      '/inventory/receipts/5',
      signedIn(ADMIN_ME, {
        ...editorRoutes,
        'GET /api/v1/suppliers': () => list([SUPPLIER, other]),
        'GET /api/v1/receipts/5': () => json(current),
        'POST /api/v1/receipts/5/revise': (request) => {
          seen.push(request.clone());
          current = moved;
          return json(moved);
        },
      }),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: revision.edit }));
    const editor = within(await screen.findByRole('region', { name: revision.title }));
    const field = editor.getByLabelText(mn.inventory.receipts.supplier);
    await user.clear(field);
    await user.type(field, 'Милко');
    await user.click(await screen.findByRole('option', { name: /Милко ХХК/ }));
    // Whose debt it leaves and whose it becomes is said before the save.
    expect(
      editor.getByText(
        revision.supplierMoves
          .replace('{{before}}', priced.supplierName)
          .replace('{{after}}', other.name),
      ),
    ).toBeInTheDocument();
    await user.type(editor.getByLabelText(revision.reasonLabel), 'Нийлүүлэгч буруу');
    await user.click(screen.getByRole('button', { name: revision.save }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(await seen[0]?.json()).toMatchObject({ reason: 'Нийлүүлэгч буруу', supplierId: 4 });
    const history = within(await screen.findByRole('region', { name: revision.historyTitle }));
    expect(history.getByText(/МСМ ХХК \(010\) → Милко ХХК \(011\)/)).toBeInTheDocument();
  });
  it('deletes a posted receipt by taking every line out, with a reason (ADR-0362)', async () => {
    const revision = mn.inventory.revision;
    const seen: Request[] = [];
    renderApp(
      '/inventory/receipts/5',
      signedIn(WAREHOUSE_ME, {
        ...editorRoutes,
        'GET /api/v1/receipts/5': () => json(POSTED),
        'GET /api/v1/receipts/5/deletion': () => json({ goodsUsed: false, products: [] }),
        'POST /api/v1/receipts/5/delete': (request) => {
          seen.push(request.clone());
          return json({ id: 5, number: POSTED.number });
        },
      }),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: revision.edit }));
    const dialog = within(await screen.findByRole('region', { name: revision.title }));
    // The lines card itself is edited (owner 2026-12-17): no extra window.
    expect(screen.queryByRole('dialog')).toBeNull();
    for (const line of POSTED.lines) {
      await user.click(
        dialog.getByRole('button', {
          name: revision.remove.replace('{{product}}', line.productName),
        }),
      );
    }
    expect(dialog.getByText(revision.cancelHint)).toBeInTheDocument();
    expect(await dialog.findByText(revision.deletion.safe)).toBeInTheDocument();
    // No reason, no deleting.
    const cancel = screen.getByRole('button', { name: revision.cancelSave });
    expect(cancel).toBeDisabled();
    await user.type(dialog.getByLabelText(revision.reasonLabel), 'Давхар орсон');
    await user.click(cancel);
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(await seen[0]?.json()).toEqual({ reason: 'Давхар орсон' });
  });

  it('shows what is sold from the receipt and deletes it only once allowed (ADR-0434)', async () => {
    const revision = mn.inventory.revision;
    const seen: Request[] = [];
    let asked = 0;
    const row = {
      productId: 1,
      productSku: '000100',
      productName: 'Кола 0.5л',
      unitName: 'ширхэг',
      warehouseId: 1,
      warehouseName: 'Хуурай агуулах',
      qty: '48',
      onHand: '30',
      onHandAfter: '-18',
      used: true,
      corrected: '-12',
    };
    renderApp(
      '/inventory/receipts/5',
      signedIn(WAREHOUSE_ME, {
        ...editorRoutes,
        'GET /api/v1/receipts/5': () => json(POSTED),
        'GET /api/v1/receipts/5/deletion': () => {
          asked += 1;
          return json({
            goodsUsed: true,
            products: [
              row,
              {
                ...row,
                productId: 2,
                productSku: '000200',
                productName: 'Сүү 1л',
                onHand: '90',
                onHandAfter: '42',
                used: false,
                corrected: '0',
              },
            ],
          });
        },
        'POST /api/v1/receipts/5/delete': (request) => {
          seen.push(request.clone());
          return seen.length === 1
            ? problem('RECEIPT_PERIOD_CLOSED', 409)
            : json({ id: 5, number: POSTED.number, archiveId: 1 });
        },
      }),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: revision.edit }));
    const editor = within(await screen.findByRole('region', { name: revision.title }));
    // Nothing is asked while lines stay.
    expect(asked).toBe(0);
    for (const line of POSTED.lines) {
      await user.click(
        editor.getByRole('button', {
          name: revision.remove.replace('{{product}}', line.productName),
        }),
      );
    }
    const preview = within(await editor.findByRole('region', { name: revision.deletion.title }));
    expect(preview.getByText(/^-18/)).toHaveClass('text-destructive');
    expect(
      preview.getByText(revision.deletion.corrected.replace('{{qty}}', '-12 ширхэг')),
    ).toBeInTheDocument();
    // The product untouched since is only counted.
    expect(preview.queryByText('Сүү 1л')).toBeNull();
    expect(
      preview.getByText(revision.deletion.others.replace('{{count}}', '1')),
    ).toBeInTheDocument();
    await user.type(editor.getByLabelText(revision.reasonLabel), 'Давхар орсон');
    const save = screen.getByRole('button', { name: revision.cancelSave });
    expect(save).toBeDisabled();
    const allow = preview.getByRole('checkbox', { name: revision.deletion.allow });
    await user.click(allow);
    await user.click(save);
    await waitFor(() => expect(seen).toHaveLength(1));
    // Refused: the numbers are read again and allowed again.
    await waitFor(() => expect(asked).toBe(2));
    await waitFor(() => expect(allow).not.toBeChecked());
    await user.click(allow);
    await user.click(save);
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(await seen[1]?.json()).toEqual({ reason: 'Давхар орсон', goodsUsed: true });
  });
});

describe('delivery-note prices (ADR-0078, ADR-0099)', () => {
  it('shows the totals with the VAT taken out', async () => {
    renderApp(
      '/inventory/receipts/5',
      signedIn(ADMIN_ME, {
        ...editorRoutes,
        'GET /api/v1/receipts/5': () =>
          json({
            ...DRAFT,
            supplierVatPayer: true,
            vatRatePct: '10',
            totals: {
              docTotal: '48000',
              discountTotal: '0',
              discountTooLarge: false,
              netTotal: '48000',
              vatTotal: '4363.64',
              costTotal: '43636.36',
              pricedLines: 1,
            },
            lines: [
              {
                ...BOX_LINE,
                enteredQty: '2',
                qtyBase: '48',
                weightKg: '0.26',
                docUnitPrice: '24000',
                docAmount: '48000',
              },
              { ...RICE_LINE, docUnitPrice: null, docAmount: null },
            ],
          }),
      }),
    );
    expect(await screen.findByText(form.vatNote.replace('{{rate}}', '10'))).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: /мөр/ }));
    const totals = within(await screen.findByLabelText(mn.inventory.costing.total));
    expect(totals.getByText('48,000₮')).toBeInTheDocument();
    expect(totals.getByText(form.vatTotal)).toBeInTheDocument();
    expect(totals.getByText('4,363.64₮')).toBeInTheDocument();
    expect(totals.getByText('43,636.36₮')).toBeInTheDocument();
    // No discount: no payable line.
    expect(totals.queryByText(form.netTotal)).toBeNull();
    expect(
      screen.getByText(form.pricedHint.replace('{{priced}}', '1').replace('{{count}}', '2')),
    ).toBeInTheDocument();
    const lines = within(screen.getByRole('region', { name: form.linesTitle }));
    expect(lines.getByRole('cell', { name: '24,000' })).toBeInTheDocument();
    // «Жин (кг)»: 48 pieces of 0.26 kg; rice has no weight.
    expect(lines.getByRole('columnheader', { name: form.weightTotalColumn })).toBeInTheDocument();
    const cola = within(lines.getByRole('row', { name: /Кока кола/ }));
    expect(cola.getByRole('cell', { name: '6.24' })).toBeInTheDocument();
    expect(cola.getByRole('cell', { name: '12.48' })).toBeInTheDocument();
    const rice = within(lines.getByRole('row', { name: /Будаа/ }));
    expect(rice.getAllByRole('cell', { name: mn.common.none }).length).toBeGreaterThan(0);
  });

  it('never shows prices to the warehouse', async () => {
    const fetchMock = signedIn(WAREHOUSE_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () => json({ ...DRAFT, lines: [BOX_LINE] }),
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const lines = within(await screen.findByRole('region', { name: form.linesTitle }));
    expect(lines.getByRole('cell', { name: COLA.name })).toBeInTheDocument();
    expect(lines.queryByRole('columnheader', { name: form.unitPrice })).toBeNull();
    expect(lines.queryByRole('columnheader', { name: form.markup })).toBeNull();
    // The sale price per piece is for everyone.
    expect(screen.queryByLabelText(form.unitPrice)).toBeNull();
    expect(screen.queryByLabelText(mn.inventory.costing.total)).toBeNull();
    expect(calls(fetchMock, 'GET', '/api/v1/receipts/last-prices')).toHaveLength(0);
  });
});

describe('discounts and free goods of a draft (ADR-0103)', () => {
  it('adds a discount on the whole note, then one on chosen lines', async () => {
    let receipt: Detail = PRICED_DRAFT;
    const fetchMock = signedIn(ADMIN_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () => json(receipt),
      'PUT /api/v1/receipts/5/discounts': async (request) => {
        const body = (await request.clone().json()) as Schemas['ReceiptDiscountsRequest'];
        receipt = {
          ...receipt,
          discounts: body.discounts.map((discount, index) => ({
            id: index + 1,
            kind: discount.kind,
            pct: discount.pct ?? null,
            amount: discount.amount ?? null,
            lineIds: discount.lineIds ?? [],
            onGross: discount.onGross ?? false,
            total: discount.kind === 'NOTE' ? '2650' : '1000',
          })),
        };
        return json(receipt);
      },
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    const puts = () => calls(fetchMock, 'PUT', '/api/v1/receipts/5/discounts');
    const card = await openDiscounts(user);
    expect(card.getByText(discountsText.empty)).toBeInTheDocument();

    await user.click(card.getByRole('button', { name: discountsText.add }));
    await user.click(await screen.findByRole('menuitem', { name: discountsText.kinds.NOTE }));
    const value = card.getByLabelText(discountsText.value);
    await user.type(value, '0{Enter}');
    expect(card.getByText(discountsText.valueInvalid)).toBeInTheDocument();
    expect(puts()).toHaveLength(0);
    await user.clear(value);
    await user.type(value, '5{Enter}');
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(await bodyOf(puts()[0])).toEqual({
      discounts: [{ kind: 'NOTE', pct: '5', amount: null, lineIds: [], onGross: false }],
    });
    const note = within(
      await card.findByRole('row', { name: new RegExp(discountsText.kinds.NOTE) }),
    );
    expect(note.getByText(discountsText.wholeNote)).toBeInTheDocument();
    expect(note.getByText('5%')).toBeInTheDocument();
    expect(note.getByText('-2,650₮')).toBeInTheDocument();

    // One discount on the whole note at most; a second one on chosen lines.
    await user.click(card.getByRole('button', { name: discountsText.add }));
    expect(await screen.findByRole('menuitem', { name: discountsText.kinds.NOTE })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await user.click(screen.getByRole('menuitem', { name: discountsText.kinds.LINES }));
    await user.type(card.getByLabelText(discountsText.value), '1000');
    await user.selectOptions(card.getByLabelText(discountsText.valueKind), '₮');
    await user.click(card.getByRole('button', { name: mn.common.save }));
    // Without a line ticked nothing is saved (the message repeats the list's caption).
    expect(card.getAllByText(discountsText.chooseLines)).toHaveLength(2);
    expect(puts()).toHaveLength(1);
    await user.click(card.getByRole('checkbox', { name: startingWith(COLA_UNIT) }));
    await user.click(card.getByRole('checkbox', { name: startingWith(RICE_UNIT) }));
    await user.click(card.getByRole('button', { name: mn.common.save }));
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(await bodyOf(puts()[1])).toEqual({
      discounts: [
        { kind: 'NOTE', pct: '5', amount: null, lineIds: [], onGross: false },
        { kind: 'LINES', pct: null, amount: '1000', lineIds: [1, 2], onGross: false },
      ],
    });
    const chosen = within(
      await card.findByRole('row', { name: new RegExp(discountsText.kinds.LINES) }),
    );
    // The first product and how many more; all of them on a press.
    expect(chosen.queryByText(RICE_UNIT)).toBeNull();
    await user.click(chosen.getByRole('button', { name: startingWith(COLA_UNIT) }));
    expect(chosen.getByText(RICE_UNIT)).toBeInTheDocument();
    expect(chosen.getByText('-1,000₮')).toBeInTheDocument();
  }, 20_000);

  it('marks the lines that already have a discount when another is added', async () => {
    const line = (id: number, pct: string | null, amount: string | null, lineIds: number[]) =>
      ({ id, kind: 'LINES', pct, amount, lineIds, onGross: false, total: '100' }) as const;
    let receipt: Detail = { ...PRICED_DRAFT, discounts: [NOTE_5, line(2, '4', null, [1])] };
    const fetchMock = signedIn(ADMIN_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () => json(receipt),
    });
    const box = (card: ReturnType<typeof within>, name: string) =>
      card.getByRole('checkbox', { name: startingWith(name) });
    const user = userEvent.setup();
    const addLines = async () => {
      renderApp('/inventory/receipts/5', fetchMock);
      const card = await openDiscounts(user);
      await user.click(card.getByRole('button', { name: discountsText.add }));
      await user.click(await screen.findByRole('menuitem', { name: discountsText.kinds.LINES }));
      return card;
    };

    // The note's own discount marks no line; a chosen product's shows its figure.
    let card = await addLines();
    expect(box(card, COLA_UNIT)).toHaveAccessibleName(
      expect.stringContaining(`${discountsText.discounted} · 4%`),
    );
    expect(box(card, RICE_UNIT)).not.toHaveAccessibleName(
      expect.stringContaining(discountsText.discounted),
    );
    // It can still be chosen again: a supplier may give two discounts on one product.
    await user.click(box(card, COLA_UNIT));
    expect(box(card, COLA_UNIT)).toBeChecked();
    cleanup();

    // An amount spread over several lines is not one line's figure.
    receipt = {
      ...receipt,
      discounts: [line(2, '4', null, [1]), line(3, null, '700', [1]), line(4, null, '900', [1, 2])],
    };
    card = await addLines();
    expect(box(card, COLA_UNIT)).toHaveAccessibleName(
      expect.stringContaining(`${discountsText.discounted} · 4% + 700₮`),
    );
    expect(box(card, RICE_UNIT)).toHaveAccessibleName(
      expect.stringMatching(new RegExp(`${discountsText.discounted}$`)),
    );
  }, 20_000);

  it('removes a discount and saves the rest; one above its lines is named', async () => {
    let receipt: Detail = {
      ...PRICED_DRAFT,
      totals: { ...PRICED_DRAFT.totals!, discountTooLarge: true },
      discounts: [
        NOTE_5,
        {
          id: 2,
          kind: 'LINES',
          pct: null,
          amount: '9000',
          lineIds: [2],
          onGross: false,
          total: null,
        },
      ],
    };
    const fetchMock = signedIn(ADMIN_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () => json(receipt),
      'PUT /api/v1/receipts/5/discounts': () => {
        receipt = {
          ...receipt,
          discounts: [NOTE_5],
          totals: { ...receipt.totals!, discountTooLarge: false },
        };
        return json(receipt);
      },
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    const card = await openDiscounts(user);
    expect(card.getByText(discountsText.tooLarge)).toBeInTheDocument();
    // 9,000₮ off rice of 5,000₮ comes to no tugriks yet.
    const tooLarge = within(card.getByRole('row', { name: new RegExp(discountsText.kinds.LINES) }));
    expect(tooLarge.getByText(RICE_UNIT)).toBeInTheDocument();
    expect(tooLarge.getByText('9,000₮')).toBeInTheDocument();
    expect(tooLarge.getByText(mn.common.none)).toBeInTheDocument();

    await user.click(
      card.getByRole('button', { name: `${mn.inventory.remove}: ${discountsText.kinds.LINES}` }),
    );
    await waitFor(() =>
      expect(calls(fetchMock, 'PUT', '/api/v1/receipts/5/discounts')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/receipts/5/discounts')[0])).toEqual({
      discounts: [{ kind: 'NOTE', pct: '5', amount: null, lineIds: [], onGross: false }],
    });
    await waitFor(() => expect(card.queryByText(discountsText.tooLarge)).toBeNull());
    expect(card.queryByRole('row', { name: new RegExp(discountsText.kinds.LINES) })).toBeNull();
  });

  it('adds free goods by product and quantity, marked among the lines and listed in the sheet', async () => {
    const FREE_RICE: Schemas['ReceiptLine'] = {
      ...RICE_LINE,
      id: 3,
      enteredQty: '3',
      qtyBase: '3',
      freeGoods: true,
    };
    let receipt: Detail = { ...PRICED_DRAFT, lines: [PRICED_DRAFT.lines[0]!] };
    const fetchMock = signedIn(ADMIN_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () => json(receipt),
      'POST /api/v1/receipts/5/lines': () => {
        receipt = { ...receipt, lines: [...receipt.lines, FREE_RICE] };
        return json(receipt, 201);
      },
      'DELETE /api/v1/receipt-lines/3': () => {
        receipt = { ...receipt, lines: receipt.lines.filter((line) => line.id !== 3) };
        return json(receipt);
      },
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    const card = await openDiscounts(user);
    await user.click(card.getByRole('button', { name: discountsText.add }));
    await user.click(await screen.findByRole('menuitem', { name: discountsText.kinds.FREE }));
    const free = within(card.getByRole('region', { name: discountsText.freeTitle }));
    // Free goods have no payable price; the invoice reference is optional.
    expect(free.queryByLabelText(form.unitPrice)).toBeNull();
    await user.click(free.getByRole('combobox', { name: mn.inventory.product }));
    await user.keyboard('Будаа');
    await waitFor(() =>
      expect(screen.getByRole('option', { name: /Будаа/ })).toHaveAttribute(
        'aria-selected',
        'true',
      ),
    );
    await user.keyboard('{Enter}');
    const qty = free.getByLabelText(mn.inventory.qty);
    await waitFor(() => expect(qty).toHaveFocus());
    await user.keyboard('3{Enter}');
    expect(free.getByLabelText(mn.pricing.settings.printedUnitPrice)).toHaveFocus();
    expect(calls(fetchMock, 'POST', '/api/v1/receipts/5/lines')).toHaveLength(0);
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/receipts/5/lines')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'POST', '/api/v1/receipts/5/lines')[0])).toEqual({
      productUnitId: 110,
      enteredQty: '3',
      freeGoods: true,
      printedUnitPrice: null,
    });
    const freeList = within(await card.findByRole('region', { name: discountsText.freeList }));
    const row = within(freeList.getByRole('row', { name: /Будаа/ }));
    expect(row.getByRole('cell', { name: '3' })).toBeInTheDocument();
    // Behind the sheet it stands among the lines with its mark (ADR-0412).
    const hidden = { hidden: true };
    const lines = within(screen.getByRole('region', { name: form.linesTitle, ...hidden }));
    expect(lines.getByRole('cell', { name: COLA.name, ...hidden })).toBeInTheDocument();
    expect(lines.getByRole('cell', { name: /^Урамшуулал.*Будаа/, ...hidden })).toBeInTheDocument();

    await user.click(
      freeList.getByRole('button', { name: `${mn.inventory.remove}: ${RICE_UNIT}` }),
    );
    await waitFor(() =>
      expect(calls(fetchMock, 'DELETE', '/api/v1/receipt-lines/3')).toHaveLength(1),
    );
    await waitFor(() =>
      expect(card.queryByRole('region', { name: discountsText.freeList })).toBeNull(),
    );
  }, 20_000);
});

describe('costs of a posted receipt (ADR-0047 #1)', () => {
  it('takes a unit price or an amount per line and opens the next receipt waiting', async () => {
    const fetchMock = signedIn(ACCOUNTANT_ME, {
      'GET /api/v1/warehouses': () => list([WH1]),
      'GET /api/v1/receipts/5': () => json(COSTED_POSTED),
      'GET /api/v1/receipts': () => list([summary(7), summary(5), summary(4)]),
      'PUT /api/v1/receipts/5/costs': () =>
        json({ ...COSTED_POSTED, costingStatus: 'COSTED', costingVersion: 1 }),
      'GET /api/v1/receipts/4': () => json({ ...COSTED_POSTED, id: 4, number: 'GR-2026-000004' }),
    });
    const { router } = renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    // Folded, the section still says that prices are missing.
    const missing = (count: string) => form.missingPrices.replace('{{count}}', count);
    expect(await screen.findByText(missing('2'))).toBeInTheDocument();
    await unfold(user, form.linesTitle);
    const price = await screen.findByRole('textbox', { name: `${form.unitPrice}: ${COLA_UNIT}` });
    const next = screen.getByRole('button', { name: mn.inventory.costing.saveAndNext });
    expect(next).toBeDisabled();
    // Quantities stay as posted.
    expect(screen.queryByRole('textbox', { name: `${mn.inventory.qty}: ${COLA_UNIT}` })).toBeNull();
    await user.type(price, '24000');
    expect(screen.getByRole('textbox', { name: `${form.amount}: ${COLA_UNIT}` })).toHaveAttribute(
      'placeholder',
      '48,000',
    );
    await user.click(
      screen.getByRole('switch', { name: `${mn.inventory.costing.freeGoods}: ${RICE_UNIT}` }),
    );
    expect(screen.queryByText(missing('1'))).toBeNull();
    // What was typed stays while the section is folded.
    await user.click(
      screen.getByRole('button', {
        name: mn.common.hideDetailsOf.replace('{{name}}', form.linesTitle),
      }),
    );
    expect(price).not.toBeInTheDocument();
    await user.click(next);

    await waitFor(() => expect(router.state.location.pathname).toBe('/inventory/receipts/4'));
    const put = calls(fetchMock, 'PUT', '/api/v1/receipts/5/costs')[0];
    expect(await bodyOf(put)).toEqual({
      costingVersion: 0,
      lines: [
        { lineId: 1, unitPrice: '24000' },
        { lineId: 2, freeGoods: true },
      ],
    });
    expect(put!.headers.get('Idempotency-Key')).toMatch(UUID);
    expect(await screen.findByRole('heading', { name: 'GR-2026-000004' })).toBeInTheDocument();
  }, 15_000);

  it('sends changed discounts with the costs, the free goods listed apart', async () => {
    const fetchMock = signedIn(ACCOUNTANT_ME, {
      'GET /api/v1/warehouses': () => list([WH1]),
      'GET /api/v1/receipts/5': () =>
        json({
          ...COSTED_POSTED,
          discounts: [NOTE_5],
          lines: [
            {
              ...BOX_LINE,
              enteredQty: '2',
              qtyBase: '48',
              docUnitPrice: '24000',
              docAmount: '48000',
            },
            { ...RICE_LINE, freeGoods: true },
          ],
        }),
      'GET /api/v1/receipts': () => list([summary(5)]),
      'PUT /api/v1/receipts/5/costs': () =>
        json({ ...COSTED_POSTED, costingStatus: 'COSTED', costingVersion: 1 }),
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    const card = within(await screen.findByRole('region', { name: discountsText.title }));
    // Folded: how many discounts and what they take off.
    expect(card.getByText('-2,400₮')).toBeInTheDocument();
    expect(card.queryByRole('table')).toBeNull();
    await unfold(user, discountsText.title);
    await unfold(user, form.linesTitle);
    // The free rice is listed with the discounts, not among the lines bought.
    const free = within(card.getByRole('region', { name: discountsText.freeList }));
    expect(free.getByRole('cell', { name: 'Будаа' })).toBeInTheDocument();
    const lines = within(screen.getByRole('region', { name: form.linesTitle }));
    expect(lines.queryByRole('cell', { name: 'Будаа' })).toBeNull();
    // No free goods are added once posted, and the whole note has its discount already.
    await user.click(card.getByRole('button', { name: discountsText.add }));
    expect(await screen.findByRole('menuitem', { name: discountsText.kinds.NOTE })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.queryByRole('menuitem', { name: discountsText.kinds.FREE })).toBeNull();
    await user.keyboard('{Escape}');

    // 5% becomes 2,500₮: nothing is saved until the costs are.
    await user.click(
      card.getByRole('button', { name: `${mn.inventory.remove}: ${discountsText.kinds.NOTE}` }),
    );
    await user.click(card.getByRole('button', { name: discountsText.add }));
    await user.click(await screen.findByRole('menuitem', { name: discountsText.kinds.NOTE }));
    await user.type(card.getByLabelText(discountsText.value), '2500');
    await user.selectOptions(card.getByLabelText(discountsText.valueKind), '₮');
    await user.click(card.getByRole('button', { name: mn.common.save }));
    expect(await card.findByText('2,500₮')).toBeInTheDocument();
    expect(calls(fetchMock, 'PUT', '/api/v1/receipts/5/discounts')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: mn.inventory.receipt.check.confirm }));
    await waitFor(() =>
      expect(calls(fetchMock, 'PUT', '/api/v1/receipts/5/costs')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/receipts/5/costs')[0])).toEqual({
      costingVersion: 0,
      discounts: [{ kind: 'NOTE', pct: null, amount: '2500', lineIds: [], onGross: false }],
      lines: [
        { lineId: 1, unitPrice: '24000' },
        { lineId: 2, freeGoods: true },
      ],
    });
  });

  it('keeps what was typed when someone else costed it meanwhile', async () => {
    const fetchMock = signedIn(ACCOUNTANT_ME, {
      'GET /api/v1/warehouses': () => list([WH1]),
      'GET /api/v1/receipts/5': () => json({ ...COSTED_POSTED, discounts: [NOTE_5] }),
      'GET /api/v1/receipts': () => list([summary(5)]),
      'PUT /api/v1/receipts/5/costs': () => problem('CONFLICT', 409),
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    await unfold(user, form.linesTitle);
    const amount = await screen.findByRole('textbox', { name: `${form.amount}: ${COLA_UNIT}` });
    await user.type(amount, '48000');
    await user.click(
      screen.getByRole('switch', { name: `${mn.inventory.costing.freeGoods}: ${RICE_UNIT}` }),
    );
    // The discounts are not touched: they are not sent.
    await user.click(screen.getByRole('button', { name: mn.inventory.receipt.check.confirm }));
    expect(await screen.findByText(mn.errors.CONFLICT)).toBeInTheDocument();
    expect(amount).toHaveValue('48000');
    expect(
      Object.keys((await bodyOf(calls(fetchMock, 'PUT', '/api/v1/receipts/5/costs')[0])) as object),
    ).toEqual(['costingVersion', 'lines']);
  });

  it('says in words that a product has no receipt before this one', async () => {
    const fetchMock = signedIn(ACCOUNTANT_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () =>
        json({ ...COSTED_POSTED, createdByName: 'Нярав Дорж', lines: [RICE_LINE] }),
      'GET /api/v1/receipts/5/costing': () =>
        json({
          receiptId: 5,
          lines: [{ lineId: RICE_LINE.id, previousUnitPrice: null, previousDate: null }],
        }),
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    await screen.findByRole('heading', { name: POSTED.number ?? '' });
    await unfold(user, form.linesTitle);
    expect(await screen.findByText(mn.inventory.receipt.check.noHistory)).toBeInTheDocument();
    // The header names who made the receipt.
    await unfold(user, form.header);
    expect(screen.getByText('Нярав Дорж')).toBeInTheDocument();
  });

  it('checks each price against the previous receipt; no note total is typed (ADR-0347)', async () => {
    const check = mn.inventory.receipt.check;
    const fetchMock = signedIn(ACCOUNTANT_ME, {
      'GET /api/v1/warehouses': () => list([WH1]),
      'GET /api/v1/receipts/5': () =>
        json({
          ...COSTED_POSTED,
          noteTotalAmount: '50000',
          lines: [
            {
              ...BOX_LINE,
              enteredQty: '2',
              qtyBase: '48',
              docUnitPrice: '26400',
              docAmount: '52800',
            },
            // Ordered but did not arrive: no price is asked for it.
            { ...RICE_LINE, enteredQty: '0', qtyBase: '0', expectedQty: '5' },
          ],
        }),
      'GET /api/v1/receipts/5/costing': () =>
        json({
          receiptId: 5,
          number: 'GR-2026-000005',
          status: 'POSTED',
          costingStatus: 'PENDING',
          costingVersion: 0,
          recostUntil: null,
          costedAt: null,
          vatRatePct: '0',
          discounts: [],
          total: null,
          docTotal: null,
          noteTotalQty: '48',
          noteTotalAmount: '50000',
          hasNotePhoto: false,
          lines: [
            {
              lineId: BOX_LINE.id,
              productId: BOX_LINE.productId,
              productName: BOX_LINE.productName,
              unitName: BOX_LINE.unitName,
              enteredQty: '2',
              qtyBase: '48',
              provisionalUnitCost: '1000',
              amount: null,
              docAmount: '52800',
              discountAmount: null,
              unitCost: null,
              freeGoods: false,
              docUnitPrice: '26400',
              previousUnitPrice: '24000.00',
              previousBasePrice: '1000.00',
              previousDate: '2026-10-01',
              previousSupplierName: SUPPLIER.name,
            },
          ],
        }),
      'GET /api/v1/receipts': () => list([summary(5)]),
      'PUT /api/v1/receipts/5/costs': () =>
        json({ ...COSTED_POSTED, costingStatus: 'COSTED', costingVersion: 1 }),
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    // 26,400 against 24,000 before: +10%, one line changed; the rice that did not arrive is left out.
    // The changed price is said before the lines are unfolded.
    expect(await screen.findByText(check.differing.replace('{{count}}', '1'))).toBeInTheDocument();
    expect(screen.queryByText('+10.0%')).toBeNull();
    await unfold(user, form.linesTitle);
    expect(await screen.findByText('+10.0%')).toBeInTheDocument();
    expect(screen.getByText(check.notArrived.replace('{{count}}', '1'))).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: `${form.unitPrice}: ${RICE_UNIT}` })).toBeNull();
    // No note total is typed or compared (ADR-0347): the payable is the lines' 52,800.
    expect(screen.queryByRole('textbox', { name: check.noteAmountFor })).toBeNull();
    expect(screen.queryByText(check.amountMatch)).toBeNull();
    // A 3% discount on the whole note shows its tugriks at once, and the payable counts it.
    const card = within(screen.getByRole('region', { name: discountsText.title }));
    await user.click(card.getByRole('button', { name: discountsText.add }));
    await user.click(await screen.findByRole('menuitem', { name: discountsText.kinds.NOTE }));
    await user.type(card.getByLabelText(discountsText.value), '3{Enter}');
    const noteRow = within(
      await card.findByRole('row', { name: new RegExp(discountsText.kinds.NOTE) }),
    );
    expect(noteRow.getByText('-1,584₮')).toBeInTheDocument();
    expect(screen.getByText('51,216')).toBeInTheDocument();
    await user.click(card.getByRole('button', { name: new RegExp(discountsText.kinds.NOTE) }));
    await user.click(screen.getByRole('button', { name: check.confirm }));
    await waitFor(() =>
      expect(calls(fetchMock, 'PUT', '/api/v1/receipts/5/costs')).toHaveLength(1),
    );
    expect(await bodyOf(calls(fetchMock, 'PUT', '/api/v1/receipts/5/costs')[0])).toEqual({
      costingVersion: 0,
      lines: [{ lineId: BOX_LINE.id, unitPrice: '26400' }],
    });
  }, 15_000);

  it('shows the sale price in Bto and its difference under the unit price', async () => {
    const fetchMock = signedIn(ACCOUNTANT_ME, {
      ...editorRoutes,
      'GET /api/v1/product-prices/current': () =>
        json([
          {
            productId: BOX_LINE.productId,
            warehousePrice: '1500',
            profileId: 1,
            profileName: 'Үндсэн',
            wholeUomId: null,
          },
        ] satisfies Schemas['CurrentTerms'][]),
      'GET /api/v1/receipts/5': () =>
        json({
          ...COSTED_POSTED,
          lines: [
            // 24 pieces to the box at 1,500: the box sells for 36,000.
            { ...BOX_LINE, enteredQty: '2', qtyBase: '48', docUnitPrice: null, docAmount: '60000' },
            // No sale price is set for it: nothing under its price.
            RICE_LINE,
          ],
        }),
    });
    renderApp('/inventory/receipts/5', fetchMock);
    const user = userEvent.setup();
    await screen.findByRole('heading', { name: POSTED.number ?? '' });
    await unfold(user, form.linesTitle);
    const sale = await screen.findByText(form.systemPrice.replace('{{price}}', '36,000'));
    expect(within(sale.closest('td') as HTMLElement).getByText('+20.0%')).toBeInTheDocument();
    expect(screen.getAllByTitle(form.systemPriceTitle)).toHaveLength(1);
    // A price typed above the sale price turns the difference around at once.
    const field = screen.getByRole('textbox', {
      name: new RegExp(`^${form.unitPrice}: .*${BOX_LINE.productName}`),
    });
    await user.type(field, '72000');
    expect(within(sale.closest('td') as HTMLElement).getByText('-50.0%')).toBeInTheDocument();
  });

  it('never shows costs to the warehouse', async () => {
    const fetchMock = signedIn(WAREHOUSE_ME, {
      ...editorRoutes,
      'GET /api/v1/receipts/5': () => json(POSTED),
    });
    renderApp('/inventory/receipts/5', fetchMock);
    expect(await screen.findByRole('heading', { name: POSTED.number ?? '' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: form.unitPrice })).toBeNull();
    expect(screen.queryByRole('button', { name: form.saveCosts })).toBeNull();
    expect(screen.queryByRole('button', { name: mn.inventory.receipt.check.confirm })).toBeNull();
    expect(screen.queryByRole('region', { name: discountsText.title })).toBeNull();
    expect(calls(fetchMock, 'GET', '/api/v1/receipts/5/costing')).toHaveLength(0);
  });
  it('lists the deleted documents in «Архив» and deletes one for good (ADR-0362)', async () => {
    const archive = mn.inventory.archive;
    const seen: Request[] = [];
    let rows = [
      {
        id: 3,
        kind: 'GOODS_RECEIPT',
        docId: 5,
        number: 'R-20261212-0005',
        docDate: '2026-12-12',
        party: 'Туршилтын нийлүүлэгч',
        amount: '23400.00',
        reason: 'Давхар орсон',
        lines: 8,
        archivedBy: 'Нярав Дорж',
        archivedAt: '2026-12-15T07:00:00.000Z',
      },
    ];
    renderApp(
      '/inventory/archive',
      signedIn(ADMIN_ME, {
        'GET /api/v1/archive': () => json(rows),
        'DELETE /api/v1/archive/3': (request) => {
          seen.push(request.clone());
          rows = [];
          return new Response(null, { status: 204 });
        },
      }),
    );
    expect(await screen.findByText('R-20261212-0005')).toBeInTheDocument();
    expect(screen.getByText(archive.kinds.GOODS_RECEIPT)).toBeInTheDocument();
    expect(screen.getByText('Давхар орсон')).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(
      screen.getByRole('button', {
        name: archive.remove.replace('{{number}}', 'R-20261212-0005'),
      }),
    );
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: archive.confirm }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(await screen.findByText(archive.empty)).toBeInTheDocument();
  });
});
