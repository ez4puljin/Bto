import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { addDays, businessDate } from '@tugeel/shared/time';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bodyOf, calls } from '@/test/inventory-fixtures';
import { stubPrinter } from '@/test/printer';
import { json, type Me, problem, renderApp, signedIn } from '@/test/render-app';
import {
  boardRoutes,
  cardOf,
  lineOf,
  numberOf,
  OFFICE_ME,
  orderOf,
  PIPELINE,
  summary,
  TREE,
} from '@/test/sales-fixtures';

type Schemas = components['schemas'];
const T = mn.sales.transferDocuments;
const C = mn.transferCorrections;
const LIST = '/api/v1/sales-boards/transfers/documents';
const DOCUMENT = '/api/v1/sales-transfer-corrections/document';
const TODAY = businessDate();
const NAME = { source: 'Архины агуулах', hall: 'Агуулах → Заал' };

const inDocument = (id: number, createdById: number, createdByName: string) => ({
  id,
  number: numberOf(id) ?? null,
  status: 'DELIVERED' as const,
  createdById,
  createdByName,
});
const documentOf = (over: Partial<Schemas['TransferDocument']>): Schemas['TransferDocument'] => ({
  batchId: null,
  pipelineId: 11,
  warehouseId: 5,
  urgent: false,
  movedAt: `${TODAY}T02:30:00.000Z`,
  orders: [inDocument(11, 8, 'Отгонбаяр')],
  products: 2,
  editedAt: null,
  ...over,
});
const LOAD = documentOf({
  batchId: 77,
  warehouseId: 6,
  orders: [inDocument(31, 8, 'Отгонбаяр'), inDocument(33, 7, 'Болормаа')],
  editedAt: `${TODAY}T03:00:00.000Z`,
});
const DOCUMENTS: Schemas['TransferDocuments'] = {
  halls: [{ pipelineId: 11, name: NAME.hall }],
  warehouses: [
    { id: 5, name: NAME.source },
    { id: 6, name: 'Усны агуулах' },
  ],
  documents: [LOAD, documentOf({ urgent: true })],
  truncated: false,
};
const line = (over: Partial<Schemas['SalesTransferCorrectionLine']>) => ({
  productId: 101,
  sku: 'A-101',
  name: 'Алтан дарс',
  unitName: 'ш',
  orderedQty: '10',
  movedQty: '10',
  qty: '10',
  usedBy: null,
  ...over,
});
const detail = (
  over: Partial<Schemas['SalesTransferCorrectionDetail']> = {},
  qty = '10',
): Schemas['SalesTransferCorrectionDetail'] => ({
  orderId: 11,
  orderNumber: numberOf(11) ?? null,
  pipelineName: NAME.hall,
  destWarehouseId: 9,
  destWarehouseName: 'Үндсэн заал',
  deliveredAt: null,
  transfers: [
    {
      transferId: 501,
      number: 'TR-2026-000501',
      sourceWarehouseId: 5,
      sourceWarehouseName: NAME.source,
      receivedAt: null,
      lines: [
        line({ qty }),
        line({ productId: 102, sku: 'A-102', name: 'Мөнгөн дарс', usedBy: 'CV-1' }),
      ],
    },
    {
      transferId: 502,
      number: 'TR-2026-000502',
      sourceWarehouseId: 6,
      sourceWarehouseName: 'Усны агуулах',
      receivedAt: null,
      lines: [line({ productId: 103, name: 'Өөр агуулахын ус' })],
    },
  ],
  corrections: [],
  ...over,
});
const EDITED = detail(
  {
    corrections: [
      {
        id: 1,
        orderId: 11,
        orderNumber: numberOf(11) ?? null,
        transferId: 501,
        transferNumber: 'TR-2026-000501',
        returnNumber: null,
        extraNumber: null,
        note: 'Зааланд 5 ирсэн',
        createdByName: 'Нягтлан Туяа',
        createdAt: `${TODAY}T04:00:00.000Z`,
        lines: [
          {
            productId: 101,
            sku: 'A-101',
            name: 'Алтан дарс',
            unitName: 'ш',
            qtyBefore: '10',
            qtyAfter: '9',
          },
        ],
      },
    ],
  },
  '9',
);
const CORRECTOR: Me = {
  ...OFFICE_ME,
  permissions: [...OFFICE_ME.permissions, 'sales.transfers.correct'],
};

async function openDocuments(me = OFFICE_ME, extra: Parameters<typeof boardRoutes>[0] = {}) {
  const fetchMock = signedIn(
    me,
    boardRoutes({
      'GET /api/v1/sales-boards': () =>
        json([
          { ...TREE[0]!, pipelines: [{ ...summary(11, NAME.hall), kind: 'TRANSFER' as const }] },
        ]),
      'GET /api/v1/sales-pipelines/11': () =>
        json({ ...PIPELINE, id: 11, name: NAME.hall, kind: 'TRANSFER' }),
      'GET /api/v1/sales-boards/transfers': () =>
        json({ halls: [], warehouses: [], waiting: [], open: [], doneToday: [] }),
      [`GET ${LIST}`]: () => json(DOCUMENTS),
      [`GET ${DOCUMENT}`]: () => json([detail()]),
      'GET /api/v1/sales-orders/batch': () =>
        json([
          {
            ...orderOf(cardOf(11, { status: 'DELIVERED', total: '0' })),
            // Prepared 10; the document was edited to 5 since.
            lines: [
              {
                ...lineOf(1, 5),
                productName: 'Алтан дарс',
                qtyBase: '10',
                qtyPicked: '10',
                qtyDelivered: '5',
              },
            ],
          },
        ]),
      ...extra,
    }),
  );
  renderApp('/sales/boards?pipeline=11&view=board&window=documents', fetchMock);
  const table = await screen.findByRole('table', { name: T.window });
  await within(table).findByText(numberOf(11) ?? '');
  const days = () => {
    const asked = new URL(calls(fetchMock, 'GET', LIST).at(-1)?.url ?? 'http://none/');
    return [asked.searchParams.get('from'), asked.searchParams.get('to')];
  };
  return { fetchMock, table, days, user: userEvent.setup() };
}
const rowsOf = () => within(screen.getByRole('table', { name: T.window })).getAllByRole('row');

describe('the movement documents of the days gone by (ADR-0432)', () => {
  let printer: ReturnType<typeof stubPrinter>;
  beforeEach(() => {
    window.localStorage.clear();
    printer = stubPrinter();
  });
  afterEach(() => {
    printer.restore();
    window.localStorage.clear();
  });

  it('lists a day’s documents, steps through the days and narrows them', async () => {
    const { user, days } = await openDocuments();
    expect(days()).toEqual([TODAY, TODAY]);
    expect(rowsOf()).toHaveLength(3);
    expect(screen.getByText(T.edited)).toBeVisible();
    expect(screen.getByRole('button', { name: T.nextDay })).toBeDisabled();

    await user.selectOptions(screen.getByRole('combobox', { name: T.warehouse }), '5');
    expect(rowsOf()).toHaveLength(2);
    await user.selectOptions(screen.getByRole('combobox', { name: T.warehouse }), '');
    await user.selectOptions(screen.getByRole('combobox', { name: mn.sales.work.author }), '7');
    expect(rowsOf()).toHaveLength(2);
    expect(rowsOf()[1]).toHaveTextContent('Болормаа');

    const yesterday = addDays(TODAY, -1);
    await user.click(screen.getByRole('button', { name: T.previousDay }));
    await waitFor(() => expect(days()).toEqual([yesterday, yesterday]));
    expect(screen.getByRole('button', { name: T.nextDay })).toBeEnabled();
  });

  it('prints ticked documents again, as they were edited and saying so', async () => {
    const { user } = await openDocuments();
    await user.click(
      screen.getByRole('checkbox', {
        name: T.tick.replace('{{name}}', numberOf(11) ?? '').replace('{{warehouse}}', NAME.source),
      }),
    );
    await user.click(screen.getByRole('button', { name: T.reprint }));
    await waitFor(() => expect(printer.printed).toHaveLength(1));
    const text = printer.printed[0]?.text ?? '';
    expect(text).toContain(mn.sales.movementPaper.title);
    expect(text).toContain(mn.sales.movementPaper.reprint.split('{{at}}')[0]);
    expect(text).toContain('Отгонбаяр');
    expect(text).toMatch(/Алтан дарс.*5/);
  });

  it('shows a document of its own warehouse, and no edit without the right', async () => {
    const { user } = await openDocuments();
    await user.click(screen.getByRole('button', { name: numberOf(11) ?? '' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Алтан дарс')).toBeVisible();
    expect(within(dialog).queryByText('Өөр агуулахын ус')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: T.edit })).toBeNull();
    expect(within(dialog).getByRole('button', { name: T.reprint })).toBeVisible();
  });

  it('puts a wrong count right in the document, with a reason, and shows who did', async () => {
    let now = detail();
    const { user, fetchMock } = await openDocuments(CORRECTOR, {
      [`GET ${DOCUMENT}`]: () => json([now]),
      [`POST ${DOCUMENT}`]: () => {
        now = EDITED;
        return json([now]);
      },
    });
    await user.click(screen.getByRole('button', { name: numberOf(11) ?? '' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: T.edit }));
    const save = within(dialog).getByRole('button', { name: T.save });
    // A good a conversion used up cannot go back.
    await user.click(
      within(dialog).getByRole('button', { name: C.decrease.replace('{{name}}', 'Мөнгөн дарс') }),
    );
    await user.type(within(dialog).getByRole('textbox', { name: /Тайлбар/ }), 'Зааланд 9 ирсэн');
    expect(within(dialog).getByText(C.blockedHint)).toBeVisible();
    expect(save).toBeDisabled();
    await user.click(
      within(dialog).getByRole('button', { name: C.reset.replace('{{name}}', 'Мөнгөн дарс') }),
    );
    await user.click(
      within(dialog).getByRole('button', { name: C.decrease.replace('{{name}}', 'Алтан дарс') }),
    );
    await user.click(save);
    await waitFor(() => expect(calls(fetchMock, 'POST', DOCUMENT)).toHaveLength(1));
    expect(await bodyOf(calls(fetchMock, 'POST', DOCUMENT)[0])).toEqual({
      note: 'Зааланд 9 ирсэн',
      lines: [{ orderId: 11, transferId: 501, productId: 101, expectedQty: '10', qty: '9' }],
    });
    const history = await within(dialog).findByRole('region', { name: T.history });
    expect(history).toHaveTextContent('Нягтлан Туяа');
    expect(within(dialog).getByText(C.originally.replace('{{qty}}', '10'))).toBeVisible();
  });

  it('keeps what was typed when the save is refused, over the counts as they stand', async () => {
    let now = detail();
    const { user } = await openDocuments(CORRECTOR, {
      [`GET ${DOCUMENT}`]: () => json([now]),
      [`POST ${DOCUMENT}`]: () => {
        now = EDITED;
        return problem('TRANSFER_CORRECTION_STALE', 409);
      },
    });
    await user.click(screen.getByRole('button', { name: numberOf(11) ?? '' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: T.edit }));
    const field = within(dialog).getByRole('textbox', {
      name: C.fields.correctOf.replace('{{name}}', 'Алтан дарс'),
    });
    await user.clear(field);
    await user.type(field, '6');
    await user.type(within(dialog).getByRole('textbox', { name: /Тайлбар/ }), 'Буруу');
    await user.click(within(dialog).getByRole('button', { name: T.save }));
    expect(await within(dialog).findByRole('alert')).toBeVisible();
    expect(
      await within(dialog).findByText(
        C.change.replace('{{before}}', '9').replace('{{after}}', '6').replace('{{unit}}', 'ш'),
      ),
    ).toBeVisible();
    expect(field).toHaveValue('6');
  });
});
