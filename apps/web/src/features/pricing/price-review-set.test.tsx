import { type components } from '@tugeel/api-client';
import mn from '@tugeel/shared/i18n/mn.json';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { Dialog } from '@/components/ui/dialog';
import { i18n } from '@/lib/i18n';
import { SetPriceForm } from './price-reviews-page';

type Schemas = components['schemas'];
const post = vi.hoisted(() => vi.fn());
vi.mock('@/app/api-client-context', () => ({ useApiClient: () => ({ POST: post }) }));

const values = {
  looseMarkupPct: '0',
  retailMarkupPct: '20',
  retailBulkMinQty: null,
  retailBulkMarkupPct: null,
  rounding: 'WHOLE',
  retailMarkupAmount: '0',
  retailBulkDiscountPct: null,
  retailRounding: null,
  retailBulkRounding: null,
} satisfies Schemas['PriceProfileValues'];
const profile = (id: number, name: string): Schemas['PriceProfile'] => ({
  id,
  name,
  archivedAt: null,
  status: 'ACTIVE',
  current: { ...values, id, validFrom: '2026-12-01', validTo: null },
  scheduled: [],
  history: [],
  productsToday: 1,
  createdByName: null,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
});
const row: Schemas['PriceReviewItem'] = {
  eventId: 9,
  productId: 5,
  sku: '108409',
  name: 'Ундаа',
  baseUomName: 'ш',
  reason: 'RULE_NOT_CONFIGURED',
  receiptId: 1,
  receiptNumber: 'R-1',
  receiptDate: '2026-12-17',
  receiptWarehouses: ['Үндсэн заал'],
  receivers: ['Дорж'],
  supplierId: null,
  supplierName: null,
  createdAt: '2026-12-17T01:00:00Z',
  currentPrice: '2600',
  proposedPrice: null,
  purchasePrice: '2635',
};
const view = (profileId: number, profileName: string): Schemas['ProductPriceView'] => ({
  productId: 5,
  today: '2026-12-17',
  units: [
    {
      productUnitId: 50,
      uomId: 1,
      uomCode: 'PCS',
      uomName: 'ш',
      factorToBase: '1',
      isBase: true,
    },
  ],
  current: {
    id: 1,
    warehousePrice: '2600',
    profileId,
    profileName,
    wholeUomId: null,
    validFrom: '2026-12-16',
    validTo: null,
  },
  profile: null,
  wholeUnitId: null,
  problems: [],
  table: [
    {
      productUnitId: 50,
      wholesale: '2600',
      wholesaleBasis: 'WAREHOUSE',
      retail: '2600',
      retailBulk: null,
    },
  ],
  scheduled: [],
  history: [],
});
const show = (productView: Schemas['ProductPriceView']) =>
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <Dialog open>
            <SetPriceForm
              row={row}
              view={productView}
              profiles={[profile(2, 'Ундаа 20%')]}
              onClose={() => undefined}
            />
          </Dialog>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );

describe('«Өөр үнэ» with the price profile', () => {
  it('asks for a profile when the product has none, and saves only with one', async () => {
    const user = userEvent.setup();
    post.mockResolvedValue({ data: undefined, response: new Response(null, { status: 204 }) });
    show(view(7, 'BASE'));
    expect(screen.getByText(mn.pricing.reviews.profile.missing)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Агуулахын үнэ/), '3000');
    expect(screen.getByRole('button', { name: mn.common.save })).toBeDisabled();
    // Today's prices and the new ones side by side.
    await user.selectOptions(screen.getByLabelText(mn.pricing.reviews.profile.label), '2');
    expect(screen.getByText('3,600₮')).toBeInTheDocument();
    expect(screen.getAllByText(/2,600₮/).length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: mn.common.save }));
    expect(post).toHaveBeenCalledWith('/api/v1/pricing/reviews/{eventId}', {
      params: { path: { eventId: 9 } },
      body: { action: 'SET', price: '3000', profileId: 2 },
    });
  });

  it('keeps the product’s own profile chosen', () => {
    show(view(2, 'Ундаа 20%'));
    expect(screen.queryByText(mn.pricing.reviews.profile.missing)).toBeNull();
    expect(screen.getByLabelText(mn.pricing.reviews.profile.label)).toHaveValue('2');
  });
});
