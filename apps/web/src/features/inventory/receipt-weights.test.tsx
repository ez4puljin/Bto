import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import mn from '@tugeel/shared/i18n/mn.json';
import { expect, it } from 'vitest';
import { BOX_LINE, COLA, DRAFT, WAREHOUSE_ME, warehouses } from '@/test/inventory-fixtures';
import { json, renderApp, signedIn } from '@/test/render-app';

it('shows the selected unit weight immediately before the receipt total and keeps it when quantity changes', async () => {
  const user = userEvent.setup();
  const form = mn.inventory.receipt.form;
  renderApp(
    '/inventory/receipts/5',
    signedIn(WAREHOUSE_ME, {
      'GET /api/v1/warehouses': warehouses,
      'GET /api/v1/receipts/counter-accounts': () => json([]),
      'GET /api/v1/receipts/5': () =>
        json({
          ...DRAFT,
          lines: [{ ...BOX_LINE, enteredQty: '2', qtyBase: '48', weightKg: '0.26' }],
        }),
    }),
  );
  const lines = within(await screen.findByRole('region', { name: form.linesTitle }));
  const heading = lines.getByRole('columnheader', { name: form.unitWeightColumn });
  expect(heading.nextElementSibling).toBe(
    lines.getByRole('columnheader', { name: form.weightTotalColumn }),
  );
  const row = lines.getByText(COLA.name).closest('tr')!;
  expect(within(row).getByText('6.24').nextElementSibling).toBe(within(row).getByText('12.48'));
  await user.click(row);
  const editor = within(
    lines.getByRole('rowgroup', { name: mn.inventory.receipt.panel.editTitle }),
  );
  const qty = editor.getByLabelText(mn.inventory.qty);
  await user.clear(qty);
  await user.type(qty, '3');
  expect(editor.getByLabelText(form.unitWeightColumn)).toHaveValue('6.24');
  expect(editor.getByLabelText(mn.inventory.receipt.panel.weightTotalLabel)).toHaveValue('18.72');
});
