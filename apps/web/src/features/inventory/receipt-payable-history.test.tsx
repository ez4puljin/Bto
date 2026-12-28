import { render, screen, within } from '@testing-library/react';
import mn from '@tugeel/shared/i18n/mn.json';
import { expect, it } from 'vitest';
import '@/lib/i18n';
import { ReceiptPayableHistory } from './receipt-payable-history';

const labels = mn.inventory.revision;
const step = (version: number, payable: string) => ({
  version,
  at: '2026-12-26T05:55:26.300Z',
  byName: 'Нягтлан',
  payable,
});

it('shows what each correction made of the receipt’s amount', () => {
  render(
    <ReceiptPayableHistory
      steps={[step(1, '3743040.00'), step(3, '3315840.00'), step(5, '3500000.00')]}
    />,
  );
  const card = within(screen.getByRole('region', { name: labels.payableTitle }));
  const [, first, second, third] = card.getAllByRole('row');
  expect(first).toHaveTextContent(labels.payableFirst);
  expect(first).toHaveTextContent('3,743,040');
  expect(second).toHaveTextContent('427,200');
  expect(second).toHaveTextContent('3,315,840');
  expect(third).toHaveTextContent('+184,160');
  expect(third).toHaveTextContent('Нягтлан');
});

it('has no card for a receipt whose amount never changed', () => {
  render(<ReceiptPayableHistory steps={[step(1, '3743040.00')]} />);
  expect(screen.queryByRole('region')).toBeNull();
});
