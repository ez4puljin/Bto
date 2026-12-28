import { render, screen } from '@testing-library/react';
import mn from '@tugeel/shared/i18n/mn.json';
import { describe, expect, it } from 'vitest';
import '@/lib/i18n';
import { isOddReceiptDate } from './receipt-date';
import { ReceiptDateHint } from './receipt-date-hint';

describe('the delivery note date hint', () => {
  it('points out a date far from the day the goods came', () => {
    expect(isOddReceiptDate('2021-12-27', '2026-12-28')).toBe(true);
    expect(isOddReceiptDate('2025-12-27', '2026-12-28')).toBe(true);
    expect(isOddReceiptDate('2027-12-27', '2026-12-28')).toBe(true);
    expect(isOddReceiptDate('2026-10-29', '2026-12-28')).toBe(false);
    expect(isOddReceiptDate('2027-01-04', '2026-12-28')).toBe(false);
    expect(isOddReceiptDate('', '2026-12-28')).toBe(false);
    expect(isOddReceiptDate(null, '2026-12-28')).toBe(false);
  });

  it('names the date', () => {
    const { rerender } = render(<ReceiptDateHint date="2021-12-27" receivedOn="2026-12-28" />);
    expect(screen.getByRole('status')).toHaveTextContent(
      mn.inventory.receipt.form.dateOdd.replace('{{date}}', '2021-12-27'),
    );
    rerender(<ReceiptDateHint date="2026-12-27" receivedOn="2026-12-28" />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
