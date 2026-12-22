import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { json, renderApp, signedIn } from '@/test/render-app';
import type { ReceivedPdf, ReceivedProductsReport, ReceivedReceipt } from './api';
import { type ReceivedPdfInput, receivedProductsPdf } from './received-products-pdf';

vi.mock('./received-products-pdf', () => ({ receivedProductsPdf: vi.fn() }));
vi.mock('@/lib/download', () => ({ saveBlob: vi.fn() }));
const { saveBlob } = await import('@/lib/download');

const L = mn.reports.receivedProducts;

const receipt = (over: Partial<ReceivedReceipt>): ReceivedReceipt => ({
  id: 1,
  number: 'R-1',
  date: '2026-12-20',
  supplierName: 'МСМ ХХК',
  warehouses: [{ id: 5, name: 'Агуулах 1' }],
  receivers: [{ id: 7, name: 'Дорж' }],
  products: 2,
  priceStatus: 'REVIEWED',
  waitingPrices: 0,
  ...over,
});

const RECEIPTS = [
  receipt({}),
  receipt({ id: 2, number: 'R-2', priceStatus: 'REVIEWING', waitingPrices: 3 }),
  receipt({
    id: 3,
    number: 'R-3',
    priceStatus: 'UNCHECKED',
    receivers: [{ id: 8, name: 'Болд' }],
  }),
];

const PRODUCTS: ReceivedProductsReport = {
  from: '2026-12-01',
  to: '2026-12-21',
  categories: [{ id: 1, name: 'Ундаа', count: 1 }],
  products: [
    {
      productId: 11,
      sku: '10',
      name: 'Кола',
      categoryId: 1,
      unit: 'ш',
      price: '1000.00',
      thumbUrl: null,
      receivedOn: '2026-12-20',
    },
  ],
  truncated: false,
};

const PDF: ReceivedPdf = {
  id: 1,
  downloadedAt: '2026-12-22T02:30:00.000Z',
  userId: 7,
  userName: 'Энхтуяа',
  from: '2026-12-01',
  to: '2026-12-21',
  warehouses: [{ id: 5, name: 'Агуулах 1' }],
  receiver: null,
  price: 'open',
  receipts: [{ id: 3, number: 'R-3' }],
  products: 1,
};

const setup = (query = '') => {
  const asked: string[] = [];
  const recorded: unknown[] = [];
  renderApp(
    `/reports/received-products?from=2026-12-01&to=2026-12-21${query}`,
    signedIn(undefined, {
      'GET /api/v1/reports/book-options': () =>
        json({
          warehouses: [
            { id: 5, name: 'Агуулах 1' },
            { id: 6, name: 'Үндсэн заал' },
          ],
        }),
      'GET /api/v1/reports/received-products/receipts': () =>
        json({ from: '2026-12-01', to: '2026-12-21', receipts: RECEIPTS, truncated: false }),
      'GET /api/v1/reports/received-products': (request) => {
        asked.push(new URL(request.url).searchParams.get('receiptIds') ?? '');
        return json(PRODUCTS);
      },
      'GET /api/v1/reports/received-products/pdfs': () => json({ data: [PDF], nextCursor: null }),
      'POST /api/v1/reports/received-products/pdfs': async (request) => {
        recorded.push(await request.json());
        return new Response(null, { status: 204 });
      },
    }),
  );
  return { asked, recorded };
};

const box = (number: string) =>
  screen.findByRole('checkbox', { name: L.selectOne.replace('{{number}}', number) });
const downloadButton = (count: number) =>
  screen.findByRole('button', { name: L.downloadCount.replace('{{count}}', String(count)) });

describe('received products page', () => {
  beforeEach(() => {
    vi.mocked(receivedProductsPdf).mockReset();
    vi.mocked(saveBlob).mockReset();
  });

  it('makes the PDF of the ticked receipts and keeps it in the history', async () => {
    vi.mocked(receivedProductsPdf).mockResolvedValue(new Blob(['pdf']));
    const { asked, recorded } = setup('&w=5');
    expect(await screen.findByRole('button', { name: L.download })).toBeDisabled();
    await userEvent.click(await box('R-1'));
    // A click anywhere on the row ticks it too.
    await userEvent.click(within(screen.getByText('R-3').closest('tr')!).getByText('МСМ ХХК'));
    const button = await downloadButton(2);
    await waitFor(() => expect(button).toBeEnabled());
    expect(asked.at(-1)).toBe('1,3');
    await userEvent.click(button);
    await waitFor(() => expect(saveBlob).toHaveBeenCalledTimes(1));
    expect(recorded).toEqual([
      { from: '2026-12-01', to: '2026-12-21', receiptIds: [1, 3], warehouseIds: [5] },
    ]);
  });

  it('shows the percent and stops without a file or a history entry', async () => {
    vi.mocked(receivedProductsPdf).mockImplementation(
      ({ onProgress, signal }: ReceivedPdfInput) =>
        new Promise((_resolve, reject) => {
          onProgress?.(42);
          signal?.addEventListener('abort', () => reject(new Error('stopped')));
        }),
    );
    const { recorded } = setup();
    await userEvent.click(await box('R-1'));
    const button = await downloadButton(1);
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
    expect(await screen.findByText('42%')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: L.stop }));
    await waitFor(() => expect(screen.queryByRole('progressbar')).not.toBeInTheDocument());
    expect(screen.getByText(L.stopped)).toBeInTheDocument();
    expect(saveBlob).not.toHaveBeenCalled();
    expect(recorded).toEqual([]);
  });

  it('filters by who received the goods and by the price review', async () => {
    setup('&w=5&w=6');
    await box('R-1');
    // Every chosen location stands in full, each with its own ✕.
    for (const name of ['Агуулах 1', 'Үндсэн заал']) {
      expect(
        await screen.findByRole('button', { name: L.removeLocation.replace('{{name}}', name) }),
      ).toBeInTheDocument();
    }
    await userEvent.click(screen.getByRole('tab', { name: `${L.priceFilter.open} 2` }));
    expect(screen.queryByText('R-1')).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: L.receiver }), 'Болд');
    expect(screen.getByText('R-3')).toBeInTheDocument();
    expect(screen.queryByText('R-2')).not.toBeInTheDocument();
  });

  it("ticks an earlier PDF's receipts again from the history", async () => {
    setup();
    await box('R-1');
    await userEvent.click(screen.getByRole('button', { name: L.history.open }));
    const sheet = await screen.findByRole('dialog');
    expect(await within(sheet).findByText('Энхтуяа')).toBeInTheDocument();
    expect(within(sheet).getByText(L.priceFilter.open)).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('button', { name: /2026-12-22/ }));
    await waitFor(async () => expect(await box('R-3')).toBeChecked());
    expect(await box('R-1')).not.toBeChecked();
  });
});
