import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { businessDate } from '@tugeel/shared/time';
import { describe, expect, it } from 'vitest';
import { choose } from '@/test/choose';
import { ADMIN_ME, findSidebar, json, renderApp, signedIn, WORKER_ME } from '@/test/render-app';

type Schemas = components['schemas'];
const STAMP = '2026-10-13T02:00:00.000Z';
const TODAY = businessDate();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const list = <T,>(data: T[], nextCursor: string | null = null) => json({ data, nextCursor });

const UOMS: Schemas['Uom'][] = [
  { id: 1, code: 'PCS', name: 'ш', fractional: false, measureUnit: null },
  { id: 3, code: 'BOX', name: 'хайрцаг', fractional: false, measureUnit: null },
];
const CATEGORIES: Schemas['Category'][] = [
  {
    id: 12,
    parentId: null,
    name: 'Ундаа',
    defaultClassificationCode: null,
    skuFrom: null,
    skuTo: null,
    productCount: 1,
    childCount: 0,
    imageUrl: null,
    iconKey: null,
  },
];
const MASTERS = {
  'GET /api/v1/uoms': () => list(UOMS),
  'GET /api/v1/categories': () => list(CATEGORIES),
  'GET /api/v1/segments': () => list([]),
  'GET /api/v1/sales-boards': () => json([]),
  'GET /api/v1/pos/tills': () => json([]),
};

const unit = (
  id: number,
  uomId: number,
  factorToBase: string,
  isBase: boolean,
): Schemas['ProductUnit'] => ({
  id,
  uomId,
  uomName: UOMS.find((uom) => uom.id === uomId)?.name ?? '',
  uomCode: UOMS.find((uom) => uom.id === uomId)?.code ?? null,
  fractional: false,
  factorToBase,
  isBase,
  isDefaultSales: false,
  isDefaultPurchase: false,
  measureUnit: null,
  effectiveMeasureUnit: null,
  supersededBy: null,
  supersededAt: null,
  barcodes: [],
});
const COLA: Schemas['ProductDetail'] = {
  id: 7,
  sku: '10023',
  name: 'Кока кола',
  categoryId: 12,
  vatType: 'VAT_ABLE',
  cityTax: null,
  classificationCode: null,
  taxProductCode: null,
  status: 'ACTIVE',
  saleReadyAt: '2026-10-01T00:00:00.000Z',
  tracksLots: false,
  weightKg: null,
  freightClassId: null,
  createdAt: STAMP,
  updatedAt: STAMP,
  units: [unit(70, 1, '1', true), unit(72, 3, '24', false)],
  images: [],
};
const COLA_ROW: Schemas['ProductListItem'] = {
  id: 7,
  sku: '10023',
  name: 'Кока кола',
  categoryId: 12,
  status: 'ACTIVE',
  saleReadyAt: '2026-10-01T00:00:00.000Z',
  vatType: 'VAT_ABLE',
  cityTax: null,
  baseUnit: { id: 70, uomId: 1, uomName: 'ш' },
  thumbUrl: null,
  weightKg: null,
  freightClassId: null,
  classificationCode: null,
  taxProductCode: null,
  units: [
    { id: 70, uomId: 1, uomName: 'ш', factorToBase: '1', isBase: true, barcodes: [] },
    { id: 72, uomId: 3, uomName: 'хайрцаг', factorToBase: '24', isBase: false, barcodes: [] },
  ],
};

const PRICED_UNITS: Schemas['PricedUnit'][] = [
  { productUnitId: 70, uomId: 1, uomCode: 'PCS', uomName: 'ш', factorToBase: '1', isBase: true },
  {
    productUnitId: 72,
    uomId: 3,
    uomCode: 'BOX',
    uomName: 'хайрцаг',
    factorToBase: '24',
    isBase: false,
  },
];
const DRINK_VALUES: Schemas['PriceProfileValues'] = {
  looseMarkupPct: '15.00',
  retailMarkupPct: '30.00',
  retailBulkMinQty: '24',
  retailBulkMarkupPct: '20.00',
  rounding: 'UP_50',
  retailMarkupAmount: '0.00',
  retailBulkDiscountPct: null,
  retailRounding: null,
  retailBulkRounding: null,
};
const priceProfile = (
  id: number,
  name: string,
  values: Schemas['PriceProfileValues'],
): Schemas['PriceProfile'] => ({
  id,
  name,
  archivedAt: null,
  status: 'ACTIVE',
  createdByName: null,
  current: { ...values, id: id * 10, validFrom: '2026-10-01', validTo: null },
  scheduled: [],
  history: [],
  productsToday: 0,
  createdAt: STAMP,
  updatedAt: STAMP,
});
const DRINKS = priceProfile(4, 'Жишээ: Ундаа', DRINK_VALUES);
const FOOD = priceProfile(5, 'Хүнс', {
  looseMarkupPct: '10.00',
  retailMarkupPct: '20.00',
  retailBulkMinQty: null,
  retailBulkMarkupPct: null,
  rounding: 'WHOLE',
  retailMarkupAmount: '0.00',
  retailBulkDiscountPct: null,
  retailRounding: null,
  retailBulkRounding: null,
});
const PROFILE_ROUTES = { 'GET /api/v1/price-profiles': () => list([DRINKS, FOOD]) };
const DRINKS_SUMMARY = [
  'Задгай +15%',
  'Супермаркет +30%',
  'Супермаркет бөөний (24+) +20%',
  mn.pricing.roundings.UP_50,
].join(' · ');

const terms = (fields: Partial<Schemas['PriceTerms']> = {}): Schemas['PriceTerms'] => ({
  id: 1,
  warehousePrice: '1000',
  profileId: 4,
  profileName: 'Жишээ: Ундаа',
  wholeUomId: 3,
  validFrom: TODAY,
  validTo: null,
  ...fields,
});
/** A warehouse price of 1,000₮ a piece on the drinks profile, the box counted whole. */
const priceView = (
  productId: number,
  fields: Partial<Schemas['ProductPriceView']> = {},
): Schemas['ProductPriceView'] => ({
  productId,
  today: TODAY,
  units: PRICED_UNITS,
  current: terms(),
  profile: { id: 4, name: 'Жишээ: Ундаа', archived: false, values: DRINK_VALUES },
  wholeUnitId: 72,
  problems: [],
  table: [
    {
      productUnitId: 70,
      wholesale: '1150',
      wholesaleBasis: 'LOOSE',
      retail: '1300',
      retailBulk: '1200',
    },
    {
      productUnitId: 72,
      wholesale: '24000',
      wholesaleBasis: 'WAREHOUSE',
      retail: '31200',
      retailBulk: '28800',
    },
  ],
  scheduled: [],
  history: [],
  ...fields,
});
const withoutTerms = (productId: number) =>
  priceView(productId, {
    current: null,
    profile: null,
    wholeUnitId: null,
    problems: ['NO_TERMS'],
    table: [],
  });

const program = (fields: Partial<Schemas['DiscountProgram']>): Schemas['DiscountProgram'] => ({
  id: 1,
  name: 'Хямдрал',
  list: 'WHOLESALE',
  scope: 'ORDER',
  measure: 'AMOUNT',
  effect: 'PERCENT',
  product: null,
  productUnit: null,
  thresholdUnit: null,
  categoryId: null,
  countUomId: null,
  state: 'ACTIVE',
  priority: false,
  targetKind: null,
  targetIds: [],
  excludeTargetIds: [],
  excludeProductIds: [],
  namedProducts: [],
  adjustKind: 'NONE',
  adjustFactor: 1,
  pipelineIds: [],
  tillIds: [],
  validFrom: TODAY,
  validTo: null,
  status: 'ACTIVE',
  steps: [],
  createdByName: null,
  createdAt: STAMP,
  updatedAt: STAMP,
  ...fields,
});
const BOX_UNIT = { id: 72, uomName: 'хайрцаг', factorToBase: '24' };
const BOX_PRICE = program({
  id: 9,
  name: 'Кока бөөний',
  scope: 'PRODUCT',
  measure: 'QTY',
  effect: 'PRICE',
  product: { id: 7, sku: '10023', name: 'Кока кола' },
  productUnit: BOX_UNIT,
  thresholdUnit: BOX_UNIT,
  steps: [
    { threshold: '240', value: '22800' },
    { threshold: '480', value: '22000' },
  ],
});

const calls = (fetchMock: ReturnType<typeof signedIn>, method: string, path: string) =>
  fetchMock.mock.calls
    .map(([request]) => request)
    .filter((request) => request.method === method && new URL(request.url).pathname === path);

describe('pricing menu', () => {
  it('shows discounts and the calculator to every user', async () => {
    renderApp('/system/status', signedIn(WORKER_ME));
    const nav = await findSidebar();
    expect(within(nav).getByRole('link', { name: mn.nav.discounts })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: mn.nav.priceQuote })).toBeInTheDocument();
  });
});

describe('product prices card', () => {
  it('shows the warehouse price, the profile and each unit, and sets new terms', async () => {
    const fetchMock = signedIn(ADMIN_ME, {
      ...MASTERS,
      ...PROFILE_ROUTES,
      'GET /api/v1/products/7': () => json(COLA),
      'GET /api/v1/product-prices': () =>
        json(
          priceView(7, {
            scheduled: [terms({ id: 2, warehousePrice: '1100', validFrom: '2026-11-01' })],
          }),
        ),
      'POST /api/v1/product-prices': () =>
        json(priceView(7, { current: terms({ id: 3, warehousePrice: '1100' }) })),
    });
    renderApp('/catalog/products/7', fetchMock);
    const user = userEvent.setup();
    // The price shows in the key-figure strip and in the card (2026-10-31).
    expect((await screen.findAllByText('1,000₮ / ш')).length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: 'Жишээ: Ундаа' })).toHaveAttribute(
      'href',
      '/pricing/profiles/4',
    );
    expect(screen.getByText(DRINKS_SUMMARY)).toBeInTheDocument();
    for (const text of ['1,150₮', '1,300₮', '1,200₮', '24,000₮', '31,200₮', '28,800₮']) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
    expect(screen.getByText(mn.pricing.card.bases.LOOSE)).toBeInTheDocument();
    expect(screen.getByText('2026-11-01-с 1,100₮ · Жишээ: Ундаа')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: mn.pricing.card.set }));
    const dialog = within(await screen.findByRole('dialog'));
    const price = await dialog.findByLabelText(mn.pricing.dialog.warehousePrice);
    expect(price).toHaveValue('1000');
    expect(dialog.getByLabelText(mn.pricing.dialog.profile)).toHaveValue('4');
    expect(dialog.getByLabelText(mn.pricing.dialog.wholeUnit)).toHaveValue('3');
    // The same terms from today change nothing.
    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    expect(dialog.getByText(mn.pricing.dialog.noChanges)).toBeInTheDocument();

    // 1,100₮ a piece: the box 26,400₮, loose 1,265₮ up to 1,300₮, supermarket 1,450₮ (bulk 1,350₮).
    await user.clear(price);
    await user.type(price, '1100');
    const preview = within(dialog.getByRole('region', { name: mn.pricing.dialog.preview }));
    for (const text of ['1,300₮', '1,450₮', '1,350₮', '26,400₮', '34,800₮', '32,400₮']) {
      expect(preview.getByText(text)).toBeInTheDocument();
    }
    // A profile without a bulk price has no bulk column.
    await user.selectOptions(dialog.getByLabelText(mn.pricing.dialog.profile), 'Хүнс');
    expect(preview.getByText('1,210₮')).toBeInTheDocument();
    expect(preview.queryByText(mn.pricing.card.columns.retailBulk)).toBeNull();
    await user.selectOptions(dialog.getByLabelText(mn.pricing.dialog.profile), 'Жишээ: Ундаа');

    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [posted] = calls(fetchMock, 'POST', '/api/v1/product-prices');
    expect(await posted?.clone().json()).toEqual({
      productId: 7,
      validFrom: TODAY,
      warehousePrice: '1100',
      profileId: 4,
      wholeUomId: 3,
    });
    expect(posted?.headers.get('Idempotency-Key')).toMatch(UUID);
    expect(await screen.findByRole('status')).toHaveTextContent(mn.pricing.dialog.saved);
    expect((await screen.findAllByText('1,100₮ / ш')).length).toBeGreaterThan(0);
  });

  it('prices a product without packs at the warehouse price, without a whole unit', async () => {
    const piecesOnly = { ...COLA, units: [unit(70, 1, '1', true)] };
    const pieces = PRICED_UNITS.filter((priced) => priced.isBase);
    const fetchMock = signedIn(ADMIN_ME, {
      ...MASTERS,
      ...PROFILE_ROUTES,
      'GET /api/v1/products/7': () => json(piecesOnly),
      'GET /api/v1/product-prices': () => json({ ...withoutTerms(7), units: pieces }),
      'POST /api/v1/product-prices': () => json(priceView(7, { units: pieces, wholeUnitId: null })),
    });
    renderApp('/catalog/products/7', fetchMock);
    const user = userEvent.setup();
    expect(await screen.findByText(mn.pricing.card.problems.NO_TERMS)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: mn.pricing.card.set }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText(mn.pricing.dialog.noPacks)).toBeInTheDocument();
    expect(dialog.queryByLabelText(mn.pricing.dialog.wholeUnit)).toBeNull();
    await user.type(dialog.getByLabelText(mn.pricing.dialog.warehousePrice), '500');
    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    expect(dialog.getByRole('alert')).toHaveTextContent(mn.pricing.dialog.profileRequired);
    await user.selectOptions(dialog.getByLabelText(mn.pricing.dialog.profile), 'Хүнс');
    await user.click(dialog.getByRole('button', { name: mn.common.save }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [posted] = calls(fetchMock, 'POST', '/api/v1/product-prices');
    expect(await posted?.clone().json()).toEqual({
      productId: 7,
      validFrom: TODAY,
      warehousePrice: '500',
      profileId: 5,
      wholeUomId: null,
    });
  });

  it('lets only the price clerk change the terms and says what is wrong with them', async () => {
    renderApp(
      '/catalog/products/7',
      signedIn(WORKER_ME, {
        ...MASTERS,
        'GET /api/v1/products/7': () => json(COLA),
        'GET /api/v1/product-prices': () =>
          json(priceView(7, { wholeUnitId: null, problems: ['GONE'] })),
      }),
    );
    expect(await screen.findByText(mn.pricing.card.problems.GONE)).toBeInTheDocument();
    expect(screen.getAllByText('1,000₮ / ш').length).toBeGreaterThan(0);
    expect(screen.queryByText(mn.pricing.card.noPacks)).toBeNull();
    expect(screen.queryByRole('button', { name: mn.pricing.card.set })).toBeNull();
  });
});

describe('discount programs', () => {
  it('lists every plan with who made it and when, and its row actions', async () => {
    const fetchMock = signedIn(ADMIN_ME, {
      ...MASTERS,
      'GET /api/v1/discount-programs': () =>
        list([
          { ...BOX_PRICE, priority: true, createdByName: 'Болд Бат' },
          program({
            id: 2,
            name: 'Ундааны хямдрал',
            scope: 'CATEGORY',
            measure: 'QTY',
            categoryId: 12,
            countUomId: 3,
            status: 'SCHEDULED',
            steps: [{ threshold: '50', value: '2' }],
          }),
          program({
            id: 3,
            name: 'Их захиалга',
            effect: 'AMOUNT',
            steps: [{ threshold: '1000000', value: '20000' }],
          }),
          program({
            id: 4,
            name: 'Нийлүүлэгчийн',
            scope: 'PRODUCT',
            measure: 'QTY',
            targetKind: 'SUPPLIER',
            targetIds: [5, 6],
            steps: [{ threshold: '0', value: '10' }],
          }),
          program({
            id: 5,
            name: 'Нэгийг авбал нэг',
            scope: 'PRODUCT',
            measure: 'QTY',
            effect: 'BONUS',
            targetKind: 'SEGMENT',
            targetIds: [8],
            status: 'DRAFT',
            steps: [{ threshold: '1', value: '1' }],
          }),
        ]),
    });
    renderApp('/pricing/discounts', fetchMock);
    const table = await screen.findByRole('table');
    expect(await within(table).findByText('10 хайрцаг+ → 22,800₮')).toBeInTheDocument();
    for (const text of [
      'Кока кола (хайрцаг)',
      '20 хайрцаг+ → 22,000₮',
      '«Ундаа» ангилал',
      '50 хайрцаг+ → 2%',
      'Захиалгын нийт дүн',
      '1,000,000₮+ → −20,000₮',
      'Нийлүүлэгч (2)',
      'Үргэлж → 10%',
      'Сегмент (1)',
      '1+1',
      'Болд Бат',
    ]) {
      expect(within(table).getByText(text)).toBeInTheDocument();
    }
    expect(within(table).getByText(mn.pricing.programs.status.DRAFT)).toBeInTheDocument();
    const row = within(within(table).getByText('Ундааны хямдрал').closest('tr') as HTMLElement);
    expect(row.getByRole('button', { name: mn.common.edit })).toBeInTheDocument();
    expect(row.getByRole('button', { name: mn.pricing.programs.archive })).toBeInTheDocument();
    expect(row.getByRole('button', { name: mn.pricing.programs.delete })).toBeInTheDocument();
    // Every plan but the archived ones, unless a filter says otherwise.
    const [request] = calls(fetchMock, 'GET', '/api/v1/discount-programs');
    expect(new URL(request?.url ?? '').searchParams.get('status')).toBeNull();
  });

  it('filters from the side panel', async () => {
    const fetchMock = signedIn(ADMIN_ME, {
      ...MASTERS,
      'GET /api/v1/discount-programs': () => list([]),
    });
    renderApp('/pricing/discounts', fetchMock);
    const user = userEvent.setup();
    const panel = within(
      await screen.findByRole('complementary', { name: mn.pricing.programs.panel.label }),
    );
    await user.click(panel.getByRole('button', { name: mn.pricing.programs.status.ARCHIVED }));
    await user.click(panel.getByRole('button', { name: mn.pricing.programs.applyTypes.SUPPLIER }));
    await user.click(panel.getByRole('button', { name: mn.pricing.programs.fields.priority }));
    await user.click(panel.getByRole('button', { name: mn.pricing.programs.priorities.ONLY }));
    await waitFor(() => {
      const last = calls(fetchMock, 'GET', '/api/v1/discount-programs').at(-1);
      const query = new URL(last?.url ?? '').searchParams;
      expect(query.get('status')).toBe('ARCHIVED');
      expect(query.get('applyType')).toBe('SUPPLIER');
      expect(query.get('priority')).toBe('ONLY');
    });
  });

  it('shows the markdowns of the expiry register on their own tab, read only (ADR-0358)', async () => {
    const markdown: Schemas['ExpiryMarkdownListRowDto'] = {
      id: 41,
      itemId: 17,
      revision: 1,
      barcode: 'BTOEXP-41',
      expiryDate: '2026-12-30',
      product: { id: 7, sku: '10023', name: 'Кока кола' },
      warehouseId: 2,
      warehouseName: 'Төв агуулах',
      channel: 'RETAIL',
      contextId: 456,
      contextName: 'Касс 1',
      priceMode: 'FIXED',
      unitPrice: '840',
      buyQty: null,
      freeQty: null,
      qtyBudget: '61',
      qtySold: '30',
      qtyAvailable: '31',
      state: 'ACTIVE',
      startsAt: STAMP,
      stoppedAt: null,
      lossAmount: '4800.00',
      lossBasis: 'PRICE',
      lossUnitPrice: null,
      discountPercent: null,
      chargeEmployees: true,
      liableUsers: [{ id: 3, fullName: 'Болд Бат' }],
    };
    const fetchMock = signedIn(ADMIN_ME, {
      ...MASTERS,
      'GET /api/v1/discount-programs': () => list([BOX_PRICE]),
      'GET /api/v1/expiry/markdowns': () => list([markdown]),
    });
    renderApp('/pricing/discounts', fetchMock);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: mn.expiry.markdowns.tabs.expiry }));
    const table = await screen.findByRole('table');
    expect(await within(table).findByText('Кока кола')).toBeInTheDocument();
    for (const text of ['840₮', '30 / 61', '31', '4,800₮', 'Болд Бат']) {
      expect(within(table).getByText(text)).toBeInTheDocument();
    }
    expect(within(table).getByText(mn.expiry.markdowns.states.ACTIVE)).toBeInTheDocument();
    // The record is where an approval changes; the tab has no new-program button.
    expect(within(table).getByRole('link', { name: 'Кока кола' })).toHaveAttribute(
      'href',
      '/inventory/expiry?item=17',
    );
    expect(screen.queryByRole('link', { name: mn.pricing.programs.new })).toBeNull();
    const panel = within(
      await screen.findByRole('complementary', { name: mn.expiry.markdowns.panel.label }),
    );
    await user.click(panel.getByRole('button', { name: mn.expiry.markdowns.states.SOLD_OUT }));
    await waitFor(() => {
      const last = calls(fetchMock, 'GET', '/api/v1/expiry/markdowns').at(-1);
      expect(new URL(last?.url ?? '').searchParams.get('state')).toBe('SOLD_OUT');
    });
  });

  it('asks before archiving and deleting, and sends them', async () => {
    const fetchMock = signedIn(ADMIN_ME, {
      ...MASTERS,
      'GET /api/v1/discount-programs': () => list([BOX_PRICE]),
      'POST /api/v1/discount-programs/9/archive': () => json({ ...BOX_PRICE, status: 'ARCHIVED' }),
      'DELETE /api/v1/discount-programs/9': () => new Response(null, { status: 204 }),
    });
    renderApp('/pricing/discounts', fetchMock);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: mn.pricing.programs.archive }));
    const asked = within(await screen.findByRole('dialog'));
    await user.click(asked.getByRole('button', { name: mn.pricing.programs.archive }));
    await waitFor(() =>
      expect(calls(fetchMock, 'POST', '/api/v1/discount-programs/9/archive')).toHaveLength(1),
    );
    await user.click(await screen.findByRole('button', { name: mn.pricing.programs.delete }));
    const deleting = within(await screen.findByRole('dialog'));
    await user.click(deleting.getByRole('button', { name: mn.pricing.programs.delete }));
    await waitFor(() =>
      expect(calls(fetchMock, 'DELETE', '/api/v1/discount-programs/9')).toHaveLength(1),
    );
  });

  it('keeps an unsaved discount draft on a cancelled exit and discards only when confirmed', async () => {
    const fetchMock = signedIn(ADMIN_ME, {
      ...MASTERS,
      'GET /api/v1/discount-programs': () => list([]),
    });
    const { router } = renderApp('/pricing/discounts/new', fetchMock);
    const user = userEvent.setup();
    const name = await screen.findByLabelText(mn.pricing.programs.fields.name);
    await user.type(name, 'Хадгалаагүй хөнгөлөлт');
    await user.click(screen.getByRole('button', { name: mn.common.cancel }));
    const asked = within(
      await screen.findByRole('dialog', { name: mn.pricing.settings.unsavedTitle }),
    );
    await user.click(asked.getByRole('button', { name: mn.common.cancel }));
    expect(router.state.location.pathname).toBe('/pricing/discounts/new');
    expect(screen.getByLabelText(mn.pricing.programs.fields.name)).toHaveValue(
      'Хадгалаагүй хөнгөлөлт',
    );
    await user.click(screen.getByRole('button', { name: mn.common.cancel }));
    const again = within(
      await screen.findByRole('dialog', { name: mn.pricing.settings.unsavedTitle }),
    );
    await user.click(again.getByRole('button', { name: mn.common.discard.confirm }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/pricing/discounts'));
    expect(calls(fetchMock, 'POST', '/api/v1/discount-programs')).toHaveLength(0);
  });

  it('creates a product program: thresholds typed in boxes, sent in pieces', async () => {
    const fetchMock = signedIn(ADMIN_ME, {
      ...MASTERS,
      'GET /api/v1/products': () => list([COLA_ROW]),
      'GET /api/v1/products/7': () => json(COLA),
      'POST /api/v1/discount-programs': () => json(BOX_PRICE, 201),
      'GET /api/v1/discount-programs/9': () => json(BOX_PRICE),
    });
    const { router } = renderApp('/pricing/discounts/new', fetchMock);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: mn.common.save }));
    // The rule's message sits above the buttons and its field takes the focus.
    expect(screen.getByRole('alert')).toHaveTextContent(mn.pricing.programs.issues.NAME_REQUIRED);
    expect(screen.getByLabelText(mn.pricing.programs.fields.name)).toHaveFocus();

    await user.type(screen.getByLabelText(mn.pricing.programs.fields.name), 'Кока бөөний');
    await user.click(screen.getByRole('button', { name: mn.common.save }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      mn.pricing.programs.issues.PRODUCT_REQUIRED,
    );
    const search = screen.getByRole('searchbox', { name: mn.pricing.programs.fields.product });
    expect(search).toHaveFocus();
    await user.type(search, 'кока');
    await user.click(
      await screen.findByRole('button', { name: `${mn.pricing.programs.pickProduct}: Кока кола` }),
    );
    const productUnit = await screen.findByLabelText(mn.pricing.programs.fields.productUnit);
    await user.selectOptions(
      productUnit,
      await within(productUnit).findByRole('option', { name: '1 хайрцаг = 24 ш' }),
    );
    const thresholdUnit = screen.getByLabelText(mn.pricing.programs.fields.thresholdUnit);
    await user.selectOptions(
      thresholdUnit,
      within(thresholdUnit).getByRole('option', { name: '1 хайрцаг = 24 ш' }),
    );
    await user.selectOptions(screen.getByLabelText(mn.pricing.programs.fields.effect), 'PRICE');
    await user.click(
      screen.getByRole('button', { name: new RegExp(mn.pricing.programs.steps.CONDITIONS) }),
    );
    await user.click(screen.getByLabelText(mn.pricing.programs.fields.conditioned));
    await user.type(screen.getByLabelText('Хэд (хайрцаг)'), '10');
    await user.type(screen.getByLabelText(mn.pricing.programs.stepHeads.PRICE), '22800');
    await user.click(screen.getByRole('button', { name: mn.common.save }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/pricing/discounts/9'));
    const [posted] = calls(fetchMock, 'POST', '/api/v1/discount-programs');
    expect(await posted?.clone().json()).toEqual({
      name: 'Кока бөөний',
      list: 'WHOLESALE',
      state: 'ACTIVE',
      priority: false,
      scope: 'PRODUCT',
      measure: 'QTY',
      effect: 'PRICE',
      productId: 7,
      productUnitId: 72,
      thresholdUnitId: 72,
      categoryId: null,
      countUomId: null,
      targetKind: null,
      targetIds: [],
      excludeTargetIds: [],
      excludeProductIds: [],
      adjustKind: 'NONE',
      adjustFactor: 1,
      pipelineIds: [],
      tillIds: [],
      validFrom: TODAY,
      validTo: null,
      steps: [{ threshold: '240', value: '22800' }],
    });
    expect(posted?.headers.get('Idempotency-Key')).toMatch(UUID);
  });

  it('creates 1+1 on a category with an exclusion, on both channels', async () => {
    const created = program({ id: 11, name: '1+1' });
    const fetchMock = signedIn(ADMIN_ME, {
      ...MASTERS,
      'POST /api/v1/discount-programs': () => json(created, 201),
      'GET /api/v1/discount-programs/11': () => json(created),
    });
    const { router } = renderApp('/pricing/discounts/new', fetchMock);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText(mn.pricing.programs.fields.name), '1+1');
    await user.selectOptions(screen.getByLabelText(mn.pricing.programs.fields.apply), 'CATEGORY');
    await choose(user, screen.getByLabelText(mn.pricing.programs.fields.targets.CATEGORY), /Ундаа/);
    await user.selectOptions(screen.getByLabelText(mn.pricing.programs.fields.effect), 'BONUS');
    // A rounding has no unit price to work on here.
    expect(screen.queryByLabelText(mn.pricing.programs.fields.adjust)).toBeNull();
    await user.click(screen.getByRole('button', { name: mn.pricing.programs.steps.next }));
    await user.click(screen.getByLabelText(mn.pricing.programs.fields.retail));
    await user.click(screen.getByRole('button', { name: mn.common.save }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/pricing/discounts/11'));
    const [posted] = calls(fetchMock, 'POST', '/api/v1/discount-programs');
    expect(await posted?.clone().json()).toMatchObject({
      list: 'ALL',
      scope: 'PRODUCT',
      measure: 'QTY',
      effect: 'BONUS',
      productId: null,
      targetKind: 'CATEGORY',
      targetIds: [12],
      steps: [{ threshold: '1', value: '1' }],
    });
  });

  it('rounds a percentage and keeps one value without conditions', async () => {
    const created = program({ id: 12, name: 'Тоймтой' });
    const fetchMock = signedIn(ADMIN_ME, {
      ...MASTERS,
      'GET /api/v1/products': () => list([COLA_ROW]),
      'POST /api/v1/discount-programs': () => json(created, 201),
      'GET /api/v1/discount-programs/12': () => json(created),
      'GET /api/v1/products/7': () => json(COLA),
    });
    const { router } = renderApp('/pricing/discounts/new', fetchMock);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText(mn.pricing.programs.fields.name), 'Тоймтой');
    await user.type(
      screen.getByRole('searchbox', { name: mn.pricing.programs.fields.product }),
      'кока',
    );
    await user.click(
      await screen.findByRole('button', { name: `${mn.pricing.programs.pickProduct}: Кока кола` }),
    );
    await user.type(screen.getByLabelText(mn.pricing.programs.stepHeads.PERCENT), '7');
    await user.selectOptions(screen.getByLabelText(mn.pricing.programs.fields.adjust), 'ENDS_9');
    await user.selectOptions(screen.getByLabelText(mn.pricing.programs.fields.adjustFactor), '100');
    await user.click(screen.getByLabelText(mn.pricing.programs.fields.priority));
    await user.click(screen.getByRole('button', { name: mn.common.save }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/pricing/discounts/12'));
    const [posted] = calls(fetchMock, 'POST', '/api/v1/discount-programs');
    expect(await posted?.clone().json()).toMatchObject({
      scope: 'PRODUCT',
      productId: 7,
      priority: true,
      adjustKind: 'ENDS_9',
      adjustFactor: 100,
      steps: [{ threshold: '0', value: '7' }],
    });
  });

  it('opens a running plan for editing with what it was', async () => {
    const running = program({
      id: 13,
      name: 'Нийлүүлэгчийн',
      scope: 'PRODUCT',
      measure: 'QTY',
      targetKind: 'SUPPLIER',
      targetIds: [5],
      excludeProductIds: [7],
      namedProducts: [{ id: 7, sku: '10023', name: 'Кока кола' }],
      steps: [{ threshold: '0', value: '10' }],
      adjustKind: 'ROUND',
      adjustFactor: 50,
    });
    const fetchMock = signedIn(ADMIN_ME, {
      ...MASTERS,
      'GET /api/v1/discount-programs/13': () => json(running),
      'GET /api/v1/suppliers': () => list([{ id: 5, code: 'S1', name: 'Нийлүүлэгч А' }]),
    });
    renderApp('/pricing/discounts/13/edit', fetchMock);
    expect(await screen.findByLabelText(mn.pricing.programs.fields.name)).toHaveValue(
      'Нийлүүлэгчийн',
    );
    expect(screen.getByLabelText(mn.pricing.programs.fields.apply)).toHaveValue('SUPPLIER');
    expect(screen.getByText('10023 Кока кола')).toBeInTheDocument();
    expect(screen.getByLabelText(mn.pricing.programs.stepHeads.PERCENT)).toHaveValue('10');
    expect(screen.getByLabelText(mn.pricing.programs.fields.adjust)).toHaveValue('ROUND');
    expect(screen.getByLabelText(mn.pricing.programs.fields.adjustFactor)).toHaveValue('50');
  });
});

describe('price calculator', () => {
  it('prices a test cart in whole packs and loose pieces and explains every discount', async () => {
    const applied = (
      programId: number,
      name: string,
      fields: Partial<Schemas['AppliedDiscount']>,
    ): Schemas['AppliedDiscount'] => ({
      programId,
      name,
      scope: 'CATEGORY',
      effect: 'PERCENT',
      threshold: '1',
      value: '2',
      amount: null,
      ...fields,
    });
    const fetchMock = signedIn(WORKER_ME, {
      ...MASTERS,
      'GET /api/v1/products': () => list([COLA_ROW]),
      'GET /api/v1/products/7': () => json(COLA),
      'POST /api/v1/pricing/quote': () =>
        json({
          list: 'WHOLESALE',
          date: TODAY,
          lines: [
            {
              productId: 7,
              productUnitId: 70,
              qty: '25',
              qtyBase: '25',
              priced: true,
              problem: null,
              parts: [
                {
                  productUnitId: 72,
                  uomName: 'хайрцаг',
                  factorSnapshot: '24',
                  qty: '1',
                  qtyBase: '24',
                  basis: 'WAREHOUSE',
                  listPrice: '24000',
                  unitPrice: '22800',
                  subtotal: '22800',
                  discountAmount: '456',
                  total: '22344',
                  applied: [
                    applied(1, 'Бөөний', {
                      scope: 'PRODUCT',
                      effect: 'PRICE',
                      threshold: '24',
                      value: '22800',
                    }),
                    applied(2, 'Ундаа', { amount: '456' }),
                  ],
                },
                {
                  productUnitId: 70,
                  uomName: 'ш',
                  factorSnapshot: '1',
                  qty: '1',
                  qtyBase: '1',
                  basis: 'LOOSE',
                  listPrice: '1150',
                  unitPrice: '1150',
                  subtotal: '1150',
                  discountAmount: '23',
                  total: '1127',
                  applied: [applied(2, 'Ундаа', { amount: '23' })],
                },
              ],
              subtotal: '23950',
              discountAmount: '479',
              total: '23471',
            },
          ],
          subtotal: '23950',
          discountTotal: '479',
          total: '23471',
        }),
    });
    renderApp('/pricing/quote', fetchMock);
    const user = userEvent.setup();
    await user.type(
      await screen.findByRole('searchbox', { name: mn.inventory.productSearch }),
      'кока',
    );
    await user.click(await screen.findByRole('button', { name: `${mn.inventory.add}: Кока кола` }));
    const qty = await screen.findByLabelText(`${mn.pricing.quote.qty}: Кока кола`);
    await user.clear(qty);
    // Enter in a quantity prices the cart, like «Тооцоолох».
    await user.type(qty, '25{Enter}');

    // 25 pieces: one whole box at the warehouse price and one loose piece.
    expect(await screen.findByText('1 хайрцаг')).toBeInTheDocument();
    expect(screen.getByText('1 ш')).toBeInTheDocument();
    expect(screen.getByText(mn.pricing.bases.WAREHOUSE)).toBeInTheDocument();
    expect(screen.getByText(mn.pricing.bases.LOOSE)).toBeInTheDocument();
    expect(screen.getByText('Бөөний: 22,800₮')).toBeInTheDocument();
    expect(screen.getByText('Ундаа: 2% (−456₮)')).toBeInTheDocument();
    expect(screen.getByText('Ундаа: 2% (−23₮)')).toBeInTheDocument();
    // The totals are the table's foot, under the amount, discount and total columns.
    const foot = within(screen.getByText(mn.pricing.quote.footer).closest('tr') ?? document.body);
    expect(foot.getAllByRole('cell').map((cell) => cell.textContent)).toEqual([
      mn.pricing.quote.footer,
      '23,950₮',
      '479₮',
      '23,471₮',
    ]);
    const [posted] = calls(fetchMock, 'POST', '/api/v1/pricing/quote');
    expect(await posted?.clone().json()).toEqual({
      list: 'WHOLESALE',
      date: TODAY,
      lines: [{ productUnitId: 70, qty: '25' }],
    });
  });
});

describe('products waiting for their prices', () => {
  const waiting = (id: number, sku: string, name: string): Schemas['ProductListItem'] => ({
    ...COLA_ROW,
    id,
    sku,
    name,
    saleReadyAt: null,
  });
  const ROWS = [waiting(7, '10023', 'Кока кола'), waiting(8, '10024', 'Цай')];

  it('lists the waiting products, completes one from its prices and refuses one without them', async () => {
    let completions = 0;
    const fetchMock = signedIn(ADMIN_ME, {
      ...MASTERS,
      ...PROFILE_ROUTES,
      'GET /api/v1/products': (request) => {
        const query = new URL(request.url).searchParams;
        expect([query.get('saleReady'), query.get('status')]).toEqual(['false', 'ACTIVE']);
        return list(ROWS);
      },
      'GET /api/v1/product-prices/current': () =>
        json([
          {
            productId: 7,
            warehousePrice: '1000',
            profileId: 4,
            profileName: 'Жишээ: Ундаа',
            wholeUomId: 3,
          },
        ]),
      'GET /api/v1/product-prices': (request) =>
        new URL(request.url).searchParams.get('productId') === '8'
          ? json(withoutTerms(8))
          : json(priceView(7)),
      'POST /api/v1/product-prices': () =>
        json(priceView(8, { current: terms({ id: 9, warehousePrice: '1200' }) })),
      'POST /api/v1/pricing/sale-ready': async (request) => {
        completions += 1;
        const { productIds } = (await request.clone().json()) as { productIds: number[] };
        return completions === 2
          ? json({ completed: productIds, alreadyComplete: [] })
          : json(
              {
                type: 'https://tugeel.local/errors/PRICE_MISSING',
                title: 'PRICE_MISSING',
                status: 422,
                code: 'PRICE_MISSING',
                params: { count: 1 },
                errors: [
                  {
                    path: 'productIds.0',
                    constraint: 'priced',
                    message: productIds[0] === 7 ? '10023' : '10024',
                  },
                ],
              },
              422,
            );
      },
    });
    renderApp('/catalog/pending', fetchMock);
    const user = userEvent.setup();

    expect(
      await screen.findByRole('heading', { name: mn.pricing.pending.title }),
    ).toBeInTheDocument();
    expect(
      within(await findSidebar()).getByRole('link', { name: mn.nav.pendingProducts }),
    ).toBeInTheDocument();
    const cola = (await screen.findByText('Кока кола')).closest('tr');
    const tea = screen.getByText('Цай').closest('tr');
    if (!cola || !tea) throw new Error('no row');
    expect(await within(cola).findByText('1,000₮')).toBeInTheDocument();
    expect(within(cola).getByText('Жишээ: Ундаа')).toBeInTheDocument();
    expect(within(tea).getByText(mn.pricing.card.none)).toBeInTheDocument();

    // The price dialog starts today, proposes the box as whole and names what is missing.
    await user.click(screen.getByRole('button', { name: 'Үнэ оруулах: 10024' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('10024 Цай')).toBeInTheDocument();
    expect(await dialog.findByText(`Өнөөдрөөс (${TODAY}) эхэлнэ`)).toBeInTheDocument();
    expect(dialog.getByLabelText(mn.pricing.dialog.wholeUnit)).toHaveValue('3');
    const complete = dialog.getByRole('button', { name: mn.pricing.saleReady.complete });
    await user.click(complete);
    expect(dialog.getByText(mn.pricing.dialog.invalidPrice)).toBeInTheDocument();
    await user.type(dialog.getByLabelText(mn.pricing.dialog.warehousePrice), '1200');
    await user.click(complete);
    expect(dialog.getByRole('alert')).toHaveTextContent(mn.pricing.dialog.profileRequired);
    expect(calls(fetchMock, 'POST', '/api/v1/product-prices')).toHaveLength(0);
    await user.selectOptions(dialog.getByLabelText(mn.pricing.dialog.profile), 'Жишээ: Ундаа');
    expect(dialog.getByText(DRINKS_SUMMARY)).toBeInTheDocument();
    expect(dialog.getByText('28,800₮')).toBeInTheDocument();

    // The terms are saved; a refused completion says what it needs and a retry keeps its key.
    await user.click(complete);
    expect(await dialog.findByText(mn.pricing.dialog.termsRequired)).toBeInTheDocument();
    await user.click(complete);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByRole('status')).toHaveTextContent(mn.pricing.saleReady.completed);
    const saved = calls(fetchMock, 'POST', '/api/v1/product-prices');
    expect(saved).toHaveLength(1);
    expect(await saved[0]?.clone().json()).toEqual({
      productId: 8,
      validFrom: TODAY,
      warehousePrice: '1200',
      profileId: 4,
      wholeUomId: 3,
    });
    const [refusedFirst, completed] = calls(fetchMock, 'POST', '/api/v1/pricing/sale-ready');
    expect(await completed?.clone().json()).toEqual({ productIds: [8] });
    expect(completed?.headers.get('Idempotency-Key')).toMatch(UUID);
    expect(completed?.headers.get('Idempotency-Key')).toBe(
      refusedFirst?.headers.get('Idempotency-Key'),
    );

    // The ticked rows complete at once; a product whose terms do not work is named.
    const bulk = screen.getByRole('button', { name: mn.pricing.saleReady.complete });
    expect(bulk).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: '10023 сонгох' }));
    await user.click(screen.getByRole('button', { name: 'Сонгосон 1 барааг бүрэн болгох' }));
    expect(
      await screen.findByText(mn.pricing.pending.missing.replace('{{skus}}', '10023')),
    ).toBeInTheDocument();
    const [, , refused] = calls(fetchMock, 'POST', '/api/v1/pricing/sale-ready');
    expect(await refused?.clone().json()).toEqual({ productIds: [7] });
  }, 15_000);

  it('keeps the list from a user who does not enter prices', async () => {
    const fetchMock = signedIn(WORKER_ME, MASTERS);
    renderApp('/catalog/pending', fetchMock);
    expect(await screen.findByText(mn.errors.FORBIDDEN)).toBeInTheDocument();
    expect(
      within(await findSidebar()).queryByRole('link', { name: mn.nav.pendingProducts }),
    ).toBeNull();
    expect(calls(fetchMock, 'GET', '/api/v1/products')).toHaveLength(0);
  });
});
