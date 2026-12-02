import type { StoreReceivingStatus } from '../api/store-receivings';
import type { Tone } from '../ui/staff-kit';

/** A status pill's tone (ADR-0271): being entered, waiting for review, approved, cancelled. */
export function receivingTone(status: StoreReceivingStatus): Tone {
  switch (status) {
    case 'OPEN':
      return 'info';
    case 'SUBMITTED':
      return 'warn';
    case 'APPROVED':
      return 'ok';
    default:
      return 'neutral';
  }
}

const QTY = /^\d{1,11}(\.\d{1,3})?$/;
const MONEY = /^\d{1,12}(\.\d{1,2})?$/;

/** What was typed as a quantity, as the server takes it (a comma is a decimal point); null when not one above 0. */
export function qtyOf(text: string): string | null {
  const value = text.trim().replace(',', '.');
  if (!QTY.test(value) || /^0+(\.0+)?$/.test(value)) return null;
  return value;
}

/** What was typed as a price, as the server takes it (spaces and thousands commas dropped); null when not one. */
export function priceOf(text: string): string | null {
  const value = text.trim().replace(/[\s,]/g, '');
  return MONEY.test(value) ? value : null;
}
