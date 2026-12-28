import { addDays, isIsoDate } from '@tugeel/shared/time';

const DAYS_BEFORE = 60;
const DAYS_AFTER = 7;

/**
 * A delivery note's date far from the day its goods came is most often a mistyped year (live,
 * 2026-12: seven receipts dated 2020, 2021 or 2025). It is only pointed out, never refused.
 */
export function isOddReceiptDate(date: string | null, receivedOn: string): boolean {
  if (!date || !isIsoDate(date)) return false;
  return date < addDays(receivedOn, -DAYS_BEFORE) || date > addDays(receivedOn, DAYS_AFTER);
}
