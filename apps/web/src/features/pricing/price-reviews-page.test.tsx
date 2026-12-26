import { type components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '@/lib/i18n';
import { groupReviews, sortReviews } from './price-review-groups';
import { PriceReviewsPage } from './price-reviews-page';

type ReviewItem = components['schemas']['PriceReviewItem'];
const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
vi.mock('@/app/api-client-context', () => ({
  useApiClient: () => ({ GET: get, POST: post }),
}));
// The header's favourite star needs the signed-in session; the list does not.
vi.mock('@/components/page-header', () => ({ PageHeader: () => null }));

const L = mn.pricing.reviews;
const item = (
  eventId: number,
  receiptId: number,
  name: string,
  currentPrice: string | null,
  receiver: string,
): ReviewItem => ({
  eventId,
  productId: eventId,
  sku: String(100_000 + eventId),
  name,
  baseUomName: 'ш',
  reason: 'RULE_NOT_CONFIGURED',
  receiptId,
  receiptNumber: `R-${receiptId}`,
  receiptDate: '2026-12-25',
  receiptWarehouses: ['Үндсэн заал'],
  receivers: [receiver],
  supplierId: 1,
  supplierName: `Нийлүүлэгч ${receiptId}`,
  createdAt: '2026-12-25T01:00:00Z',
  currentPrice,
  proposedPrice: null,
  purchasePrice: '1000',
});
// Two pages: the second is fetched by itself, since receipts need every waiting price.
const first = [item(9, 2, 'Цай', '1100', 'Дорж'), item(8, 1, 'Кофе', '1500', 'Болд')];
const second = [item(7, 1, 'Сүү', '900', 'Болд'), item(6, 2, 'Чихэр', null, 'Дорж')];

const show = (url = '/pricing/reviews') => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[url]}>
          <PriceReviewsPage />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return client;
};
const receipts = () =>
  screen.getAllByRole('button', { name: /^R-/ }).map((button) => button.textContent);

describe('«Үнэ хянах» by receipt', () => {
  beforeEach(() => {
    const ok = (data: unknown) =>
      Promise.resolve({ data, response: new Response(null, { status: 200 }) });
    get.mockImplementation((path: string, init?: { params?: { query?: { cursor?: number } } }) =>
      path.endsWith('/count')
        ? ok({ total: 4, decreases: 0, noRule: 4, repriced: 0 })
        : init?.params?.query?.cursor
          ? ok({ data: second, nextCursor: null })
          : ok({ data: first, nextCursor: 8 }),
    );
    post.mockReset();
    post.mockImplementation((_path: string, init: { body: { eventIds: number[] } }) =>
      ok({ kept: init.body.eventIds.length }),
    );
  });

  it('names who took each receipt in, opens its products and keeps the ticked ones', async () => {
    const user = userEvent.setup();
    const client = show();
    // How far a receiving day's review is (ADR-0403), read on another page.
    const dayProgress = ['price-reviews', 'receiving-days', [15], 1];
    client.setQueryData(dayProgress, []);
    await screen.findByText('2 баримт, 4 бараа');
    expect(receipts()).toEqual(['R-2', 'R-1']);
    const row = screen.getByRole('button', { name: 'R-1' }).closest('tr') as HTMLElement;
    expect(within(row).getByText('Болд')).toBeInTheDocument();
    expect(within(row).getByText('+50%')).toBeInTheDocument();
    expect(screen.queryByText('Кофе')).toBeNull();

    await user.click(within(row).getByText('Нийлүүлэгч 1'));
    expect(screen.getByText('Кофе')).toBeInTheDocument();
    expect(screen.queryByText('Цай')).toBeNull();

    // The receipt's tick takes all of it; one product is let go again.
    await user.click(screen.getByRole('checkbox', { name: 'R-1 баримтын бүх барааг сонгох' }));
    await user.click(screen.getByRole('checkbox', { name: /100007/ }));
    await user.click(screen.getByRole('button', { name: 'Сонгосныг хэвээр үлдээх (1)' }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/api/v1/pricing/reviews/keep', {
        body: { eventIds: [8] },
      }),
    );
    // It leaves the list at once, without every page being read again.
    await waitFor(() => expect(screen.queryByText('Кофе')).toBeNull());
    expect(screen.getByText('Сүү')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Сонгосныг/ })).toBeNull();
    const reads = get.mock.calls.filter(([path]) => path === '/api/v1/pricing/reviews');
    expect(reads).toHaveLength(2);
    expect(client.getQueryState(dayProgress)?.isInvalidated).toBe(true);
  });

  it('asks before it keeps many prices at once', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 51 }, (_, at) =>
      item(500 - at, 3, `Бараа ${at}`, '1200', 'Дорж'),
    );
    get.mockImplementation(() =>
      Promise.resolve({
        data: { data: many, nextCursor: null },
        response: new Response(null, { status: 200 }),
      }),
    );
    show();
    await screen.findByText('1 баримт, 51 бараа');
    await user.click(screen.getByRole('checkbox', { name: mn.common.selectAll }));
    await user.click(screen.getByRole('button', { name: 'Сонгосныг хэвээр үлдээх (51)' }));
    expect(post).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog', { name: '51 барааны үнийг хэвээр үлдээх үү?' });
    await user.click(within(dialog).getByRole('button', { name: L.keep }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(L.empty)).toBeInTheDocument();
  });

  it('reads the list again when an answer is refused', async () => {
    const user = userEvent.setup();
    show('/pricing/reviews?c_receipt=R-1');
    await screen.findByText('1 баримт, 2 бараа');
    post.mockRejectedValue(new Error('stale'));
    await user.click(screen.getAllByRole('button', { name: L.keep })[0] as HTMLElement);
    await waitFor(() =>
      expect(
        get.mock.calls.filter(([path]) => path === '/api/v1/pricing/reviews').length,
      ).toBeGreaterThan(2),
    );
    expect(screen.getByText('Кофе')).toBeInTheDocument();
  });

  it('orders by markup and narrows to one receiver, whose only receipt stands open', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByText('2 баримт, 4 бараа');
    await user.selectOptions(screen.getByLabelText(L.sort.label), 'markup_desc');
    expect(receipts()).toEqual(['R-1', 'R-2']);
    await user.selectOptions(screen.getByLabelText(L.receipts.receivers), 'Дорж');
    expect(receipts()).toEqual(['R-2']);
    expect(screen.getByText('Цай')).toBeInTheDocument();
  });

  it('opens the receipt a link names, and still lists by product', async () => {
    const user = userEvent.setup();
    show('/pricing/reviews?c_receipt=R-1');
    await screen.findByText('1 баримт, 2 бараа');
    expect(screen.getByText('Сүү')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: L.view.products }));
    expect(screen.getByText('Цай')).toBeInTheDocument();
    expect(screen.getByText('Сүү')).toBeInTheDocument();
  });

  it('stands the receipts by their own day, however late their prices were confirmed', () => {
    const rows = [
      { ...item(20, 1, 'Гурил', '1200', 'Болд'), receiptDate: '2026-12-10' },
      item(12, 3, 'Элсэн чихэр', '1200', 'Дорж'),
      item(11, 2, 'Тос', '1200', 'Дорж'),
      item(10, 2, 'Давс', '1200', 'Дорж'),
    ];
    const order = (sort: 'newest' | 'oldest') =>
      groupReviews(rows, sort).map((group) => [
        group.receiptNumber,
        ...group.rows.map((row) => row.name),
      ]);
    // The products of a receipt go by their codes either way.
    const [flour, sugar, salt] = [
      ['R-1', 'Гурил'],
      ['R-3', 'Элсэн чихэр'],
      ['R-2', 'Давс', 'Тос'],
    ];
    expect(order('newest')).toEqual([sugar, salt, flour]);
    expect(order('oldest')).toEqual([flour, salt, sugar]);
  });

  it('says a receipt was deleted and does not lead to it', async () => {
    const user = userEvent.setup();
    // Its prices still wait (ADR-0362): it stands on the day they came.
    const gone = {
      ...item(5, 4, 'Будаа', '1200', 'Болд'),
      receiptDate: null,
      receiptWarehouses: [],
      receivers: [],
      supplierName: null,
      createdAt: '2026-12-24T17:00:00Z',
    };
    get.mockImplementation(() =>
      Promise.resolve({
        data: { data: [...first, gone], nextCursor: null },
        response: new Response(null, { status: 200 }),
      }),
    );
    show();
    await screen.findByText('3 баримт, 3 бараа');
    expect(receipts()).toEqual(['R-4', 'R-2', 'R-1']);
    const row = screen.getByRole('button', { name: 'R-4' }).closest('tr') as HTMLElement;
    await user.click(within(row).getByText(L.receipts.deleted));
    expect(screen.getByText('Будаа')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: L.receipts.open })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'R-1' }));
    expect(screen.getByRole('link', { name: L.receipts.open })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: L.view.products }));
    expect(screen.getByRole('link', { name: 'R-1' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'R-4' })).toBeNull();
  });

  it('puts an unknown markup last both ways', () => {
    const rows = [...first, ...second];
    const names = (sort: 'markup_desc' | 'markup_asc') =>
      sortReviews(rows, sort).map((row) => row.name);
    expect(names('markup_desc')).toEqual(['Кофе', 'Цай', 'Сүү', 'Чихэр']);
    expect(names('markup_asc')).toEqual(['Сүү', 'Цай', 'Кофе', 'Чихэр']);
    expect(groupReviews(rows, 'markup_asc').map((group) => group.receiptNumber)).toEqual([
      'R-1',
      'R-2',
    ]);
  });
});
