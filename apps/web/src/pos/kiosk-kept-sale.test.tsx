import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import type { EdgeSaleRequest } from '@tugeel/shared/pos';
import { afterEach, describe, expect, it } from 'vitest';
import { wedgeScan } from '@/test/scan';
import { memoryVault, type SavedSale, vaultOwner } from './cart-vault';
import {
  CASHIER,
  MILK,
  MILK_BARCODE,
  SESSION,
  TILL,
  fakeEdge,
  json,
  printable,
  receiptOf,
  storeRoutes,
  type EdgeHandler,
} from './test/fake-edge';
import { renderKiosk } from './test/render-kiosk';

const k = mn.posKiosk;
const OWNER = vaultOwner(TILL.code, CASHIER.userId);
const qtyField = (name: string) => screen.getByLabelText(k.sale.qtyFor.replace('{{name}}', name));
const MILK_LINE = {
  productUnitId: 11,
  productId: MILK.productId,
  sku: MILK.sku,
  name: MILK.name,
  uomName: 'ш',
  qty: '3',
};

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

async function openSale(
  vault: ReturnType<typeof memoryVault>,
  routes: Record<string, EdgeHandler> = {},
) {
  const edge = fakeEdge(storeRoutes(routes));
  const kiosk = renderKiosk(edge, {
    device: 'device-1',
    session: 'session-1',
    cashierId: CASHIER.userId,
    vault,
  });
  await screen.findByLabelText(k.sale.scanLabel);
  return { edge, kiosk };
}

describe('kiosk: the sale kept on the till PC (owner 2026-12-14)', () => {
  it('keeps every scan and brings the sale back after the page is gone', async () => {
    const vault = memoryVault();
    await openSale(vault);
    await wedgeScan(MILK_BARCODE);
    await wedgeScan(MILK_BARCODE);
    await waitFor(() => expect(vault.kept.get(OWNER)?.lines[0]?.qty).toBe('2'));
    expect(vault.kept.get(OWNER)?.day).toBe(SESSION.businessDate);

    // The power goes: the page and its memory are gone, the PC's disk is not.
    cleanup();
    sessionStorage.clear();
    await openSale(vault);
    await waitFor(() => expect(qtyField('Сүү 1л (ш)')).toHaveValue('2'));
    expect(screen.getByText(k.sale.keptToast.replace('{{count}}', '1'))).toBeInTheDocument();
  });

  it('keeps the sale for the cashier who signs out, not for the next one', async () => {
    const vault = memoryVault();
    const { edge } = await openSale(vault);
    await wedgeScan(MILK_BARCODE);
    await waitFor(() => expect(vault.kept.get(OWNER)?.lines).toHaveLength(1));
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: k.menu.label }));
    await user.click(await screen.findByRole('menuitem', { name: k.menu.logout }));
    await waitFor(() => expect(edge.callsTo('POST /auth/logout')).toHaveLength(1));
    expect(vault.kept.get(OWNER)?.lines).toHaveLength(1);
  });

  it('names a line of billions brought back, pays and parks nothing, and lets it be corrected (owner 2026-12-31)', async () => {
    const vault = memoryVault();
    await vault.save(OWNER, {
      day: SESSION.businessDate,
      lines: [{ ...MILK_LINE, qty: '4712192013' }],
      codes: [],
      member: null,
      pending: null,
    });
    const { edge } = await openSale(vault, {
      'GET /session': () => json({ ...SESSION, approvalRequired: false }),
    });
    const text = k.sale.qtyOversized.replace('{{name}}', MILK.name).replace('{{max}}', '9,999');
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: k.sale.pay })).toBeDisabled();
    const user = userEvent.setup();
    await user.keyboard('{F9}');
    expect(await screen.findAllByText(text)).toHaveLength(2);
    expect(edge.callsTo('POST /parked')).toHaveLength(0);

    await user.click(qtyField('Сүү 1л (ш)'));
    await user.keyboard('2{Enter}');
    await waitFor(() => expect(qtyField('Сүү 1л (ш)')).toHaveValue('2'));
    expect(edge.callsTo('POST /voids')).toHaveLength(1);
    await waitFor(() => expect(screen.queryByText(text)).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: k.sale.pay })).toBeEnabled());
  });

  it('never shows one cashier’s kept sale to another cashier or another day', async () => {
    const vault = memoryVault();
    const other = vaultOwner(TILL.code, CASHIER.userId + 1);
    const sale: SavedSale = {
      day: SESSION.businessDate,
      lines: [MILK_LINE],
      codes: [],
      member: null,
      pending: null,
    };
    await vault.save(other, sale);
    await vault.save(OWNER, { ...sale, day: '2026-10-16' });
    await openSale(vault);
    await waitFor(() => expect(vault.kept.has(OWNER)).toBe(false));
    expect(screen.getByText(k.sale.empty)).toBeInTheDocument();
    expect(vault.kept.get(other)?.lines).toHaveLength(1);
  });

  it('shows the receipt, and sells nothing again, when the open payment was taken before the cut', async () => {
    const vault = memoryVault();
    const clientId = '0b5c2f9e-3d41-4f6a-9c8e-1a2b3c4d5e6f';
    await vault.save(OWNER, {
      day: SESSION.businessDate,
      lines: [MILK_LINE],
      codes: [],
      member: null,
      pending: { key: 'k', clientId },
    });
    const paid = receiptOf(
      {
        clientId,
        lines: [{ productUnitId: 11, qty: '3' }],
        tenders: [{ kind: 'CASH', amount: '10500.00', tendered: '10500.00' }],
      } as unknown as EdgeSaleRequest,
      'К1-261017-0009',
    );
    const { edge, kiosk } = await openSale(vault, {
      [`GET /receipts/${clientId}/print`]: () => json(printable(paid)),
    });
    expect(
      await screen.findByText(k.sale.keptPaidToast.replace('{{number}}', 'К1-261017-0009')),
    ).toBeInTheDocument();
    expect(kiosk.print).toHaveBeenCalled();
    await waitFor(() => expect(vault.kept.has(OWNER)).toBe(false));
    expect(edge.callsTo('POST /sales')).toHaveLength(0);
  });

  it('brings back an open payment the edge never took, under the same sale id', async () => {
    const vault = memoryVault();
    const clientId = '7d1e8a2b-6c3f-4e5d-8a9b-0c1d2e3f4a5b';
    await vault.save(OWNER, {
      day: SESSION.businessDate,
      lines: [MILK_LINE],
      codes: [],
      member: null,
      pending: { key: JSON.stringify([[{ productUnitId: 11, qty: '3' }], [], null]), clientId },
    });
    const { edge } = await openSale(vault);
    await waitFor(() => expect(qtyField('Сүү 1л (ш)')).toHaveValue('3'));
    await waitFor(() => expect(screen.getByTestId('sale-total')).toHaveTextContent('10,500₮'));
    const user = userEvent.setup();
    await user.keyboard('{F12}');
    const pay = await screen.findByRole('dialog');
    await user.click(within(pay).getByRole('button', { name: k.pay.print }));
    await user.click(within(pay).getByRole('button', { name: k.pay.receiptChoice.B2C }));
    await screen.findByRole('dialog', { name: k.receipt.title });
    expect(edge.callsTo('POST /sales')).toHaveLength(1);
    expect((edge.callsTo('POST /sales')[0]?.body as EdgeSaleRequest).clientId).toBe(clientId);
  });
});
