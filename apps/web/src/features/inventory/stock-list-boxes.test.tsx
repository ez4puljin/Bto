import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { components } from '@tugeel/api-client';
import { describe, expect, it } from 'vitest';
import { ADMIN_ME, json, renderApp, signedIn } from '@/test/render-app';

type Schemas = components['schemas'];
const row = (id: number, onHand: string, boxFactor: string | null): Schemas['ProductStock'] => ({
  product: { id, sku: `P${id}`, name: `Product ${id}`, baseUnitName: 'ш', thumbUrl: null },
  boxFactor,
  onHand,
  available: onHand,
  warehouses: [
    {
      warehouseId: 1,
      onHand,
      sellableOnHand: onHand,
      reserved: '0',
      available: onHand,
    },
  ],
});

function stockApi() {
  return signedIn(ADMIN_ME, {
    'GET /api/v1/warehouses': () => json({ data: [], nextCursor: null }),
    'GET /api/v1/categories': () => json({ data: [], nextCursor: null }),
    'GET /api/v1/segments': () => json({ data: [], nextCursor: null }),
    'GET /api/v1/price-profiles': () => json({ data: [], nextCursor: null }),
    'GET /api/v1/stock/reconciliation/latest': () => json({ lastRun: null }),
    'POST /api/v1/stock/query': () =>
      json({
        data: [row(1, '28', '12'), row(2, '24', '12'), row(3, '5', '12'), row(4, '7', null)],
        nextCursor: null,
        total: 4,
      }),
  });
}

describe('stock list (owner 2026-12-03)', () => {
  it('shows boxes and pieces under the balance and reports the ticked products', async () => {
    const user = userEvent.setup();
    renderApp('/inventory/stock', stockApi());
    // Under the warehouse's, the balance's and the available quantity alike.
    expect(await screen.findAllByText('2 хайрцаг 4 ш')).toHaveLength(3);
    expect(screen.getAllByText('2 хайрцаг')).toHaveLength(3);
    // Under one box or without a box: only the pieces.
    expect(screen.queryAllByText(/хайрцаг/)).toHaveLength(6);

    expect(screen.queryByRole('button', { name: /барааны тайлан/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'P1 сонгох' }));
    await user.click(screen.getByRole('checkbox', { name: 'P3 сонгох' }));
    const report = screen.getByRole('button', { name: /Сонгосон 2 барааны тайлан/ });
    await user.click(report);
    const link = within(await screen.findByRole('menu')).getAllByRole('menuitem')[0];
    const href = link?.getAttribute('href') ?? '';
    expect(new URLSearchParams(href.split('?')[1]).getAll('pr')).toEqual(['1', '3']);
  });
});
